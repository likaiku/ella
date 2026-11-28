import {
  Badge,
  Card,
  CardContent,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@ella/ui-web";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useSpaceQueries } from "../../lib/query/query";
import { AdminEmpty, AdminPage, AdminQueryState } from "./admin-page-parts";

const number = new Intl.NumberFormat("en-US");
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

export function AdminModelsPage() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const models = useQuery(queries.admin.models.list.queryOptions());

  return (
    <AdminPage
      title={t`Models & AI`}
      description={t`Aggregate model-provider usage across the deployment.`}
    >
      <Card className="mt-6">
        <CardContent className="px-0">
          <AdminQueryState query={models}>
            {(data) =>
              data.items.length === 0 ? (
                <AdminEmpty
                  title={t`No model usage`}
                  description={t`Provider usage appears after runs complete.`}
                />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t`Provider`}</TableHead>
                      <TableHead>{t`Connections`}</TableHead>
                      <TableHead>{t`Users`}</TableHead>
                      <TableHead>{t`Runs`}</TableHead>
                      <TableHead>{t`Cost`}</TableHead>
                      <TableHead>{t`Last used`}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.items.map((item) => (
                      <TableRow key={item.provider}>
                        <TableCell className="font-medium">
                          <div className="flex items-center gap-2">
                            {item.provider}
                            {item.lastUsedAt ? <Badge variant="outline">{t`Used`}</Badge> : null}
                          </div>
                        </TableCell>
                        <TableCell>{number.format(item.connections)}</TableCell>
                        <TableCell>{number.format(item.users)}</TableCell>
                        <TableCell>{number.format(item.runs)}</TableCell>
                        <TableCell>
                          {item.costUsd === null ? "—" : money.format(item.costUsd)}
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {item.lastUsedAt ? dateTime.format(new Date(item.lastUsedAt)) : t`Never`}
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
    </AdminPage>
  );
}
