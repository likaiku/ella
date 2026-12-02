import {
  Badge,
  Button,
  Card,
  CardContent,
  ListSearchInput,
  OptionSelect,
  SectionHeading,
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
} from "@ella/ui-web";
import { useLingui as useLinguiRuntime } from "@lingui/react";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import type { FormEvent } from "react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useSpaceQueries } from "../../lib/query/query";
import { useAdminAccess } from "./admin-access";
import {
  AdminEmpty,
  AdminPage,
  AdminPagination,
  AdminQueryState,
  useAdminPagination,
} from "./admin-page-parts";

export function AdminUsersPage() {
  const { t } = useLingui();
  const { i18n } = useLinguiRuntime();
  const date = new Intl.DateTimeFormat(i18n.locale, { dateStyle: "medium" });
  const { can } = useAdminAccess();
  const queries = useSpaceQueries();
  const { params, cursor, applyParams, nextPage, previousPage, canPrevious } = useAdminPagination();
  const statusParam = params.get("status");
  const status = statusParam === "active" || statusParam === "deactivated" ? statusParam : "all";
  const [search, setSearch] = useState(params.get("query") ?? "");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const users = useQuery(
    queries.admin.users.list.queryOptions({
      input: {
        query: params.get("query") || undefined,
        status: status === "all" ? undefined : status,
        cursor,
        limit: 50,
      },
    }),
  );
  const user = useQuery({
    ...queries.admin.users.get.queryOptions({ input: { id: selectedId ?? "" } }),
    enabled: selectedId !== null,
  });

  function applyFilters(event?: FormEvent) {
    event?.preventDefault();
    applyParams((next) => {
      if (search.trim()) next.set("query", search.trim());
      else next.delete("query");
    });
  }

  return (
    <AdminPage
      title={t`Users`}
      action={
        can("admin.organizations.read") ? (
          <Link
            to="/admin/organizations"
            className="text-body-sm font-medium underline-offset-4 hover:underline"
          >
            {t`Organizations`}
          </Link>
        ) : null
      }
    >
      <form className="mt-6 flex flex-wrap items-end gap-2" onSubmit={applyFilters}>
        <div className="min-w-64 flex-1">
          <ListSearchInput
            query={search}
            setQuery={setSearch}
            label={t`Search users`}
            placeholder={t`Search by name or email`}
          />
        </div>
        <OptionSelect
          value={status}
          aria-label={t`User status`}
          options={[
            { value: "all", label: t`All users` },
            { value: "active", label: t`Active` },
            { value: "deactivated", label: t`Deactivated` },
          ]}
          onValueChange={(next) => {
            applyParams((updated) => {
              if (next === "all") updated.delete("status");
              else updated.set("status", next);
            });
          }}
          className="w-40"
        />
        <Button type="submit" variant="outline">
          <Search aria-hidden="true" />
          {t`Search`}
        </Button>
      </form>

      <Card className="mt-4">
        <CardContent className="px-0">
          <AdminQueryState query={users}>
            {(data) =>
              data.items.length === 0 ? (
                <AdminEmpty
                  title={t`No users found`}
                  description={t`Try a different search or status.`}
                />
              ) : (
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow>
                      <TableHead>{t`User`}</TableHead>
                      <TableHead>{t`Status`}</TableHead>
                      <TableHead>{t`Organizations`}</TableHead>
                      <TableHead>{t`Active sessions`}</TableHead>
                      <TableHead>{t`Joined`}</TableHead>
                      <TableHead className="text-right">{t`Details`}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.items.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell>
                          <div className="font-medium">{item.name}</div>
                          <div className="text-body-sm text-muted-foreground">{item.email}</div>
                        </TableCell>
                        <TableCell>
                          <Badge variant={item.deactivatedAt ? "outline" : "secondary"}>
                            {item.deactivatedAt ? t`Deactivated` : t`Active`}
                          </Badge>
                        </TableCell>
                        <TableCell>{item.organizationCount}</TableCell>
                        <TableCell>{item.activeSessionCount}</TableCell>
                        <TableCell className="text-muted-foreground">
                          {date.format(new Date(item.createdAt))}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button variant="text" size="sm" onClick={() => setSelectedId(item.id)}>
                            {t`View`}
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
        nextCursor={users.data?.nextCursor ?? null}
        onNext={nextPage}
        onPrevious={previousPage}
        canPrevious={canPrevious}
      />

      <Sheet open={selectedId !== null} onOpenChange={(open) => !open && setSelectedId(null)}>
        <SheetContent className="overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>{user.data?.name ?? t`User details`}</SheetTitle>
            <SheetDescription>{user.data?.email}</SheetDescription>
          </SheetHeader>
          {user.isPending ? null : user.isError ? (
            <p role="alert" className="text-body text-destructive">
              {t`Could not load user details.`}
            </p>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-4 text-body-sm">
                <div>
                  <dt className="text-muted-foreground">{t`Email verified`}</dt>
                  <dd>{user.data?.emailVerified ? t`Yes` : t`No`}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t`Last seen`}</dt>
                  <dd>
                    {user.data?.lastSeenAt ? date.format(new Date(user.data.lastSeenAt)) : t`Never`}
                  </dd>
                </div>
              </dl>
              <SectionHeading as="h3" variant="heading" className="mt-6 text-body-lg">
                {t`Organizations`}
              </SectionHeading>
              <div className="mt-2 divide-y rounded-lg border">
                {user.data?.organizations.map((organization) => (
                  <div
                    key={organization.id}
                    className="flex items-center justify-between gap-3 p-3"
                  >
                    <span className="font-medium">{organization.name}</span>
                    <span className="text-body-sm capitalize text-muted-foreground">
                      {organization.role}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </AdminPage>
  );
}
