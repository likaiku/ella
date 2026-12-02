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
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  ListSearchInput,
  OptionSelect,
  SectionHeading,
  Spinner,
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
import { Monitor, Search } from "lucide-react";
import type { FormEvent } from "react";
import { useState } from "react";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { useAdminAccess } from "./admin-access";
import { AdminPagination, useAdminPagination } from "./admin-page-parts";

const PAGE_SIZE = 50;

export function AdminDevicesPage() {
  const { t } = useLingui();
  const { i18n } = useLinguiRuntime();
  const dateTime = new Intl.DateTimeFormat(i18n.locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const { can } = useAdminAccess();
  const canRevoke = can("admin.devices.revoke");
  const queries = useSpaceQueries();
  const { params, cursor, applyParams, nextPage, previousPage, canPrevious } = useAdminPagination();
  const statusParam = params.get("status");
  const status =
    statusParam === "online" || statusParam === "offline" || statusParam === "revoked"
      ? statusParam
      : "all";
  const [search, setSearch] = useState(params.get("query") ?? "");
  const devices = useQuery(
    queries.admin.devices.list.queryOptions({
      input: {
        query: params.get("query") || undefined,
        status: status === "all" ? undefined : status,
        cursor,
        limit: PAGE_SIZE,
      },
    }),
  );
  const revoke = useSave<{ id: string; reason: string }>({
    save: (input, rpc) => rpc.admin.devices.revoke(input),
    stale: [queries.admin.devices.list.key()],
    onSaved: () => {
      setSelected(null);
      setReason("");
    },
  });
  const [selected, setSelected] = useState<
    NonNullable<typeof devices.data>["items"][number] | null
  >(null);
  const [reason, setReason] = useState("");

  function applyFilters(event?: FormEvent) {
    event?.preventDefault();
    applyParams((next) => {
      if (search.trim()) next.set("query", search.trim());
      else next.delete("query");
    });
  }

  function chooseStatus(next: string) {
    applyParams((updated) => {
      if (next === "all") updated.delete("status");
      else updated.set("status", next);
    });
  }

  function confirmRevoke(event: FormEvent) {
    event.preventDefault();
    if (!canRevoke || !selected || reason.trim().length < 8 || revoke.pending) return;
    revoke.run({ id: selected.id, reason: reason.trim() });
  }

  function closeConfirmation(open: boolean) {
    if (!open && !revoke.pending) {
      setSelected(null);
      setReason("");
      revoke.reset();
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6 lg:px-8">
      <SectionHeading as="h2" variant="heading" className="text-display font-semibold">
        {t`Devices`}
      </SectionHeading>
      <p className="mt-1 text-body text-muted-foreground">
        {t`Registered devices and their current connection status.`}
      </p>

      <form className="mt-6 flex flex-wrap items-end gap-2" onSubmit={applyFilters}>
        <div className="min-w-64 flex-1">
          <ListSearchInput
            query={search}
            setQuery={setSearch}
            label={t`Search devices`}
            placeholder={t`Search by device, user, or email`}
          />
        </div>
        <OptionSelect
          value={status}
          options={[
            { value: "all", label: t`All devices` },
            { value: "online", label: t`Online` },
            { value: "offline", label: t`Offline` },
            { value: "revoked", label: t`Revoked` },
          ]}
          onValueChange={chooseStatus}
          aria-label={t`Device status`}
          className="w-40"
        />
        <Button type="submit" variant="outline">
          <Search aria-hidden="true" />
          {t`Search`}
        </Button>
      </form>

      <Card className="mt-4">
        <CardContent className="px-0">
          {devices.isPending ? (
            <div className="grid min-h-64 place-items-center">
              <Spinner aria-label={t`Loading devices…`} />
            </div>
          ) : devices.isError ? (
            <p className="p-6 text-center text-body text-destructive" role="alert">
              {errorText(devices.error, t`Could not load devices.`)}
            </p>
          ) : devices.data.items.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Monitor />
                </EmptyMedia>
                <EmptyTitle>{t`No devices found`}</EmptyTitle>
                <EmptyDescription>{t`Try a different search or status.`}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <Table>
              <TableHeader className="bg-muted/40">
                <TableRow>
                  <TableHead>{t`Device`}</TableHead>
                  <TableHead>{t`User`}</TableHead>
                  <TableHead>{t`Platform`}</TableHead>
                  <TableHead>{t`Last seen`}</TableHead>
                  <TableHead>{t`Status`}</TableHead>
                  <TableHead className="text-right">{t`Actions`}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {devices.data.items.map((device) => {
                  return (
                    <TableRow key={device.id}>
                      <TableCell className="font-medium">{device.name}</TableCell>
                      <TableCell>
                        <div>{device.userName ?? t`Unknown user`}</div>
                        <div className="text-body-sm text-muted-foreground">{device.userEmail}</div>
                      </TableCell>
                      <TableCell className="capitalize">{device.platform}</TableCell>
                      <TableCell className="text-muted-foreground">
                        {device.lastSeenAt
                          ? dateTime.format(new Date(device.lastSeenAt))
                          : t`Never`}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            device.revokedAt
                              ? "destructive"
                              : device.online
                                ? "secondary"
                                : "outline"
                          }
                        >
                          {device.revokedAt ? t`Revoked` : device.online ? t`Online` : t`Offline`}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        {device.revokedAt || !canRevoke ? null : (
                          <Button
                            variant="text"
                            size="sm"
                            onClick={() => {
                              setSelected(device);
                              setReason("");
                              revoke.reset();
                            }}
                          >
                            {t`Revoke`}
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <AdminPagination
        nextCursor={devices.data?.nextCursor ?? null}
        onNext={nextPage}
        onPrevious={previousPage}
        canPrevious={canPrevious}
      />

      <AlertDialog open={selected !== null} onOpenChange={closeConfirmation}>
        <AlertDialogContent>
          <form onSubmit={confirmRevoke}>
            <AlertDialogHeader>
              <AlertDialogTitle>{t`Revoke device`}</AlertDialogTitle>
              <AlertDialogDescription>
                {selected
                  ? t`${selected.name} will lose access immediately. This cannot be undone.`
                  : t`This device will lose access immediately.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <FieldGroup className="my-4">
              <Field>
                <FieldLabel htmlFor="device-revoke-reason">{t`Reason`}</FieldLabel>
                <Textarea
                  id="device-revoke-reason"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder={t`Why is this device being revoked?`}
                  required
                  minLength={8}
                  disabled={revoke.pending}
                />
                <FieldError
                  errors={
                    revoke.error
                      ? [{ message: errorText(revoke.error, t`Could not revoke this device.`) }]
                      : []
                  }
                />
              </Field>
            </FieldGroup>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={revoke.pending}>{t`Cancel`}</AlertDialogCancel>
              <AlertDialogAction
                type="submit"
                variant="destructive"
                disabled={reason.trim().length < 8 || revoke.pending}
              >
                {revoke.pending ? t`Revoking…` : t`Revoke device`}
              </AlertDialogAction>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
