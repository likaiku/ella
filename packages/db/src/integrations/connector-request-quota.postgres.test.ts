import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";
import { reserveConnectorRequest } from "./connector-request-quota.js";

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

describePostgres("connector request quotas (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  const prefix = `quota-test-${randomUUID()}`;
  const keys: string[] = [];

  beforeAll(() => {
    db = createDb(process.env.DATABASE_URL!);
  });

  afterAll(async () => {
    await runAsSystem("clean up connector quota fixtures", () =>
      db.prisma.connectorRequestWindow.deleteMany({ where: { key: { in: keys } } }),
    );
    await db.prisma.$disconnect();
  });

  function key(name: string): string {
    const value = `${prefix}-${name}`;
    keys.push(value);
    return value;
  }

  async function used(name: string): Promise<number> {
    const rows = await runAsSystem(
      "read connector quota fixture",
      () =>
        db.prisma.$queryRaw<Array<{ used: number }>>`
        SELECT "used" FROM "connector_request_windows" WHERE "key" = ${name}
      `,
    );
    return rows[0]?.used ?? 0;
  }

  it("does not oversell a window under concurrent reservations", async () => {
    const quotaKey = key("concurrent");
    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        reserveConnectorRequest(db.prisma, [{ key: quotaKey, limit: 5, windowSeconds: 60 }]),
      ),
    );

    expect(results.filter((retryAt) => retryAt === undefined)).toHaveLength(5);
    expect(results.filter((retryAt) => retryAt !== undefined)).toHaveLength(7);
    expect(await used(quotaKey)).toBe(5);
  });

  it("rolls back earlier debits when a later quota is exhausted", async () => {
    const first = key("rollback-first");
    const second = key("rollback-second");
    await reserveConnectorRequest(db.prisma, [
      { key: first, limit: 5, windowSeconds: 60 },
      { key: second, limit: 1, windowSeconds: 60 },
    ]);
    expect(await used(first)).toBe(1);
    expect(await used(second)).toBe(1);

    const retryAt = await reserveConnectorRequest(db.prisma, [
      { key: first, limit: 5, windowSeconds: 60 },
      { key: second, limit: 1, windowSeconds: 60 },
    ]);

    expect(retryAt).toEqual(expect.any(Number));
    expect(await used(first)).toBe(1);
    expect(await used(second)).toBe(1);
  });
});
