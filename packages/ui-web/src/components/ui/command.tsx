"use client";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@ella/ui-web/components/ui/dialog";

import { cn } from "@ella/ui-web/lib/utils";
import type * as React from "react";
import {
  BeuiCommand,
  BeuiCommandEmpty,
  BeuiCommandGroup,
  BeuiCommandInput,
  BeuiCommandItem,
  BeuiCommandList,
  BeuiCommandSeparator,
} from "../../beui/command-combobox.js";

function Command({ className, ...props }: React.ComponentProps<typeof BeuiCommand>) {
  return <BeuiCommand className={cn("rounded-xl! p-1", className)} {...props} />;
}

function CommandDialog({
  title = "Command Palette",
  description = "Search for a command to run...",
  children,
  className,
  showCloseButton = false,
  initialFocus,
  ...props
}: Omit<React.ComponentProps<typeof Dialog>, "children"> & {
  title?: string;
  description?: string;
  className?: string;
  showCloseButton?: boolean;
  children: React.ReactNode;
  initialFocus?: React.ComponentProps<typeof DialogContent>["initialFocus"];
}) {
  return (
    <Dialog {...props}>
      <DialogContent
        className={cn("top-1/3 translate-y-0 gap-0 overflow-hidden rounded-xl! p-0", className)}
        showCloseButton={showCloseButton}
        initialFocus={initialFocus}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

function CommandInput({ className, ...props }: React.ComponentProps<typeof BeuiCommandInput>) {
  return (
    <BeuiCommandInput
      className={cn(
        "w-full text-body outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

function CommandList({ className, ...props }: React.ComponentProps<typeof BeuiCommandList>) {
  return <BeuiCommandList className={cn("no-scrollbar", className)} {...props} />;
}

function CommandEmpty({ className, ...props }: React.ComponentProps<typeof BeuiCommandEmpty>) {
  return <BeuiCommandEmpty className={className} {...props} />;
}

function CommandGroup({ className, ...props }: React.ComponentProps<typeof BeuiCommandGroup>) {
  return <BeuiCommandGroup className={className} {...props} />;
}

function CommandSeparator({
  className,
  ...props
}: React.ComponentProps<typeof BeuiCommandSeparator>) {
  return <BeuiCommandSeparator className={className} {...props} />;
}

function CommandItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof BeuiCommandItem>) {
  return (
    <BeuiCommandItem
      className={cn("in-data-[slot=dialog-content]:rounded-xl!", className)}
      {...props}
    >
      {children}
    </BeuiCommandItem>
  );
}

function CommandShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="command-shortcut"
      className={cn("ml-auto text-label tracking-widest text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
};
