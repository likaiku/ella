import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { cn } from "@ella/ui-web/lib/utils";
import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import { createContext, useContext, useId } from "react";
import { BeuiTabPanel, BeuiTabSurface } from "../../beui/controls.js";

const TabsLayoutContext = createContext<string | null>(null);
const TabsVariantContext = createContext<"default" | "line">("default");

function Tabs({ className, orientation = "horizontal", ...props }: TabsPrimitive.Root.Props) {
  const layoutId = useId();
  return (
    <TabsLayoutContext.Provider value={layoutId}>
      <TabsPrimitive.Root
        data-slot="tabs"
        data-beui="tabs"
        orientation={orientation}
        data-orientation={orientation}
        className={cn("group/tabs flex gap-2 data-horizontal:flex-col", className)}
        {...props}
      />
    </TabsLayoutContext.Provider>
  );
}

const tabsListVariants = cva(
  "group/tabs-list inline-flex w-fit items-center justify-center rounded-lg p-[3px] text-muted-foreground group-data-horizontal/tabs:h-8 group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col data-[variant=line]:rounded-none",
  {
    variants: {
      variant: {
        default: "bg-muted",
        line: "gap-1 bg-transparent",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function TabsList({
  className,
  variant = "default",
  ...props
}: TabsPrimitive.List.Props & VariantProps<typeof tabsListVariants>) {
  const resolvedVariant = variant ?? "default";
  return (
    <TabsVariantContext.Provider value={resolvedVariant}>
      <TabsPrimitive.List
        data-slot="tabs-list"
        data-variant={resolvedVariant}
        className={cn(tabsListVariants({ variant: resolvedVariant }), className)}
        {...props}
      />
    </TabsVariantContext.Provider>
  );
}

function TabsTrigger({ className, render, ...props }: TabsPrimitive.Tab.Props) {
  const layoutId = useContext(TabsLayoutContext);
  const variant = useContext(TabsVariantContext);
  if (!layoutId) throw new Error("TabsTrigger must be used inside Tabs");
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      render={
        render ??
        ((renderProps, state) => (
          <BeuiTabSurface
            {...renderProps}
            active={state.active}
            layoutId={layoutId}
            variant={variant}
          />
        ))
      }
      className={cn(
        "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-body font-medium whitespace-nowrap text-foreground/60 group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 has-data-[icon=inline-end]:pr-1 has-data-[icon=inline-start]:pl-1 aria-disabled:pointer-events-none aria-disabled:opacity-50 dark:text-muted-foreground dark:hover:text-foreground group-data-[variant=default]/tabs-list:data-active:shadow-sm group-data-[variant=line]/tabs-list:data-active:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        "group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:data-active:bg-transparent dark:group-data-[variant=line]/tabs-list:data-active:border-transparent dark:group-data-[variant=line]/tabs-list:data-active:bg-transparent",
        "data-active:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

function TabsContent({ className, render, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn("flex-1 text-body outline-none", className)}
      render={
        render ?? ((renderProps, state) => <BeuiTabPanel {...renderProps} hidden={state.hidden} />)
      }
      {...props}
    />
  );
}

export { Tabs, TabsContent, TabsList, TabsTrigger, tabsListVariants };
