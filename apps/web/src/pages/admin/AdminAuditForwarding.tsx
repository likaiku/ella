import type { AdminAuditTestDelivery } from "@ella/contracts";
import { Button, Card, CardContent, SectionHeading, Spinner } from "@ella/ui-web";
import { useLingui as useLinguiRuntime } from "@lingui/react";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { useAdminAccess } from "./admin-access";

/**
 * The deployment forwards its audit log to one receiver set on the server, so this shows that
 * setting, where forwarding stands, and lets an operator prove the receiver accepts a post. The
 * webhook URL itself stays on the server, since it can carry a token.
 */
export function AdminAuditForwarding() {
  const { t } = useLingui();
  const { i18n } = useLinguiRuntime();
  const dateTime = new Intl.DateTimeFormat(i18n.locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const { can } = useAdminAccess();
  const queries = useSpaceQueries();
  const status = useQuery(queries.admin.audit.forwarding.queryOptions());
  const [delivery, setDelivery] = useState<AdminAuditTestDelivery | null>(null);
  const test = useSave<void, AdminAuditTestDelivery>({
    save: (_input, rpc) => rpc.admin.audit.testForwarding(),
    stale: [queries.admin.audit.forwarding.key()],
    onSaved: (saved) => setDelivery(saved),
  });
  if (!can("admin.audit.read")) return null;
  const nextAttempt = status.data?.nextAttemptAt
    ? dateTime.format(new Date(status.data.nextAttemptAt))
    : t`unknown`;

  return (
    <section className="mt-6" data-testid="audit-forwarding">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <SectionHeading as="h2" variant="heading" className="text-lg">
          {t`Audit forwarding`}
        </SectionHeading>
        {status.data?.configured ? (
          <Button
            variant="outline"
            disabled={test.pending}
            onClick={() => {
              setDelivery(null);
              test.run();
            }}
            data-testid="audit-forwarding-test"
          >
            {test.pending ? t`Sending…` : t`Send test event`}
          </Button>
        ) : null}
      </div>

      <Card className="mt-3">
        <CardContent>
          {status.isPending ? (
            <div className="grid min-h-24 place-items-center">
              <Spinner aria-label={t`Loading forwarding status…`} />
            </div>
          ) : status.isError || !status.data ? (
            <p role="alert" className="text-body text-destructive">
              {errorText(status.error, t`Could not read forwarding status.`)}
            </p>
          ) : !status.data.configured ? (
            <p className="text-body text-muted-foreground">
              {t`Off. Set AUDIT_LOG_WEBHOOK_URL on the server to forward the audit log.`}
            </p>
          ) : (
            <>
              <dl className="grid gap-x-8 text-body sm:grid-cols-2">
                <Fact label={t`Receiver`} value={status.data.destinationHost ?? "—"} />
                <Fact
                  label={t`Authorization`}
                  value={status.data.authorizationConfigured ? t`Set` : t`None`}
                />
                <Fact label={t`Retention`} value={t`${status.data.retentionDays} days`} />
                <Fact label={t`Waiting to send`} value={String(status.data.pending)} />
                <Fact
                  label={t`Last forwarded`}
                  value={
                    status.data.lastForwardedAt
                      ? dateTime.format(new Date(status.data.lastForwardedAt))
                      : t`Nothing yet`
                  }
                />
                <Fact
                  label={t`Failed attempts`}
                  value={
                    status.data.failures
                      ? t`${status.data.failures} (next try ${nextAttempt})`
                      : t`None`
                  }
                />
              </dl>
              {delivery ? (
                <p
                  role="status"
                  data-testid="audit-forwarding-result"
                  className={`mt-3 text-body ${delivery.ok ? "text-success" : "text-destructive"}`}
                >
                  {delivery.ok
                    ? t`The receiver accepted the test event.`
                    : t`The receiver refused the test event: ${delivery.error ?? "unknown error"}.`}
                </p>
              ) : test.error ? (
                <p role="alert" className="mt-3 text-body text-destructive">
                  {errorText(test.error, t`Could not send a test event.`)}
                </p>
              ) : null}
              <h3 className="mt-4 text-body font-medium">{t`Recently forwarded`}</h3>
              {status.data.recent.length === 0 ? (
                <p className="mt-1 text-body text-muted-foreground">{t`Nothing yet.`}</p>
              ) : (
                <ul className="mt-1 divide-y divide-border text-body">
                  {status.data.recent.map((event) => (
                    <li key={event.id} className="flex items-center justify-between gap-3 py-1.5">
                      <span className="min-w-0 truncate font-mono text-body-sm">
                        {event.action}
                      </span>
                      <span className="flex shrink-0 items-baseline gap-2 text-body-sm text-muted-foreground">
                        {event.actorLabel ? <span>{event.actorLabel}</span> : null}
                        <span>{dateTime.format(new Date(event.createdAt))}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-border py-1.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-end">{value}</dd>
    </div>
  );
}
