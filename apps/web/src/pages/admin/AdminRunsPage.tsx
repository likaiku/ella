import { RunStatus } from "@ella/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Card,
  CardContent,
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  ListSearchInput,
  OptionSelect,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
} from "@ella/ui-web";
import { useLingui as useLinguiRuntime } from "@lingui/react";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import type { FormEvent } from "react";
import { useState } from "react";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { useAdminAccess } from "./admin-access";
import {
  AdminEmpty,
  AdminPage,
  AdminPagination,
  AdminQueryState,
  useAdminPagination,
} from "./admin-page-parts";

const activeStatuses = new Set([
  "queued",
  "leased",
  "running",
  "waiting_input",
  "waiting_takeover",
]);

export function AdminRunsPage() {
  const { t } = useLingui();
  const { i18n } = useLinguiRuntime();
  const dateTime = new Intl.DateTimeFormat(i18n.locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const { can } = useAdminAccess();
  const duration = new Intl.NumberFormat(i18n.locale, {
    style: "unit",
    unit: "second",
    unitDisplay: "short",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const statusLabels = {
    queued: t`Queued`,
    leased: t`Starting`,
    running: t`Running`,
    waiting_input: t`Waiting for input`,
    waiting_takeover: t`Waiting for takeover`,
    completed: t`Completed`,
    failed: t`Failed`,
    cancelled: t`Cancelled`,
  } satisfies Record<RunStatus, string>;
  const canCancel = can("admin.runs.cancel");
  const queries = useSpaceQueries();
  const { params, cursor, applyParams, nextPage, previousPage, canPrevious } = useAdminPagination();
  const parsedStatus = RunStatus.safeParse(params.get("status"));
  const status = parsedStatus.success ? parsedStatus.data : undefined;
  const [search, setSearch] = useState(params.get("query") ?? "");
  const runs = useQuery(
    queries.admin.runs.list.queryOptions({
      input: {
        query: params.get("query") || undefined,
        status: status ?? undefined,
        spaceId: params.get("spaceId") ?? undefined,
        cursor,
        limit: 50,
      },
    }),
  );
  const cancel = useSave<{ id: string; reason: string }>({
    save: (input, rpc) => rpc.admin.runs.cancel(input),
    stale: [queries.admin.runs.list.key()],
    onSaved: () => {
      setSelected(null);
      setDetailId(null);
      setReason("");
    },
  });
  const [selected, setSelected] = useState<NonNullable<typeof runs.data>["items"][number] | null>(
    null,
  );
  const [detailId, setDetailId] = useState<string | null>(null);
  const details = runs.data?.items.find((run) => run.id === detailId);
  const [reason, setReason] = useState("");

  function applyFilters(event?: FormEvent) {
    event?.preventDefault();
    applyParams((next) => {
      if (search.trim()) next.set("query", search.trim());
      else next.delete("query");
    });
  }

  function close(open: boolean) {
    if (!open && !cancel.pending) {
      setSelected(null);
      setReason("");
      cancel.reset();
    }
  }

  function confirm(event: FormEvent) {
    event.preventDefault();
    if (!canCancel || !selected || reason.trim().length < 8 || cancel.pending) return;
    cancel.run({ id: selected.id, reason: reason.trim() });
  }

  return (
    <AdminPage title={t`Runs`}>
      <form className="mt-6 flex flex-wrap items-end gap-2" onSubmit={applyFilters}>
        <div className="min-w-64 flex-1">
          <ListSearchInput
            query={search}
            setQuery={setSearch}
            label={t`Search runs`}
            placeholder={t`Search by agent or space`}
          />
        </div>
        <OptionSelect
          value={status ?? "all"}
          aria-label={t`Run status`}
          options={[
            { value: "all", label: t`All runs` },
            { value: "running", label: statusLabels.running },
            { value: "waiting_input", label: statusLabels.waiting_input },
            { value: "completed", label: statusLabels.completed },
            { value: "failed", label: statusLabels.failed },
            { value: "cancelled", label: statusLabels.cancelled },
          ]}
          onValueChange={(next) => {
            applyParams((updated) => {
              if (next === "all") updated.delete("status");
              else updated.set("status", next);
            });
          }}
          className="w-44"
        />
        <Button type="submit" variant="outline">
          <Search aria-hidden="true" />
          {t`Search`}
        </Button>
      </form>

      <Card className="mt-4">
        <CardContent className="px-0">
          <AdminQueryState query={runs}>
            {(data) =>
              data.items.length === 0 ? (
                <AdminEmpty
                  title={t`No runs found`}
                  description={t`Try a different search or status.`}
                />
              ) : (
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow>
                      <TableHead>{t`Run`}</TableHead>
                      <TableHead>{t`Status`}</TableHead>
                      <TableHead>{t`Model`}</TableHead>
                      <TableHead>{t`Started`}</TableHead>
                      <TableHead>{t`Duration`}</TableHead>
                      <TableHead className="text-right">{t`Actions`}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.items.map((run) => (
                      <TableRow key={run.id}>
                        <TableCell>
                          <div className="font-medium">{run.botName}</div>
                          <div className="text-body-sm text-muted-foreground">{run.spaceName}</div>
                        </TableCell>
                        <TableCell>
                          <Badge variant={run.status === "failed" ? "destructive" : "outline"}>
                            {statusLabels[run.status]}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div>{run.modelId ?? "—"}</div>
                          <div className="text-body-sm text-muted-foreground">
                            {run.modelProvider ?? "—"}
                          </div>
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {run.startedAt
                            ? dateTime.format(new Date(run.startedAt))
                            : t`Not started`}
                        </TableCell>
                        <TableCell>
                          {run.durationMs === null ? "—" : duration.format(run.durationMs / 1000)}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button variant="text" size="sm" onClick={() => setDetailId(run.id)}>
                            {t`View details`}
                          </Button>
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
        nextCursor={runs.data?.nextCursor ?? null}
        onNext={nextPage}
        onPrevious={previousPage}
        canPrevious={canPrevious}
      />

      <Sheet
        open={details !== undefined}
        onOpenChange={(open) => {
          if (!open) setDetailId(null);
        }}
      >
        <SheetContent className="overflow-y-auto sm:max-w-md">
          {details ? (
            <>
              <SheetHeader className="border-b">
                <SheetTitle>{details.botName}</SheetTitle>
                <SheetDescription>{details.spaceName}</SheetDescription>
              </SheetHeader>
              <div className="px-4">
                <dl className="divide-y text-body-sm">
                  {[
                    [t`Status`, statusLabels[details.status]],
                    [t`Model`, details.modelId ?? "—"],
                    [
                      t`Started`,
                      details.startedAt
                        ? dateTime.format(new Date(details.startedAt))
                        : t`Not started`,
                    ],
                    [
                      t`Duration`,
                      details.durationMs === null
                        ? "—"
                        : duration.format(details.durationMs / 1000),
                    ],
                  ].map(([label, value]) => (
                    <div key={label} className="flex justify-between gap-4 py-3">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="min-w-0 text-right break-words">{value}</dd>
                    </div>
                  ))}
                </dl>
                {canCancel && activeStatuses.has(details.status) ? (
                  <Button
                    className="mt-4"
                    variant="outline"
                    onClick={() => {
                      setSelected(details);
                      setReason("");
                      cancel.reset();
                    }}
                  >{t`Cancel run`}</Button>
                ) : null}
              </div>
            </>
          ) : null}
        </SheetContent>
      </Sheet>

      <AlertDialog open={selected !== null} onOpenChange={close}>
        <AlertDialogContent>
          <form onSubmit={confirm}>
            <AlertDialogHeader>
              <AlertDialogTitle>{t`Cancel run`}</AlertDialogTitle>
              <AlertDialogDescription>
                {selected
                  ? t`${selected.botName} in ${selected.spaceName} will stop. This cannot be undone.`
                  : t`This run will stop.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <FieldGroup className="my-4">
              <Field>
                <FieldLabel htmlFor="cancel-reason">{t`Reason`}</FieldLabel>
                <Textarea
                  id="cancel-reason"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  required
                  minLength={8}
                  disabled={cancel.pending}
                  placeholder={t`Why is this run being cancelled?`}
                />
                <FieldError
                  errors={
                    cancel.error
                      ? [{ message: errorText(cancel.error, t`Could not cancel this run.`) }]
                      : []
                  }
                />
              </Field>
            </FieldGroup>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={cancel.pending}>{t`Cancel`}</AlertDialogCancel>
              <AlertDialogAction
                type="submit"
                variant="destructive"
                disabled={reason.trim().length < 8 || cancel.pending}
              >
                {cancel.pending ? t`Cancelling…` : t`Confirm cancellation`}
              </AlertDialogAction>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </AdminPage>
  );
}
