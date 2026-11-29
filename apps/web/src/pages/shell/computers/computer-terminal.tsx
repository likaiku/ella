import { Button, Spinner } from "@ella/ui-web";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { lazyComponent } from "../../../lib/platform/preload-recovery";
import { useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";

// The terminal's renderer is a large library, so it loads only when someone opens the shell.
const TerminalView = lazyComponent(() =>
  import("./terminal-view").then((module) => module.TerminalView),
);

/**
 * The bot computer's shell, shown beside its screen. Only the user holding control can open one,
 * so the view reads its own capability when it opens and reads it again to reconnect.
 */
export function ComputerTerminal({ botId }: { botId: string }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const read = useQuery(queries.computer.terminalUrl.queryOptions({ input: { botId } }));

  if (read.isPending)
    return (
      <div className="grid h-full place-items-center">
        <Spinner aria-label={t`Opening the shell…`} />
      </div>
    );
  if (read.isError)
    return (
      <p
        role="alert"
        className="grid h-full place-items-center px-6 text-center text-body text-destructive"
      >
        {errorText(read.error, t`Could not open the shell.`)}
      </p>
    );
  if (!read.data.url)
    return (
      <div className="grid h-full place-items-center px-6 text-center">
        <p className="text-body text-muted-foreground">{t`This computer has no shell.`}</p>
        <Button variant="outline" size="sm" className="mt-3" onClick={() => void read.refetch()}>
          {t`Try again`}
        </Button>
      </div>
    );
  return (
    <TerminalView key={read.data.url} url={read.data.url} onReconnect={() => void read.refetch()} />
  );
}
