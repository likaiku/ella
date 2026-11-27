import { useTimeout } from "@ella/chat-ui/hooks";
import { BeuiFadeUp, Spinner } from "@ella/ui-web";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

/** A whole-page wait. The spinner fades in late, so a quick load paints nothing in between. */
export function PageLoading(props: React.ComponentPropsWithoutRef<"div">) {
  const { t } = useLingui();
  const [shown, setShown] = useState(false);
  useTimeout(() => setShown(true), 500);
  return (
    <div className="grid h-full place-items-center bg-background" {...props}>
      {shown ? (
        <BeuiFadeUp>
          <Spinner className="size-5 text-muted-foreground" aria-label={t`Loading…`} />
        </BeuiFadeUp>
      ) : null}
    </div>
  );
}
