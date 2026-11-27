import { BeuiSurface, SidebarProvider } from "@ella/ui-web";
import { useLingui } from "@lingui/react/macro";
import type { ComponentProps, CSSProperties } from "react";
import { createContext, useContext } from "react";
import { BOTS_SIDEBAR_DEFAULT_WIDTH } from "../../../lib/preferences/bots-sidebar-pref";
import { useSidebarResize } from "./use-sidebar-resize";

const SidebarWidthContext = createContext(BOTS_SIDEBAR_DEFAULT_WIDTH);

export function useBotsSidebarWidth() {
  return useContext(SidebarWidthContext);
}

export function BotsSidebarLayout({
  userId,
  collapsed,
  onCollapsedChange,
  onPreviewCollapsedChange,
  computerOpen,
  children,
  ...props
}: ComponentProps<typeof SidebarProvider> & {
  userId: string | null | undefined;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  onPreviewCollapsedChange: (collapsed: boolean) => void;
  computerOpen: boolean;
}) {
  const { t } = useLingui();
  const { width, resizing, handleProps } = useSidebarResize({
    userId,
    collapsed,
    onCollapsedChange,
    onPreviewCollapsedChange,
  });
  return (
    <SidebarWidthContext value={width}>
      <SidebarProvider
        {...props}
        open={!collapsed}
        onOpenChange={(open) => onCollapsedChange(!open)}
        style={
          { "--sidebar-width": `${width}px`, "--sidebar-width-icon": `${width}px` } as CSSProperties
        }
        data-resizing-sidebar={resizing || undefined}
      >
        {children}
        {/* The full-screen computer covers the sidebar, so its edge must not catch clicks there. */}
        {computerOpen ? null : (
          <BeuiSurface
            style={{ insetInlineStart: width - 4 }}
            className="pointer-events-none absolute inset-y-0 z-50 hidden w-2 md:block"
          >
            <hr
              {...handleProps}
              data-testid="bots-sidebar-edge"
              aria-label={t`Resize bots sidebar`}
              className="pointer-events-auto m-0 h-full w-2 cursor-col-resize touch-none select-none border-0 hover:bg-sidebar-border focus-visible:bg-sidebar-border focus-visible:outline-none"
            />
          </BeuiSurface>
        )}
      </SidebarProvider>
    </SidebarWidthContext>
  );
}
