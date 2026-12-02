import {
  Badge,
  Button,
  Card,
  CardContent,
  ListSearchInput,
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
import { useSpaceQueries } from "../../lib/query/query";
import {
  AdminEmpty,
  AdminPage,
  AdminPagination,
  AdminQueryState,
  useAdminPagination,
} from "./admin-page-parts";

export function AdminOrganizationsPage() {
  const { t } = useLingui();
  const { i18n } = useLinguiRuntime();
  const date = new Intl.DateTimeFormat(i18n.locale, { dateStyle: "medium" });
  const queries = useSpaceQueries();
  const { params, cursor, applyParams, nextPage, previousPage, canPrevious } = useAdminPagination();
  const [search, setSearch] = useState(params.get("query") ?? "");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const organizations = useQuery(
    queries.admin.organizations.list.queryOptions({
      input: { query: params.get("query") || undefined, cursor, limit: 50 },
    }),
  );
  const organization = useQuery({
    ...queries.admin.organizations.get.queryOptions({ input: { id: selectedId ?? "" } }),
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
    <AdminPage title={t`Organizations`}>
      <form className="mt-6 flex max-w-xl flex-wrap items-end gap-2" onSubmit={applyFilters}>
        <div className="min-w-0 flex-1 basis-64">
          <ListSearchInput
            query={search}
            setQuery={setSearch}
            label={t`Search organizations`}
            placeholder={t`Search by name or slug`}
          />
        </div>
        <Button type="submit" variant="outline">
          <Search aria-hidden="true" />
          {t`Search`}
        </Button>
      </form>

      <Card className="mt-4">
        <CardContent className="px-0">
          <AdminQueryState query={organizations}>
            {(data) =>
              data.items.length === 0 ? (
                <AdminEmpty
                  title={t`No organizations found`}
                  description={t`Try a different search.`}
                />
              ) : (
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow>
                      <TableHead>{t`Organization`}</TableHead>
                      <TableHead>{t`Members`}</TableHead>
                      <TableHead>{t`Spaces`}</TableHead>
                      <TableHead>{t`Billing`}</TableHead>
                      <TableHead>{t`Created`}</TableHead>
                      <TableHead className="text-right">{t`Details`}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.items.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell>
                          <div className="font-medium">{item.name}</div>
                          <div className="text-body-sm text-muted-foreground">{item.slug}</div>
                        </TableCell>
                        <TableCell>{item.memberCount}</TableCell>
                        <TableCell>{item.spaceCount}</TableCell>
                        <TableCell>
                          <Badge variant="outline">{item.billingStatus ?? t`Not configured`}</Badge>
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {date.format(new Date(item.createdAt))}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="text"
                            size="sm"
                            onClick={() => setSelectedId(item.id)}
                          >{t`View`}</Button>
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
        nextCursor={organizations.data?.nextCursor ?? null}
        onNext={nextPage}
        onPrevious={previousPage}
        canPrevious={canPrevious}
      />

      <Sheet open={selectedId !== null} onOpenChange={(open) => !open && setSelectedId(null)}>
        <SheetContent className="overflow-y-auto sm:max-w-2xl">
          <SheetHeader>
            <SheetTitle>{organization.data?.name ?? t`Organization details`}</SheetTitle>
            <SheetDescription>{organization.data?.slug}</SheetDescription>
          </SheetHeader>
          {organization.isPending ? null : organization.isError ? (
            <p
              role="alert"
              className="text-body text-destructive"
            >{t`Could not load organization details.`}</p>
          ) : (
            <>
              <SectionHeading
                as="h3"
                variant="heading"
                className="text-body-lg"
              >{t`Members`}</SectionHeading>
              <div className="divide-y rounded-lg border">
                {organization.data?.members.map((member) => (
                  <div key={member.id} className="flex items-center justify-between gap-3 p-3">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{member.name}</div>
                      <div className="truncate text-body-sm text-muted-foreground">
                        {member.email}
                      </div>
                    </div>
                    <span className="text-body-sm capitalize text-muted-foreground">
                      {member.role}
                    </span>
                  </div>
                ))}
              </div>
              <SectionHeading
                as="h3"
                variant="heading"
                className="mt-6 text-body-lg"
              >{t`Spaces`}</SectionHeading>
              <div className="divide-y rounded-lg border">
                {organization.data?.spaces.map((space) => (
                  <div key={space.id} className="flex items-center justify-between gap-3 p-3">
                    <span className="font-medium">{space.name}</span>
                    <span className="text-body-sm text-muted-foreground">
                      {date.format(new Date(space.createdAt))}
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
