import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { MessagingSurface } from "@ella/adapter-kit";
import { messagingReplyJobKey, messagingSendJobKey, RetryJobLaterError } from "@ella/adapter-kit";
import { deferred } from "@ella/core/test-async";
import type { PrismaClient } from "@ella/db";
import { asSystem, createDb, createPool, provisionMessagingIdentity, runAsSystem } from "@ella/db";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { ChatSdkMessagingSurface, MessagingSendError } from "./chat-sdk-surface.js";
import type { OutboundLane } from "./messaging-delivery.js";
import {
  MESSAGING_SEND_BACKUP_MS,
  MESSAGING_SEND_STALE_MS,
  MessagingDelivery,
} from "./messaging-delivery.js";
import { createFailedDeliveries } from "./messaging-failed-deliveries.js";
import { applyMessagingOutboundStatus } from "./messaging-outbound-status.js";
import { messagingPlatformsFromEnv } from "./messaging-platforms.js";

// Needs DATABASE_URL as the runtime login and DATABASE_MIGRATION_URL as the owner, as
// `pnpm test:integration` provides; Graphile's schema is installed by the migration.
const url = process.env.DATABASE_URL;
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && url && ownerUrl ? describe : describe.skip;

describePostgres("chat delivery with Graphile backup jobs (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let owner: Pool;
  let system: PrismaClient;
  let jobs: GraphileJobPublisher;
  let identity: { userId: string; spaceId: string; botId: string; threadId: string };
  let identityId: string;
  const address = `delivery-${randomUUID()}`;
  let seq = 1000;

  beforeAll(async () => {
    db = createDb(url!);
    owner = createPool(ownerUrl!);
    system = asSystem(db.prisma);
    jobs = new GraphileJobPublisher(db.pool);
    const provisioned = await runAsSystem("delivery fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "telegram", address }),
    );
    identity = {
      userId: provisioned.userId!,
      spaceId: provisioned.spaceId,
      botId: provisioned.botId,
      threadId: provisioned.threadId,
    };
    identityId = (await system.messagingIdentity.findUniqueOrThrow({
      where: { botId: identity.botId },
    }))!.id;
    await system.messagingIdentity.update({
      where: { id: identityId },
      data: { dmThreadId: `telegram:${address}` },
    });
  });

  afterAll(async () => {
    if (system) {
      await system.messagingOutbound.deleteMany({ where: { identityId } });
      await system.messagingOutbound.deleteMany({
        where: { threadId: { startsWith: "pg-lane-" } },
      });
      await system.messagingIdentity.deleteMany({ where: { address } });
      await system.organization.deleteMany({ where: { id: identity?.spaceId } });
      await system.user.deleteMany({ where: { id: identity?.userId } });
    }
    await jobs?.close();
    await owner?.end();
    if (db) {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  function surface(send?: (body: string) => Promise<{ handle: string }>) {
    const sent: string[] = [];
    const sendToThread = vi.fn(async ({ body }: { body: string }) => {
      const result = send ? await send(body) : { handle: `handle-${sent.length + 1}` };
      sent.push(body);
      return result;
    });
    const messaging: MessagingSurface = {
      describe: () => ({
        id: "fake",
        contractVersion: "1",
        adapterVersion: "0.1.0",
        capabilities: { providers: [] },
      }),
      platforms: () => [],
      handleWebhook: () => null,
      onInbound: () => undefined,
      sendToThread,
      openDirectThread: vi.fn(async () => "fake:dm"),
      acknowledge: vi.fn(async () => undefined),
    };
    return { messaging, sendToThread, sent };
  }

  function delivery(messaging: MessagingSurface) {
    return new MessagingDelivery({
      prisma: system,
      messaging,
      events: { sendUserMessage: vi.fn(), notify: vi.fn(async () => undefined) },
      jobs,
      artifacts: { get: vi.fn(async () => Uint8Array.of(1, 2, 3)) },
    });
  }

  async function job(key: string) {
    const { rows } = await owner.query<{
      run_at: Date;
      attempts: number;
      locked_at: Date | null;
      identifier: string;
    }>(
      `select jobs.run_at, jobs.attempts, jobs.locked_at, tasks.identifier
       from graphile_worker._private_jobs as jobs
       join graphile_worker._private_tasks as tasks on tasks.id = jobs.task_id
       where jobs.key = $1`,
      [key],
    );
    return rows[0];
  }

  function lane(): OutboundLane & { threadId: string } {
    return { identityId: null, threadId: `pg-lane-${randomUUID()}` };
  }

  async function record(target: OutboundLane & { threadId: string }, bodies: string[]) {
    const recorder = delivery(surface().messaging);
    return system.$transaction((tx) =>
      recorder.recordIn(
        tx,
        target,
        bodies.map((body) => ({
          idempotencyKey: `${target.threadId}:${body}`,
          kind: "team",
          threadId: target.threadId,
          body,
        })),
      ),
    );
  }

  async function statuses(threadId: string) {
    const rows = await system.messagingOutbound.findMany({
      where: { threadId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { body: true, status: true, providerHandle: true },
    });
    // A claimed row is marked sent before its handle is known, as the previous release marks its own.
    return rows.map(
      (row) =>
        `${row.body}:${row.status === "sent" && row.providerHandle === null ? "in-flight" : row.status}`,
    );
  }

  it("records a message and its backup job in one transaction", async () => {
    const committed = lane();
    const before = Date.now();
    const [id] = await record(committed, ["kept"]);
    const backup = await job(messagingSendJobKey(id!));
    expect(backup?.identifier).toBe("messaging.send");
    expect(backup!.run_at.getTime()).toBeGreaterThanOrEqual(
      before + MESSAGING_SEND_BACKUP_MS - 1_000,
    );

    const rolledBack = lane();
    const recorder = delivery(surface().messaging);
    let recordedId: string | undefined;
    await system
      .$transaction(async (tx) => {
        [recordedId] = await recorder.recordIn(tx, rolledBack, [
          {
            idempotencyKey: `${rolledBack.threadId}:lost`,
            kind: "team",
            threadId: rolledBack.threadId,
            body: "lost",
          },
        ]);
        throw new Error("roll back");
      })
      .catch(() => undefined);
    expect(recordedId).toBeDefined();
    expect({
      row: await system.messagingOutbound.findUnique({ where: { id: recordedId! } }),
      job: await job(messagingSendJobKey(recordedId!)),
    }).toEqual({ row: null, job: undefined });
  });

  it("sends straight away in the recording process and removes the backup job", async () => {
    const target = lane();
    const { messaging, sent } = surface();
    const sender = delivery(messaging);
    const ids = await record(target, ["one", "two"]);
    await sender.send([target]);
    expect(sent).toEqual(["one", "two"]);
    expect(await statuses(target.threadId)).toEqual(["one:sent", "two:sent"]);
    for (const id of ids) expect(await job(messagingSendJobKey(id))).toBeUndefined();
  });

  it("lets the backup job send what a process that stopped never sent", async () => {
    const target = lane();
    const [first, second] = await record(target, ["never sent", "after it"]);
    // The process that recorded these stopped before sending; the first backup job fires.
    const { messaging, sent } = surface();
    await delivery(messaging).sendJob(first!, { number: 1, max: 5 });
    expect(sent).toEqual(["never sent", "after it"]);
    expect(await statuses(target.threadId)).toEqual(["never sent:sent", "after it:sent"]);
    expect(await job(messagingSendJobKey(second!))).toBeUndefined();
  });

  it("records an unconfirmed send after it has given the original sender time to settle", async () => {
    const target = lane();
    const [id] = await record(target, ["claimed"]);
    await system.messagingOutbound.update({ where: { id: id! }, data: { status: "sent" } });
    const { messaging, sent } = surface();
    const backup = delivery(messaging);

    // Still within the sender's time: the job looks again once it has run out.
    await backup.sendJob(id!, { number: 1, max: 5 });
    expect(sent).toEqual([]);
    const rescheduled = await job(messagingSendJobKey(id!));
    expect(rescheduled!.run_at.getTime()).toBeGreaterThan(
      Date.now() + MESSAGING_SEND_STALE_MS - 5_000,
    );

    await owner.query(
      `update messaging_outbound set "updatedAt" = now() - interval '3 minutes' where id = $1`,
      [id],
    );
    await backup.sendJob(id!, { number: 1, max: 5 });
    expect(sent).toEqual([]);
    expect(await statuses(target.threadId)).toEqual(["claimed:unknown"]);
  });

  it("does not repeat an accepted send whose provider response is still missing", async () => {
    const target = lane();
    const [id] = await record(target, ["delivery awaiting confirmation"]);
    const receipts: string[] = [];
    const confirmation = deferred<{ handle: string }>();
    const { messaging } = surface(async (body) => {
      receipts.push(body);
      if (receipts.length === 1) return confirmation.promise;
      return { handle: "duplicate-delivery" };
    });
    const original = delivery(messaging).send([target]);
    try {
      await vi.waitFor(() => expect(receipts).toEqual(["delivery awaiting confirmation"]));
      await owner.query(
        `update messaging_outbound set "updatedAt" = now() - interval '3 minutes' where id = $1`,
        [id],
      );
      await delivery(messaging).sendJob(id!, { number: 1, max: 5 });
      expect(receipts).toEqual(["delivery awaiting confirmation"]);
      expect(await statuses(target.threadId)).toEqual(["delivery awaiting confirmation:unknown"]);
    } finally {
      confirmation.resolve({ handle: "accepted-delivery" });
      await original;
    }
    expect(await system.messagingOutbound.findUniqueOrThrow({ where: { id: id! } })).toMatchObject({
      status: "sent",
      providerHandle: "accepted-delivery",
    });
  });

  it.each([
    ["transport timeout", () => Promise.reject(new DOMException("Timed out", "TimeoutError"))],
    ["HTTP 408", async () => Response.json({ message: "Timed out" }, { status: 408 })],
  ] as const)("records a %s without repeating the provider request", async (_label, fail) => {
    const lineNumber = "+15550100001";
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementationOnce(fail)
      .mockResolvedValue(Response.json({ message_handle: "duplicate", status: "QUEUED" }));
    const [platform] = messagingPlatformsFromEnv(
      {
        sendblueApiKeyId: "test-key",
        sendblueApiSecret: "test-secret",
        sendblueSigningSecret: "test-signing-secret",
        sendbluePhoneNumber: lineNumber,
      },
      { sendblueTransport: { baseURL: "https://api.example.test", fetch } },
    );
    const messaging = new ChatSdkMessagingSurface([platform!]);
    const target = {
      identityId: null,
      threadId: platform!.adapter.encodeThreadId({ fromNumber: lineNumber, groupId: randomUUID() }),
    };
    const [id] = await record(target, ["Needs confirmation"]);
    try {
      const sender = delivery(messaging);
      await sender.send([target]);
      await sender.sendJob(id!, { number: 1, max: 5 });
      expect(fetch).toHaveBeenCalledOnce();
      expect(await statuses(target.threadId)).toEqual(["Needs confirmation:unknown"]);
      expect(await job(messagingSendJobKey(id!))).toBeUndefined();
    } finally {
      await jobs.cancel(messagingSendJobKey(id!));
      await system.messagingOutbound.deleteMany({ where: { id: id! } });
      await messaging.stopReceiving();
    }
  });

  it.each([
    {
      scenario: "sent before the response",
      beforeResponse: true,
      declined: false,
      recipient: "+15550100002",
    },
    {
      scenario: "delivered after a timeout",
      beforeResponse: false,
      declined: false,
      recipient: "+15550100003",
    },
    {
      scenario: "declined after a timeout",
      beforeResponse: false,
      declined: true,
      recipient: "+15550100004",
    },
  ])("reconciles a direct send $scenario", async ({ beforeResponse, declined, recipient }) => {
    const line = "+15550100001";
    const signingSecret = "test-signing-secret";
    const response = deferred<Response>();
    const received = deferred<{ status_callback: string }>();
    const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      received.resolve(JSON.parse(String(init?.body)));
      return response.promise;
    });
    const [platform] = messagingPlatformsFromEnv(
      {
        sendblueApiKeyId: "test-key",
        sendblueApiSecret: "test-secret",
        sendblueSigningSecret: signingSecret,
        sendbluePhoneNumber: line,
        apiUrl: "https://example.test",
      },
      { sendblueTransport: { baseURL: "https://api.example.test", fetch } },
    );
    const messaging = new ChatSdkMessagingSurface([platform!]);
    messaging.onInbound(async (event) => {
      if (event.type === "status") await applyMessagingOutboundStatus(system, event, jobs);
    });
    const linked = await provisionMessagingIdentity(system, {
      provider: "sendblue",
      address: recipient,
      dmThreadId: platform!.directThreadId!(recipient),
    });
    const identity = await system.messagingIdentity.findUniqueOrThrow({
      where: { botId: linked.botId },
    });
    const target = { identityId: identity.id };
    const sender = delivery(messaging);
    const [id] = await system.$transaction((tx) =>
      sender.recordIn(tx, target, [
        {
          idempotencyKey: `receipt-test:${recipient}`,
          kind: "dm",
          identityId: identity.id,
          body: "Needs a receipt",
        },
      ]),
    );
    const read = () => system.messagingOutbound.findUniqueOrThrow({ where: { id: id! } });
    const timeout = () =>
      response.resolve(Response.json({ message: "Timed out" }, { status: 408 }));
    const send = sender.send([target]);
    try {
      const callback = new URL((await received.promise).status_callback);
      expect(callback.search).not.toBe("");
      if (!beforeResponse) {
        timeout();
        await send;
        expect(await read()).toMatchObject({ status: "unknown", providerHandle: null });
      }
      const handle = `upstream-${id}`;
      const receipt = ({
        address = recipient,
        secret = signingSecret,
        status = declined ? "DECLINED" : "DELIVERED",
        url = callback,
      } = {}) =>
        new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json", "sb-signing-secret": secret },
          body: JSON.stringify({
            is_outbound: true,
            message_handle: handle,
            status,
            service: "iMessage",
            from_number: line,
            to_number: address,
          }),
        });
      expect(
        (await messaging.handleWebhook("sendblue", receipt({ secret: "wrong" })))?.status,
      ).toBe(401);
      const altered = new URL(callback);
      altered.searchParams.set("attempt", altered.searchParams.get("attempt")?.slice(1) ?? "");
      for (const invalid of [receipt({ address: "+15550100009" }), receipt({ url: altered })]) {
        expect((await messaging.handleWebhook("sendblue", invalid))?.status).toBe(200);
      }
      expect(await read()).toMatchObject({ providerHandle: null, deliveredAt: null });
      if (beforeResponse) {
        expect(
          (await messaging.handleWebhook("sendblue", receipt({ status: "SENT" })))?.status,
        ).toBe(200);
        expect(await read()).toMatchObject({
          status: "sent",
          providerHandle: handle,
          deliveredAt: null,
        });
      }
      for (const _ of [1, 2]) {
        expect((await messaging.handleWebhook("sendblue", receipt()))?.status).toBe(200);
      }
      timeout();
      await send;
      await sender.sendJob(id!);
      expect(fetch).toHaveBeenCalledOnce();
      expect(await read()).toMatchObject({
        status: declined ? "failed" : "sent",
        providerHandle: handle,
        deliveredAt: declined ? null : expect.any(Date),
      });
      expect(await job(messagingSendJobKey(id!))).toBeUndefined();
      expect(
        await system.messagingIdentity.findUniqueOrThrow({ where: { id: identity.id } }),
      ).toMatchObject({ outboundSinceInbound: declined ? 0 : 1 });
    } finally {
      timeout();
      await send;
      await jobs.cancel(messagingSendJobKey(id!));
      await system.messagingOutbound.deleteMany({ where: { id: id! } });
      await system.messagingIdentity.deleteMany({ where: { id: identity.id } });
      await system.organization.deleteMany({ where: { id: linked.spaceId } });
      await system.user.deleteMany({ where: { id: linked.userId! } });
      await messaging.stopReceiving();
    }
  });

  it.each([
    { status: "delivered", type: "text", mimeType: null },
    { status: "failed", type: "text", mimeType: null },
    { status: "delivered", type: "audio", mimeType: "audio/mpeg" },
    { status: "failed", type: "document", mimeType: "application/pdf" },
  ])(
    "reconciles a WhatsApp $type receipt ($status) after the response was lost",
    async ({ status, type, mimeType }) => {
      const phoneNumberId = "123";
      const recipient = status === "delivered" ? "15550100005" : "US.15550100000000006";
      const recipientField = status === "delivered" ? "recipient_id" : "recipient_user_id";
      const appSecret = "fake-app-secret";
      const [platform] = messagingPlatformsFromEnv({
        whatsappPhoneNumberId: phoneNumberId,
        whatsappAccessToken: "fake-access-token",
        whatsappAppSecret: appSecret,
        whatsappVerifyToken: "fake-verify-token",
      });
      const messages = vi.fn((_body: Record<string, unknown>) =>
        Response.json({}, { status: 408 }),
      );
      const upload = vi.fn(() => Response.json({ id: "media-fixture" }));
      const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
        if (String(url).endsWith("/media")) return upload();
        return init?.method === "POST"
          ? messages(JSON.parse(String(init.body)))
          : Response.json({ verified_name: "Test line" });
      });
      const messaging = new ChatSdkMessagingSurface([platform!]);
      messaging.onInbound(async (event) => {
        if (event.type === "status") await applyMessagingOutboundStatus(system, event, jobs);
      });
      const linked = await provisionMessagingIdentity(system, {
        provider: "whatsapp",
        address: recipient,
        dmThreadId: `whatsapp:${phoneNumberId}:${recipient}`,
      });
      const identity = await system.messagingIdentity.findUniqueOrThrow({
        where: { botId: linked.botId },
      });
      const target = { identityId: identity.id };
      const sender = delivery(messaging);
      const artifact = mimeType
        ? await system.artifact.create({
            data: {
              spaceId: linked.spaceId,
              userId: linked.userId!,
              name: "sample",
              mimeType,
              size: 3,
              hash: "fixture-hash",
              storageKey: "fixture-key",
            },
          })
        : undefined;
      const [id] = await system.$transaction((tx) =>
        sender.recordIn(tx, target, [
          {
            idempotencyKey: artifact
              ? `msg:file-receipt-fixture:file:${artifact.id}`
              : `whatsapp-receipt-test:${recipient}`,
            kind: "dm",
            identityId: identity.id,
            body: artifact ? "" : "Needs a receipt",
          },
        ]),
      );
      const read = () => system.messagingOutbound.findUniqueOrThrow({ where: { id: id! } });
      try {
        vi.stubGlobal("fetch", fetch);
        await sender.send([target]);
        expect(await read()).toMatchObject({ status: "unknown", providerHandle: null });
        const message = messages.mock.calls[0]?.[0];
        expect(message).toMatchObject({
          type,
          ...(artifact ? { [type]: { id: "media-fixture" } } : {}),
        });
        const reference = message?.biz_opaque_callback_data;
        expect(typeof reference).toBe("string");
        const handle = `wamid.fixture-${id}`;
        const receipt = ({
          line = phoneNumberId,
          address = recipient,
          secret = appSecret,
          token = reference,
          outcome = String(status),
        } = {}) => {
          const body = JSON.stringify({
            object: "whatsapp_business_account",
            entry: [
              {
                changes: [
                  {
                    field: "messages",
                    value: {
                      metadata: { phone_number_id: line },
                      statuses: [
                        {
                          id: handle,
                          status: outcome,
                          [recipientField]: address,
                          biz_opaque_callback_data: token,
                        },
                      ],
                    },
                  },
                ],
              },
            ],
          });
          return new Request("https://api.example.test/api/v1/messaging/webhook/whatsapp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
            },
            body,
          });
        };
        expect(
          (await messaging.handleWebhook("whatsapp", receipt({ secret: "wrong" })))?.status,
        ).toBe(401);
        for (const invalid of [
          receipt({ line: "456" }),
          receipt({ address: "15550100009" }),
          receipt({ token: String(reference).slice(1) }),
        ]) {
          expect((await messaging.handleWebhook("whatsapp", invalid))?.status).toBe(200);
        }
        expect(await read()).toMatchObject({ status: "unknown", providerHandle: null });
        if (status === "delivered") {
          expect(
            (await messaging.handleWebhook("whatsapp", receipt({ outcome: "sent" })))?.status,
          ).toBe(200);
          expect(await read()).toMatchObject({
            status: "sent",
            providerHandle: handle,
            deliveredAt: null,
          });
        }
        expect((await messaging.handleWebhook("whatsapp", receipt()))?.status).toBe(200);
        expect((await messaging.handleWebhook("whatsapp", receipt()))?.status).toBe(200);
        await sender.sendJob(id!);
        expect(messages).toHaveBeenCalledOnce();
        expect(upload).toHaveBeenCalledTimes(artifact ? 1 : 0);
        expect(await read()).toMatchObject({
          status: status === "delivered" ? "sent" : "failed",
          providerHandle: handle,
          deliveredAt: status === "delivered" ? expect.any(Date) : null,
          failureCode: status === "delivered" ? null : "provider_refused",
        });
        expect(await job(messagingSendJobKey(id!))).toBeUndefined();
        expect(
          await system.messagingIdentity.findUniqueOrThrow({ where: { id: identity.id } }),
        ).toMatchObject({
          outboundSinceInbound: status === "delivered" ? 1 : 0,
        });
      } finally {
        vi.unstubAllGlobals();
        await jobs.cancel(messagingSendJobKey(id!));
        await system.messagingOutbound.deleteMany({ where: { id: id! } });
        await system.messagingIdentity.deleteMany({ where: { id: identity.id } });
        await system.organization.deleteMany({ where: { id: linked.spaceId } });
        await system.user.deleteMany({ where: { id: linked.userId! } });
        await messaging.shutdown();
      }
    },
  );

  it("keeps a confirmed permanent refusal out of manual retries", async () => {
    const target = { identityId };
    const { messaging, sendToThread } = surface(async () => {
      throw new MessagingSendError(new Error("The platform refused the destination"), {
        permanent: true,
        retryAfterMs: null,
      });
    });
    const sender = delivery(messaging);
    const [id] = await system.$transaction((tx) =>
      sender.recordIn(tx, target, [
        {
          idempotencyKey: `permanent-refusal:${randomUUID()}`,
          kind: "dm",
          identityId,
          body: "A destination refused this test message",
        },
      ]),
    );
    const send = vi.fn(async () => undefined);
    const failed = createFailedDeliveries({ prisma: system, jobs, send });
    try {
      await sender.send([target]);
      expect(
        await system.messagingOutbound.findUniqueOrThrow({ where: { id: id! } }),
      ).toMatchObject({ status: "failed", failureCode: "permanent_refusal" });
      await expect(failed.resend({ spaceId: identity.spaceId, id: id! })).rejects.toMatchObject({
        code: "messaging_delivery_not_retryable",
      });
      expect(sendToThread).toHaveBeenCalledOnce();
      expect(send).not.toHaveBeenCalled();
      expect(await job(messagingSendJobKey(id!))).toBeUndefined();
    } finally {
      await jobs.cancel(messagingSendJobKey(id!));
      await system.messagingOutbound.deleteMany({ where: { id: id! } });
    }
  });

  it("backs up a manual retry even if the direct send never runs", async () => {
    const message = await system.messagingOutbound.create({
      data: {
        idempotencyKey: `manual-retry:${randomUUID()}`,
        kind: "dm",
        identityId,
        body: "Retry this failed message",
        status: "failed",
        providerHandle: "previous-attempt",
        failureCode: "retry_exhausted",
      },
    });
    const send = vi.fn(async () => undefined);
    const failures = createFailedDeliveries({ prisma: system, jobs, send });
    const key = messagingSendJobKey(message.id);

    try {
      const request = { id: message.id, spaceId: identity.spaceId };
      await Promise.all([failures.resend(request), failures.resend(request)]);
      expect(send).toHaveBeenCalledOnce();
      expect((await job(key))?.identifier).toBe("messaging.send");

      const fake = surface();
      const sender = delivery(fake.messaging);
      await sender.sendJob(message.id, { number: 1, max: 5 });
      await sender.sendJob(message.id, { number: 1, max: 5 });
      expect(fake.sent).toEqual([message.body]);
      expect(
        await system.messagingOutbound.findUniqueOrThrow({ where: { id: message.id } }),
      ).toMatchObject({
        status: "sent",
        providerHandle: "handle-1",
        idempotencyKey: message.idempotencyKey,
      });
      expect(await job(key)).toBeUndefined();
    } finally {
      await jobs.cancel(key);
      await system.messagingOutbound.delete({ where: { id: message.id } });
    }
  });

  it("moves the backup job to now on a clean failure, or to the provider's retry-after", async () => {
    const retryAfter = lane();
    const [limited] = await record(retryAfter, ["limited"]);
    const rateLimited = surface(async () => {
      throw new MessagingSendError(new Error("429"), { permanent: false, retryAfterMs: 30_000 });
    });
    const before = Date.now();
    await delivery(rateLimited.messaging).send([retryAfter]);
    const limitedJob = await job(messagingSendJobKey(limited!));
    expect({
      status: await statuses(retryAfter.threadId),
      attempts: limitedJob?.attempts,
    }).toEqual({ status: ["limited:retry"], attempts: 0 });
    expect(limitedJob!.run_at.getTime()).toBeGreaterThanOrEqual(before + 29_000);
    expect(limitedJob!.run_at.getTime()).toBeLessThan(before + 40_000);

    const now = lane();
    const [failed] = await record(now, ["flaky"]);
    const flaky = surface(async () => {
      throw new MessagingSendError(new Error("503"), { permanent: false, retryAfterMs: null });
    });
    await delivery(flaky.messaging).send([now]);
    expect((await job(messagingSendJobKey(failed!)))!.run_at.getTime()).toBeLessThan(
      Date.now() + 1_000,
    );
  });

  it("retries through the job queue, then gives up after the last attempt and sends what waited", async () => {
    const target = lane();
    const [head] = await record(target, ["stubborn", "waiting"]);
    await system.messagingOutbound.update({ where: { id: head! }, data: { status: "retry" } });
    let fail = true;
    const { messaging, sent } = surface(async (body) => {
      if (fail && body === "stubborn")
        throw new MessagingSendError(new Error("429"), { permanent: false, retryAfterMs: 5_000 });
      return { handle: `handle-${body}` };
    });
    const backup = delivery(messaging);

    // A middle attempt hands the failure back to the queue, keeping its retry-after.
    await expect(backup.sendJob(head!, { number: 2, max: 5 })).rejects.toBeInstanceOf(
      RetryJobLaterError,
    );
    expect(await statuses(target.threadId)).toEqual(["stubborn:retry", "waiting:pending"]);

    // The last attempt gives the message up and lets the conversation move on.
    await backup.sendJob(head!, { number: 5, max: 5 });
    expect(sent).toEqual(["waiting"]);
    expect(await statuses(target.threadId)).toEqual(["stubborn:failed", "waiting:sent"]);
    fail = false;
  });

  it("does not let a new message jump a conversation that waits on a retry", async () => {
    const target = lane();
    const [head] = await record(target, ["backing off"]);
    await system.messagingOutbound.update({ where: { id: head! }, data: { status: "retry" } });
    await record(target, ["newer"]);
    const { messaging, sent } = surface();
    await delivery(messaging).send([target]);
    expect(sent).toEqual([]);
    expect(await statuses(target.threadId)).toEqual(["backing off:retry", "newer:pending"]);
  });

  it("sends each message once when two processes send one conversation at the same time", async () => {
    const target = lane();
    await record(target, ["a", "b", "c"]);
    const gate = deferred();
    const sent: string[] = [];
    const slow = surface(async (body) => {
      if (body === "a") await gate.promise;
      sent.push(body);
      return { handle: `handle-${body}` };
    });
    const fast = surface(async (body) => {
      sent.push(body);
      return { handle: `handle-${body}` };
    });
    const first = delivery(slow.messaging).send([target]);
    await vi.waitFor(async () =>
      expect(await statuses(target.threadId)).toEqual(["a:in-flight", "b:pending", "c:pending"]),
    );
    // The second process finds the head in flight and leaves the conversation to it.
    await delivery(fast.messaging).send([target]);
    gate.resolve();
    await first;
    expect(sent).toEqual(["a", "b", "c"]);
    expect(await statuses(target.threadId)).toEqual(["a:sent", "b:sent", "c:sent"]);
  });

  it("never interleaves two writers of one conversation, not even on a clock tie", async () => {
    const target = lane();
    const recorder = delivery(surface().messaging);
    const rows = (prefix: string) =>
      [1, 2, 3].map((part) => ({
        idempotencyKey: `${target.threadId}:${prefix}${part}`,
        kind: "team",
        threadId: target.threadId,
        body: `${prefix}${part}`,
      }));
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    try {
      await Promise.all([
        system.$transaction((tx) => recorder.recordIn(tx, target, rows("x"))),
        system.$transaction((tx) => recorder.recordIn(tx, target, rows("y"))),
      ]);
    } finally {
      clock.mockRestore();
    }
    const order = (await statuses(target.threadId)).map((row) => row.split(":")[0]!).join(",");
    expect(["x1,x2,x3,y1,y2,y3", "y1,y2,y3,x1,x2,x3"]).toContain(order);
  });

  it("finishes what the previous release recorded and never resends its in-flight claims", async () => {
    const target = lane();
    // Rows the previous release wrote: no backup job, one claimed (sent without a handle).
    await system.messagingOutbound.createMany({
      data: [
        {
          idempotencyKey: `${target.threadId}:claimed`,
          kind: "team",
          threadId: target.threadId,
          body: "claimed by the old release",
          status: "sent",
          createdAt: new Date(Date.now() - 600_000),
        },
        {
          idempotencyKey: `${target.threadId}:queued`,
          kind: "team",
          threadId: target.threadId,
          body: "queued by the old release",
          createdAt: new Date(Date.now() - 590_000),
        },
      ],
    });
    await owner.query(
      `update messaging_outbound set "updatedAt" = now() - interval '10 minutes' where "threadId" = $1`,
      [target.threadId],
    );
    const queued = await system.messagingOutbound.findUniqueOrThrow({
      where: { idempotencyKey: `${target.threadId}:queued` },
    });
    const { messaging, sent } = surface();
    const current = delivery(messaging);

    // The safety sweep gives the job-less row a backup job, due now.
    for (let page = 0; page < 50 && !(await job(messagingSendJobKey(queued.id))); page += 1)
      await current.sweepStalled();
    expect((await job(messagingSendJobKey(queued.id)))?.identifier).toBe("messaging.send");
    // And the previous release's drain job sends it through the new path, with whatever else
    // is still unsent in the database.
    await current.drainAll();
    expect(sent).toContain("queued by the old release");
    expect(sent).not.toContain("claimed by the old release");
    expect(await statuses(target.threadId)).toEqual([
      // A stale claim of the previous release: done for this conversation, never sent again.
      "claimed by the old release:in-flight",
      "queued by the old release:sent",
    ]);
  });

  it("holds a conversation until the backup job records the head's unknown outcome", async () => {
    const target = lane();
    const [first] = await record(target, ["died mid-send", "behind it"]);
    // This release claimed the first message, then its process died: stale, but still its own.
    await owner.query(
      `UPDATE messaging_outbound
       SET status = 'sent', "claimedAt" = (now() AT TIME ZONE 'UTC') - interval '10 minutes',
         "updatedAt" = (now() AT TIME ZONE 'UTC') - interval '10 minutes'
       WHERE id = $1`,
      [first],
    );
    await owner.query(`DELETE FROM graphile_worker._private_jobs WHERE key = $1`, [
      messagingSendJobKey(first!),
    ]);
    const { messaging, sent } = surface();
    const current = delivery(messaging);
    await current.send([target]);
    expect(sent).toEqual([]);

    // Its job gave up, so recovery records its outcome before sending the message behind it.
    for (let page = 0; page < 50 && !(await job(messagingSendJobKey(first!))); page += 1)
      await current.sweepStalled();
    expect((await job(messagingSendJobKey(first!)))?.identifier).toBe("messaging.send");
    await current.sendJob(first!);
    expect(sent).toEqual(["behind it"]);
    expect(await statuses(target.threadId)).toEqual(["died mid-send:unknown", "behind it:sent"]);
  });

  it("works beside the previous release, which takes over and settles a marked send without the mark", async () => {
    const target = lane();
    const [first] = await record(target, ["taken over", "next"]);
    const stale = await owner.query<{ at: Date }>(
      `UPDATE messaging_outbound
       SET status = 'sent', "claimedAt" = (now() AT TIME ZONE 'UTC') - interval '10 minutes',
         "updatedAt" = (now() AT TIME ZONE 'UTC') - interval '10 minutes'
       WHERE id = $1 RETURNING "updatedAt" AS at`,
      [first],
    );
    // The previous release's backup job takes the stale claim over and settles it, as it writes
    // both: compare-and-sets that never touch the mark.
    const claimed = await owner.query<{ at: Date }>(
      `UPDATE messaging_outbound SET status = 'sent', "updatedAt" = now() AT TIME ZONE 'UTC'
       WHERE id = $1 AND status = 'sent' AND "providerHandle" IS NULL AND "updatedAt" = $2
       RETURNING "updatedAt" AS at`,
      [first, stale.rows[0]!.at],
    );
    expect(claimed.rowCount).toBe(1);
    await owner.query(
      `UPDATE messaging_outbound SET "providerHandle" = 'h-previous'
       WHERE id = $1 AND status = 'sent' AND "providerHandle" IS NULL AND "updatedAt" = $2`,
      [first, claimed.rows[0]!.at],
    );
    await owner.query(`DELETE FROM graphile_worker._private_jobs WHERE key = $1`, [
      messagingSendJobKey(first!),
    ]);

    // A settled row that kept a stale mark holds nothing and is never sent again.
    const { messaging, sent } = surface();
    const current = delivery(messaging);
    await current.send([target]);
    expect(sent).toEqual(["next"]);
    for (let page = 0; page < 50; page += 1) await current.sweepStalled();
    expect(await job(messagingSendJobKey(first!))).toBeUndefined();
    expect(await statuses(target.threadId)).toEqual(["taken over:sent", "next:sent"]);
  });

  async function dmRun(status: "running" | "completed", reply: string) {
    seq += 2;
    const source = await system.message.create({
      data: {
        threadId: identity.threadId,
        seq,
        role: "user",
        blocks: [{ kind: "text", text: "hi" }],
        clientNonce: `delivery-src-${seq}-${address}`,
      },
    });
    const task = await system.task.create({
      data: { ...identity, prompt: "delivery fixture", status: "completed" },
    });
    const run = await system.run.create({
      data: {
        ...identity,
        taskId: task.id,
        status,
        trigger: "messaging",
        sourceMessageId: source.id,
      },
    });
    await system.message.create({
      data: {
        threadId: identity.threadId,
        seq: seq + 1,
        role: "bot",
        botId: identity.botId,
        runId: run.id,
        blocks: [{ kind: "text", text: reply }],
      },
    });
    return run;
  }

  it("schedules a backup for every chat run's reply as the run ends, which a direct delivery removes", async () => {
    const run = await dmRun("running", "the answer");
    // However the run ends, its reply job commits with the status change.
    await system.run.update({ where: { id: run.id }, data: { status: "completed" } });
    const backup = await job(messagingReplyJobKey(run.id));
    expect(backup?.identifier).toBe("messaging.reply");
    expect(backup!.run_at.getTime()).toBeGreaterThan(Date.now() + 60_000);

    const cancelled = await dmRun("running", "never finished");
    await system.run.update({ where: { id: cancelled.id }, data: { status: "cancelled" } });
    expect((await job(messagingReplyJobKey(cancelled.id)))!.run_at.getTime()).toBeLessThan(
      Date.now() + 1_000,
    );

    // The process that finished the run delivers at once, without any polling.
    const { messaging, sent } = surface();
    await delivery(messaging).deliverRun(run.id);
    expect(sent).toEqual(["the answer"]);
    expect(await job(messagingReplyJobKey(run.id))).toBeUndefined();
    expect(
      (await system.run.findUniqueOrThrow({ where: { id: run.id } })).messagingMirroredAt,
    ).not.toBeNull();
  });

  it("records a run's reply once when the reply job and the finishing process both deliver it", async () => {
    const run = await dmRun("completed", "only once");
    const { messaging, sent } = surface();
    await Promise.all([
      delivery(messaging).deliverRun(run.id),
      delivery(messaging).deliverRun(run.id),
    ]);
    expect(sent).toEqual(["only once"]);
    expect(await system.messagingOutbound.count({ where: { identityId, body: "only once" } })).toBe(
      1,
    );
  });
  it("waits behind a message the previous release claimed under the same lock, never beside it", async () => {
    const target = lane();
    await system.messagingChannel.create({
      data: { provider: "telegram", threadId: target.threadId, name: "Overlap" },
    });
    const [first] = await record(target, ["claimed by the old drain", "next"]);
    const { messaging, sent } = surface();
    // The previous release's drain: the channel row lock, then pending -> sent before its send.
    const old = await owner.connect();
    try {
      await old.query("BEGIN");
      await old.query(`SELECT id FROM messaging_channels WHERE "threadId" = $1 FOR UPDATE`, [
        target.threadId,
      ]);
      const sending = delivery(messaging).send([target]);
      await old.query(
        `UPDATE messaging_outbound SET status = 'sent', "updatedAt" = now() WHERE id = $1 AND status = 'pending'`,
        [first],
      );
      await old.query("COMMIT");
      await sending;
    } finally {
      old.release();
    }
    // Its send may still be running, so the next message waits.
    expect({ sent, status: await statuses(target.threadId) }).toEqual({
      sent: [],
      status: ["claimed by the old drain:in-flight", "next:pending"],
    });

    // Once the old drain saved its handle, the conversation moves on.
    await system.messagingOutbound.update({
      where: { id: first! },
      data: { providerHandle: "h-1" },
    });
    await delivery(messaging).send([target]);
    expect(sent).toEqual(["next"]);
  });

  it("marks its own sends in flight the way the previous release recognises them", async () => {
    const target = lane();
    const [first, second] = await record(target, ["in flight", "behind it"]);
    const gate = deferred();
    const slow = surface(async () => {
      await gate.promise;
      return { handle: "h-1" };
    });
    const sending = delivery(slow.messaging).send([target]);
    await vi.waitFor(async () =>
      expect(await statuses(target.threadId)).toEqual(["in flight:in-flight", "behind it:pending"]),
    );
    // The previous release's blocker check for the row behind it.
    const { rows } = await owner.query(
      `SELECT id FROM messaging_outbound
       WHERE "identityId" IS NULL AND "threadId" = $1
         AND ((status = 'pending' AND id <> $2 AND "createdAt" < (SELECT "createdAt" FROM messaging_outbound WHERE id = $2))
           OR (status = 'sent' AND "providerHandle" IS NULL AND "updatedAt" > now() - interval '2 minutes'))`,
      [target.threadId, second],
    );
    expect(rows.map((row) => row.id)).toEqual([first]);
    gate.resolve();
    await sending;
    expect(await statuses(target.threadId)).toEqual(["in flight:sent", "behind it:sent"]);
  });

  it("queues reply jobs for chat runs the previous release left to its recovery scan", async () => {
    const left = await dmRun("completed", "left for the scan");
    const delivered = await dmRun("completed", "already mirrored");
    await system.run.update({
      where: { id: delivered.id },
      data: { messagingMirroredAt: new Date() },
    });
    const old = await dmRun("completed", "too old to send now");
    // Runs that ended before the run-end trigger existed have no reply job.
    await owner.query(`DELETE FROM graphile_worker._private_jobs WHERE key = ANY($1::text[])`, [
      [left.id, delivered.id, old.id].map(messagingReplyJobKey),
    ]);
    await owner.query(
      `UPDATE runs SET "completedAt" = (now() AT TIME ZONE 'UTC') - interval '1 hour' WHERE id = ANY($1::text[])`,
      [[left.id, delivered.id]],
    );
    await owner.query(
      `UPDATE runs SET "completedAt" = (now() AT TIME ZONE 'UTC') - interval '3 days' WHERE id = $1`,
      [old.id],
    );
    const migration = readFileSync(
      fileURLToPath(
        new URL(
          "../../../db/prisma/migrations/20261214120006_queue_unsent_run_replies/migration.sql",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    const client = await owner.connect();
    try {
      await client.query("BEGIN");
      // Applied before the deferred drop of the column it reads.
      await client.query(
        `ALTER TABLE runs ADD COLUMN IF NOT EXISTS "teamChatMirroredAt" TIMESTAMP(3)`,
      );
      await client.query(migration);
      const { rows } = await client.query<{ key: string; payload: unknown; due: boolean }>(
        `SELECT key, payload, run_at > now() + interval '9 minutes' AS due
         FROM graphile_worker._private_jobs WHERE key = ANY($1::text[])`,
        [[left.id, delivered.id, old.id].map(messagingReplyJobKey)],
      );
      // Due once the previous release has stopped.
      expect(rows).toEqual([
        { key: messagingReplyJobKey(left.id), payload: { runId: left.id }, due: true },
      ]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
});
