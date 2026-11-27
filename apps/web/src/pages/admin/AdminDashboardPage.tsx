import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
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
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Activity, ArrowUpRight, Bot, CircleDollarSign, Users } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

const number = new Intl.NumberFormat("en-US");
const compact = new Intl.NumberFormat("en-US", { notation: "compact" });
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

export function AdminDashboardPage() {
  const { t } = useLingui();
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
      icon: Users,
    },
    {
      label: t`Online devices`,
      value: number.format(data.metrics.onlineDevices),
      detail: t`${number.format(data.metrics.totalDevices)} registered`,
      icon: Activity,
    },
    {
      label: t`Active runs`,
      value: number.format(data.metrics.activeRuns),
      detail: t`${number.format(data.metrics.runsStarted)} started in this period`,
      icon: Bot,
    },
    {
      label: t`Model cost`,
      value: data.metrics.costUsd === null ? "—" : money.format(data.metrics.costUsd),
      detail:
        data.metrics.runSuccessRate === null
          ? t`No completed runs`
          : t`${(data.metrics.runSuccessRate * 100).toFixed(1)}% run success`,
      icon: CircleDollarSign,
    },
  ];

  return (
    <div className="mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <SectionHeading as="h2" variant="heading" className="text-2xl tracking-tight">
            {t`Platform overview`}
          </SectionHeading>
          <p className="mt-1 flex flex-wrap gap-2 text-body text-muted-foreground">
            <span>{t`Last 30 days`}</span>
            <span>{dateTime.format(new Date(data.generatedAt))}</span>
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void dashboard.refetch()}>
          <ArrowUpRight aria-hidden="true" />
          {t`Refresh`}
        </Button>
      </div>

      <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {metrics.map((metric) => (
          <Card key={metric.label}>
            <CardHeader>
              <CardDescription className="flex items-center gap-2">
                <metric.icon className="size-4" aria-hidden="true" />
                {metric.label}
              </CardDescription>
              <CardTitle className="pt-2 text-3xl tabular-nums tracking-tight">
                {metric.value}
              </CardTitle>
              <CardDescription>{metric.detail}</CardDescription>
            </CardHeader>
          </Card>
        ))}
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(20rem,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle>{t`New users`}</CardTitle>
          </CardHeader>
          <CardContent>
            <UserTrend values={data.newUserTrend} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t`Needs attention`}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <AttentionLink
              to="/admin/runs?status=failed"
              count={data.attention.failedRuns}
              label={t`failed runs`}
            />
            <AttentionLink
              to="/admin/plugins"
              count={data.attention.pendingSubmissions}
              label={t`plugin submissions`}
            />
            <div className="mt-2 grid grid-cols-2 gap-3 border-t pt-4 text-body-sm">
              <div>
                <div className="text-muted-foreground">{t`Organizations`}</div>
                <div className="mt-1 font-medium tabular-nums">
                  {number.format(data.metrics.organizations)}
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">{t`Successful runs`}</div>
                <div className="mt-1 font-medium tabular-nums">
                  {compact.format(data.metrics.runsSucceeded)}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader>
          <CardTitle>{t`Recent admin activity`}</CardTitle>
          <CardDescription>{t`Latest platform and organization audit events`}</CardDescription>
        </CardHeader>
        <CardContent className="px-0">
          {data.recentActivity.length === 0 ? (
            <p className="px-4 py-8 text-center text-body text-muted-foreground">
              {t`No audit events in this period.`}
            </p>
          ) : (
            <Table>
              <TableHeader>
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
                        {event.outcome}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function AttentionLink({ to, count, label }: { to: string; count: number; label: string }) {
  return (
    <Link
      to={to}
      className="flex items-center justify-between rounded-lg border px-3 py-2.5 text-body transition-colors hover:bg-muted/50"
    >
      <span>
        <strong className="tabular-nums">{number.format(count)}</strong> {label}
      </span>
      <ArrowUpRight className="size-4 text-muted-foreground" aria-hidden="true" />
    </Link>
  );
}

function UserTrend({ values }: { values: Array<{ at: string; count: number }> }) {
  const { t } = useLingui();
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
      className="h-56 w-full overflow-visible text-primary"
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
      <polyline points={path} fill="none" stroke="currentColor" strokeWidth="2.5" />
      {points.map((point) => (
        <g key={point.at} data-point={point.count}>
          <circle cx={point.x} cy={point.y} r="4" fill="currentColor" />
          <title>{`${dateTime.format(new Date(point.at))}: ${point.count}`}</title>
        </g>
      ))}
      <text x={padding} y={height - 4} className="fill-muted-foreground text-xs">
        {dateTime.format(new Date(values[0]?.at ?? Date.now()))}
      </text>
      <text
        x={width - padding}
        y={height - 4}
        textAnchor="end"
        className="fill-muted-foreground text-xs"
      >
        {dateTime.format(new Date(values.at(-1)?.at ?? Date.now()))}
      </text>
    </svg>
  );
}
