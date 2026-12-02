import {
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  SectionHeading,
  Spinner,
} from "@ella/ui-web";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { errorText } from "../../lib/query/user-error";

export function AdminPage({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto w-full max-w-[1510px] px-4 py-7 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <SectionHeading as="h2" variant="heading" className="text-display font-semibold">
            {title}
          </SectionHeading>
          {description ? (
            <p className="mt-1 text-body text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

export function AdminQueryState<T>({
  query,
  children,
}: {
  query: {
    isPending: boolean;
    isError: boolean;
    error: Error | null;
    data: T | undefined;
  };
  children: (data: T) => ReactNode;
}) {
  const { t } = useLingui();
  if (query.isPending) {
    return (
      <div className="grid min-h-64 place-items-center">
        <Spinner aria-label={t`Loading…`} />
      </div>
    );
  }
  if (query.isError || !query.data) {
    return (
      <p className="py-16 text-center text-body text-destructive" role="alert">
        {errorText(query.error, t`Could not load this page.`)}
      </p>
    );
  }
  return children(query.data);
}

export function AdminEmpty({ title, description }: { title: string; description: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

export function useAdminPagination() {
  const [params, setParams] = useSearchParams();
  const cursor = params.get("cursor") ?? undefined;
  const previousCursors = params.getAll("previous");

  function applyParams(update: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(params);
    next.delete("cursor");
    next.delete("previous");
    update(next);
    setParams(next, { replace: true });
  }

  function nextPage(nextCursor: string) {
    const next = new URLSearchParams(params);
    next.append("previous", cursor ?? "");
    next.set("cursor", nextCursor);
    setParams(next);
  }

  function previousPage() {
    const next = new URLSearchParams(params);
    next.delete("cursor");
    next.delete("previous");
    for (const previous of previousCursors.slice(0, -1)) next.append("previous", previous);
    const previous = previousCursors.at(-1);
    if (previous) next.set("cursor", previous);
    setParams(next);
  }

  return {
    params,
    cursor,
    canPrevious: previousCursors.length > 0,
    applyParams,
    nextPage,
    previousPage,
  };
}

export function AdminPagination({
  nextCursor,
  onNext,
  onPrevious,
  canPrevious,
}: {
  nextCursor: string | null;
  onNext: (cursor: string) => void;
  onPrevious: () => void;
  canPrevious: boolean;
}) {
  const { t } = useLingui();
  if (!nextCursor && !canPrevious) return null;
  return (
    <div className="mt-4 flex justify-between gap-2">
      {canPrevious ? (
        <Button variant="outline" onClick={onPrevious}>
          {t`Previous page`}
        </Button>
      ) : null}
      {nextCursor ? (
        <Button variant="outline" onClick={() => onNext(nextCursor)}>
          {t`Next page`}
        </Button>
      ) : null}
    </div>
  );
}
