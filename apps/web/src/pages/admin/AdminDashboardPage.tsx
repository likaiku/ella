import { textDirectionForLocale } from "@ella/core";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  SectionHeading,
  Spinner,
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
import { Activity, ChevronRight, Package, RefreshCw } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { useAdminAccess } from "./admin-access";
import { AdminPage } from "./admin-page-parts";

export function AdminDashboardPage() {
  const { t } = useLingui();
  const { i18n } = useLinguiRuntime();
  const number = new Intl.NumberFormat(i18n.locale);
  const money = new Intl.NumberFormat(i18n.locale, { style: "currency", currency: "USD" });
  const outcomeLabels = { success: t`Success`, failure: t`Failure`, denied: t`Denied` };
  const dateTime = new Intl.DateTimeFormat(i18n.locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const { can } = useAdminAccess();
  const queries = useSpaceQueries();
  const range = useMemo(() => {
    const to = new Date();
    const from = new Date(to);
    from.setUTCDate(from.getUTCDate() - 30);
    return { from: from.toISOString(), to: to.toISOString() };
  }, []);
  const dashboard = useQuery(queries.admin.dashboard.queryOptions({ input: range }));

  if (dashboard.isPending) {
    return (
      <div className="grid min-h-96 place-items-center">
        <Spinner aria-label={t`Loading dashboard…`} />
      </div>
    );
  }
  if (dashboard.isError) {
    return (
      <div className="mx-auto max-w-xl py-16 text-center">
        <SectionHeading as="h2" variant="heading">
          {t`Dashboard unavailable`}
        </SectionHeading>
        <p className="mt-2 text-body text-muted-foreground" role="alert">
          {errorText(dashboard.error, t`Could not load the platform dashboard.`)}
        </p>
      </div>
    );
  }

  const data = dashboard.data;
  const metrics = [
    {
      label: t`Total users`,
      value: number.format(data.metrics.users),
      detail: t`${number.format(data.metrics.newUsers)} new in the last 30 days`,
    },
    {
      label: t`Online devices`,
      value: number.format(data.metrics.onlineDevices),
      detail: t`${number.format(data.metrics.totalDevices)} registered`,
    },
    {
      label: t`Active runs`,
      value: number.format(data.metrics.activeRuns),
      detail: t`${number.format(data.metrics.runsStarted)} started in this period`,
    },
    {
      label: t`Model cost`,
      value: data.metrics.costUsd === null ? "—" : money.format(data.metrics.costUsd),
      detail: "USD",
    },
  ];
  const successRate = data.metrics.runSuccessRate;
  const failedRunLink = can("admin.runs.read");
  const pluginLink = can("admin.plugins.manage");

  return (
    <AdminPage
      title={t`Platform overview`}
      description={t`Last 30 days ending ${dateTime.format(new Date(data.generatedAt))}`}
      action={
        <Button variant="outline" size="sm" onClick={() => void dashboard.refetch()}>
          <RefreshCw aria-hidden="true" />
          {t`Refresh`}
        </Button>
      }
    >
      <dl className="mt-6 grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border lg:grid-cols-4">
        {metrics.map((metric) => (
          <div key={metric.label} className="min-w-0 bg-card px-4 py-4 sm:px-5">
            <dt className="text-body-sm text-muted-foreground">{metric.label}</dt>
            <dd className="my-1 text-display font-semibold tabular-nums">{metric.value}</dd>
            <dd className="text-body-sm text-muted-foreground">{metric.detail}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1.9fr)_minmax(15rem,1fr)]">
        <Card className="gap-0 py-0">
          <CardHeader className="border-b py-3">
            <CardTitle>{t`New users`}</CardTitle>
          </CardHeader>
          <CardContent>
            <UserTrend values={data.newUserTrend} />
          </CardContent>
        </Card>

        <Card className="gap-0 py-0">
          <CardHeader className="border-b py-3">
            <CardTitle>{t`Needs attention`}</CardTitle>
          </CardHeader>
          <CardContent className="px-0">
            {failedRunLink ? (
              <AttentionLink
                to="/admin/runs?status=failed"
                count={number.format(data.attention.failedRuns)}
                destructive={data.attention.failedRuns > 0}
                label={t`Failed runs`}
                icon={Activity}
              />
            ) : null}
            {pluginLink ? (
              <AttentionLink
                to="/admin/plugins"
                count={number.format(data.attention.pendingSubmissions)}
                label={t`Plugin submissions`}
                icon={Package}
              />
            ) : null}
            <dl className="grid grid-cols-2 gap-3 px-4 py-4 text-body-sm">
              <div>
                <dt className="text-muted-foreground">{t`Organizations`}</dt>
                <dd className="text-heading2 font-medium tabular-nums">
                  {number.format(data.metrics.organizations)}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t`Run success rate`}</dt>
                <dd className="text-heading2 font-medium tabular-nums">
                  {successRate === null
                    ? "—"
                    : new Intl.NumberFormat(i18n.locale, {
                        style: "percent",
                        minimumFractionDigits: 1,
                        maximumFractionDigits: 1,
                      }).format(successRate)}
                </dd>
              </div>
            </dl>
          </CardContent>
        </Card>
      </div>

      <Card className="mt-4 gap-0 py-0">
        <CardHeader className="flex items-center justify-between gap-3 border-b py-3">
          <CardTitle>{t`Recent admin activity`}</CardTitle>
          {can("admin.audit.read") ? (
            <Button
              variant="text"
              size="sm"
              render={<Link to="/admin/audit" />}
            >{t`View audit log`}</Button>
          ) : null}
        </CardHeader>
        <CardContent className="px-0">
          {data.recentActivity.length === 0 ? (
            <p className="px-4 py-8 text-center text-body text-muted-foreground">
              {t`No audit events in this period.`}
            </p>
          ) : (
            <Table>
              <TableHeader className="bg-muted/40">
                <TableRow>
                  <TableHead>{t`Time`}</TableHead>
                  <TableHead>{t`Actor`}</TableHead>
                  <TableHead>{t`Action`}</TableHead>
                  <TableHead>{t`Outcome`}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.recentActivity.map((event) => (
                  <TableRow key={event.id}>
                    <TableCell className="text-muted-foreground">
                      {dateTime.format(new Date(event.createdAt))}
                    </TableCell>
                    <TableCell>{event.actorLabel ?? event.actorType}</TableCell>
                    <TableCell className="font-mono text-body-sm">{event.action}</TableCell>
                    <TableCell>
                      <Badge variant={event.outcome === "success" ? "secondary" : "destructive"}>
                        {outcomeLabels[event.outcome]}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </AdminPage>
  );
}

function AttentionLink({
  to,
  count,
  label,
  icon: Icon,
  destructive,
}: {
  to: string;
  count: string;
  label: string;
  icon: typeof Activity;
  destructive?: boolean;
}) {
  return (
    <Link
      to={to}
      className="flex items-center gap-2 border-b px-4 py-3 text-body hover:bg-muted/50"
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span className="flex-1">{label}</span>
      <strong className={destructive ? "tabular-nums text-destructive" : "tabular-nums"}>
        {count}
      </strong>
      <ChevronRight
        className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
        aria-hidden="true"
      />
    </Link>
  );
}

function UserTrend({ values }: { values: Array<{ at: string; count: number }> }) {
  const { t } = useLingui();
  const { i18n } = useLinguiRuntime();
  const rtl = textDirectionForLocale(i18n.locale) === "rtl";
  const dateTime = new Intl.DateTimeFormat(i18n.locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  if (values.length === 0) {
    return (
      <p className="py-10 text-center text-body text-muted-foreground">{t`No user activity`}</p>
    );
  }
  const width = 720;
  const height = 220;
  const padding = 24;
  const max = Math.max(1, ...values.map((value) => value.count));
  const points = values.map((value, index) => ({
    ...value,
    x:
      values.length === 1
        ? width / 2
        : padding + (index / (values.length - 1)) * (width - padding * 2),
    y: height - padding - (value.count / max) * (height - padding * 2),
  }));
  const path = points.map((point) => `${point.x},${point.y}`).join(" ");

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-44 w-full overflow-visible text-primary"
      role="img"
      aria-label={t`New users over time`}
    >
      <title>{t`New users over time`}</title>
      {[0, 0.5, 1].map((fraction) => (
        <line
          key={fraction}
          x1={padding}
          x2={width - padding}
          y1={height - padding - fraction * (height - padding * 2)}
          y2={height - padding - fraction * (height - padding * 2)}
          className="text-border"
          stroke="currentColor"
          strokeWidth="1"
        />
      ))}
      <polygon
        points={`${points[0]?.x},${height - padding} ${path} ${points.at(-1)?.x},${height - padding}`}
        className="fill-muted"
      />
      <polyline points={path} fill="none" stroke="currentColor" strokeWidth="2.5" />
      {points.map((point) => (
        <g key={point.at} data-point={point.count}>
          <circle cx={point.x} cy={point.y} r="4" fill="currentColor" />
          <title>{`${dateTime.format(new Date(point.at))}: ${point.count}`}</title>
        </g>
      ))}
      <text
        x={padding}
        y={height - 4}
        textAnchor={rtl ? "end" : "start"}
        className="fill-muted-foreground text-xs"
      >
        {dateTime.format(new Date(values[0]?.at ?? Date.now()))}
      </text>
      <text
        x={width - padding}
        y={height - 4}
        textAnchor={rtl ? "start" : "end"}
        className="fill-muted-foreground text-xs"
      >
        {dateTime.format(new Date(values.at(-1)?.at ?? Date.now()))}
      </text>
    </svg>
  );
}
