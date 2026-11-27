import { Button } from "@ella/ui-web";
import { useLingui } from "@lingui/react/macro";
import {
  DARWIN_WINDOW_CONTROLS_WIDTH_PX,
  desktopBridge,
  windowChromeKind,
} from "../lib/platform/desktop";

function chromeClass(base: string, className?: string) {
  return className ? `${base} ${className}` : base;
}

export function WindowChrome({ className }: { className?: string }) {
  const { t } = useLingui();
  const desktop = desktopBridge();
  const kind = windowChromeKind(desktop);
  if (kind === "spacer" || kind === "darwin") {
    return (
      <div
        className={chromeClass(
          kind === "darwin" ? "app-drag h-3 shrink-0" : "h-3 shrink-0",
          className,
        )}
        style={{ width: DARWIN_WINDOW_CONTROLS_WIDTH_PX }}
        aria-hidden="true"
      />
    );
  }
  return (
    <div className={chromeClass("app-drag flex shrink-0 gap-[7px]", className)}>
      <Button
        variant="ghost"
        size="icon-window"
        className="app-no-drag rounded-full bg-[#FF5F57] hover:bg-[#FF5F57]"
        aria-label={t`Close`}
        onClick={() => void desktop?.window.close()}
      />
      <Button
        variant="ghost"
        size="icon-window"
        className="app-no-drag rounded-full bg-[#FEBC2E] hover:bg-[#FEBC2E]"
        aria-label={t`Minimize`}
        onClick={() => void desktop?.window.minimize()}
      />
      <Button
        variant="ghost"
        size="icon-window"
        className="app-no-drag rounded-full bg-[#28C840] hover:bg-[#28C840]"
        aria-label={t`Fullscreen`}
        onClick={() => void desktop?.window.toggleMaximize()}
      />
    </div>
  );
}
