import {
  Badge,
  Button,
  Card,
  CardContent,
  Field,
  FieldLabel,
  Input,
  OptionSelect,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@ella/ui-web";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import type { FormEvent } from "react";
import { useState } from "react";
import { useSpaceQueries } from "../../lib/query/query";
import { AdminAuditForwarding } from "./AdminAuditForwarding";
import {
  AdminEmpty,
  AdminPage,
  AdminPagination,
  AdminQueryState,
  useAdminPagination,
} from "./admin-page-parts";

const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

export function AdminAuditPage() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const { params, cursor, applyParams, nextPage, previousPage, canPrevious } = useAdminPagination();
  const [action, setAction] = useState(params.get("action") ?? "");
  const [from, setFrom] = useState(params.get("from") ?? "");
  const [to, setTo] = useState(params.get("to") ?? "");
  const audit = useQuery(
    queries.admin.audit.list.queryOptions({
      input: {
        scope: (params.get("scope") as "platform" | "organization" | "all" | null) ?? "all",
        action: params.get("action") || undefined,
        outcome: (params.get("outcome") as "success" | "failure" | "denied" | null) ?? undefined,
        from: params.get("from") || undefined,
        to: params.get("to") || undefined,
        cursor,
        limit: 100,
      },
    }),
  );

  function applyFilters(event?: FormEvent) {
    event?.preventDefault();
    applyParams((next) => {
      const setFilter = (key: string, value: string) => {
        if (value) next.set(key, value);
        else next.delete(key);
      };
      setFilter("action", action.trim());
      setFilter("from", from ? new Date(from).toISOString() : "");
      setFilter("to", to ? new Date(to).toISOString() : "");
    });
  }

  function setChoice(key: string, value: string, all: string) {
    applyParams((next) => {
      if (value === all) next.delete(key);
      else next.set(key, value);
    });
  }

  return (
    <AdminPage
      title={t`Security & audit`}
      description={t`Administrative actions and their outcomes.`}
    >
      <AdminAuditForwarding />
      <form className="mt-6 grid gap-3 md:grid-cols-2 xl:grid-cols-5" onSubmit={applyFilters}>
        <Field className="xl:col-span-2">
          <FieldLabel htmlFor="audit-action">{t`Action`}</FieldLabel>
          <Input
            id="audit-action"
            value={action}
            onChange={(event) => setAction(event.target.value)}
            placeholder={t`For example, platform.settings.updated`}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="audit-from">{t`From`}</FieldLabel>
          <Input
            id="audit-from"
            type="date"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="audit-to">{t`To`}</FieldLabel>
          <Input
            id="audit-to"
            type="date"
            value={to}
            onChange={(event) => setTo(event.target.value)}
          />
        </Field>
        <Button type="submit" variant="outline" className="self-end">
          <Search aria-hidden="true" />
          {t`Filter`}
        </Button>
      </form>
      <div className="mt-3 flex flex-wrap gap-2">
        <OptionSelect
          value={params.get("scope") ?? "all"}
          aria-label={t`Audit scope`}
          options={[
            { value: "all", label: t`All scopes` },
            { value: "platform", label: t`Platform` },
            { value: "organization", label: t`Organization` },
          ]}
          onValueChange={(value) => setChoice("scope", value, "all")}
          className="w-40"
        />
        <OptionSelect
          value={params.get("outcome") ?? "all"}
          aria-label={t`Audit outcome`}
          options={[
            { value: "all", label: t`All outcomes` },
            { value: "success", label: t`Success` },
            { value: "failure", label: t`Failure` },
            { value: "denied", label: t`Denied` },
          ]}
          onValueChange={(value) => setChoice("outcome", value, "all")}
          className="w-40"
        />
      </div>

      <Card className="mt-4">
        <CardContent className="px-0">
          <AdminQueryState query={audit}>
            {(data) =>
              data.events.length === 0 ? (
                <AdminEmpty title={t`No audit events`} description={t`Try different filters.`} />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t`Time`}</TableHead>
                      <TableHead>{t`Scope`}</TableHead>
                      <TableHead>{t`Actor`}</TableHead>
                      <TableHead>{t`Action`}</TableHead>
                      <TableHead>{t`Target`}</TableHead>
                      <TableHead>{t`Outcome`}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.events.map((event) => (
                      <TableRow key={event.id}>
                        <TableCell className="whitespace-nowrap text-muted-foreground">
                          {dateTime.format(new Date(event.createdAt))}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">{event.scope}</Badge>
                        </TableCell>
                        <TableCell>
                          <div>{event.actorLabel ?? event.actorType}</div>
                        </TableCell>
                        <TableCell className="font-mono text-body-sm">{event.action}</TableCell>
                        <TableCell>{event.targetLabel ?? "—"}</TableCell>
                        <TableCell>
                          <Badge
                            variant={event.outcome === "success" ? "secondary" : "destructive"}
                          >
                            {event.outcome}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )
            }
          </AdminQueryState>
        </CardContent>
      </Card>
      <AdminPagination
        nextCursor={audit.data?.nextCursor ?? null}
        onNext={nextPage}
        onPrevious={previousPage}
        canPrevious={canPrevious}
      />
    </AdminPage>
  );
}
