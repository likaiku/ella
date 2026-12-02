/** biome-ignore-all lint/a11y/useSemanticElements: the command root retains its div ref API while the combobox input owns listbox semantics. */
"use client";

import { Check, Search } from "lucide-react";
import type { ComponentProps, KeyboardEvent, ReactNode, Ref } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "../lib/utils.js";
import { beuiMotion, useBeuiReducedMotion } from "./motion.js";

export type BeuiCommandFilter = (value: string, query: string, keywords: string[]) => boolean;

/** BEUI's fuzzy subsequence match, shared by inline pickers and the palette. */
export const beuiCommandFilter: BeuiCommandFilter = (value, query, keywords) => {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  const haystack = [value, ...keywords].join(" ").toLocaleLowerCase();
  let at = 0;
  for (const character of haystack) {
    if (character === needle[at]) at += 1;
    if (at === needle.length) return true;
  }
  return false;
};

type RegisteredItem = {
  value: string;
  keywords: string[];
  disabled: boolean;
  group: string | null;
  id: string;
  onSelectRef: { current: ((value: string) => void) | undefined };
  ref: Ref<HTMLDivElement>;
};

type CommandContextValue = {
  query: string;
  setQuery: (query: string) => void;
  value: string | undefined;
  select: (value: string) => void;
  active: string | null;
  setActive: (value: string) => void;
  move: (direction: 1 | -1) => void;
  selectActive: () => void;
  register: (item: RegisteredItem) => void;
  unregister: (value: string) => void;
  visible: (value: string) => boolean;
  groupVisible: (group: string | null) => boolean;
  count: number;
  inputId: string;
  listId: string;
  activeId: string | undefined;
  activeLayoutId: string;
  disabled: boolean;
};

const CommandContext = createContext<CommandContextValue | null>(null);
const GroupContext = createContext<string | null>(null);

function useCommand() {
  const context = useContext(CommandContext);
  if (!context) throw new Error("Command components must be used within <Command>");
  return context;
}

function mergeRefs<T>(...refs: Array<Ref<T> | undefined>) {
  return (node: T | null) => {
    for (const ref of refs) {
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    }
  };
}

export type BeuiCommandProps = ComponentProps<"div"> & {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  query?: string;
  defaultQuery?: string;
  onQueryChange?: (query: string) => void;
  shouldFilter?: boolean;
  filter?: BeuiCommandFilter;
  disabled?: boolean;
  label?: string;
  loop?: boolean;
};

/** BEUI combobox behavior without a trigger: callers compose it in their own Popover/Dialog. */
export function BeuiCommand({
  value: controlledValue,
  defaultValue,
  onValueChange,
  query: controlledQuery,
  defaultQuery = "",
  onQueryChange,
  shouldFilter = true,
  filter = beuiCommandFilter,
  disabled = false,
  label,
  loop: _loop,
  className,
  children,
  tabIndex,
  ...props
}: BeuiCommandProps) {
  const uid = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<Map<string, RegisteredItem>>(new Map());
  const [internalValue, setInternalValue] = useState(defaultValue);
  const [internalQuery, setInternalQuery] = useState(defaultQuery);
  const [cursor, setCursor] = useState<{ value: string; query: string } | null>(null);
  const value = controlledValue ?? internalValue;
  const query = controlledQuery ?? internalQuery;
  const valueControlled = controlledValue !== undefined;
  const queryControlled = controlledQuery !== undefined;

  const setQuery = useCallback(
    (next: string) => {
      if (!queryControlled) setInternalQuery(next);
      onQueryChange?.(next);
    },
    [onQueryChange, queryControlled],
  );

  const visibleItems = useMemo(() => {
    if (!shouldFilter) return [...items.values()];
    return [...items.values()].filter((item) =>
      filter(item.value, query, [item.value, ...item.keywords]),
    );
  }, [filter, items, query, shouldFilter]);
  const enabled = useMemo(() => visibleItems.filter((item) => !item.disabled), [visibleItems]);
  const live =
    cursor?.query === query && enabled.some((item) => item.value === cursor.value)
      ? cursor.value
      : null;
  if (cursor && !live) setCursor(null);
  const active =
    live ?? (enabled.some((item) => item.value === value) ? value : enabled[0]?.value) ?? null;

  const register = useCallback((item: RegisteredItem) => {
    setItems((current) => {
      const old = current.get(item.value);
      if (
        old &&
        old.id === item.id &&
        old.disabled === item.disabled &&
        old.group === item.group &&
        old.keywords.join("\0") === item.keywords.join("\0")
      )
        return current;
      const next = new Map(current);
      next.set(item.value, item);
      return next;
    });
  }, []);
  const unregister = useCallback((itemValue: string) => {
    setItems((current) => {
      if (!current.has(itemValue)) return current;
      const next = new Map(current);
      next.delete(itemValue);
      return next;
    });
  }, []);
  const select = useCallback(
    (next: string) => {
      const item = items.get(next);
      if (item?.disabled) return;
      item?.onSelectRef.current?.(next);
      if (!valueControlled) setInternalValue(next);
      onValueChange?.(next);
    },
    [items, onValueChange, valueControlled],
  );
  const setActive = useCallback((next: string) => setCursor({ value: next, query }), [query]);
  const move = useCallback(
    (direction: 1 | -1) => {
      if (!enabled.length) return;
      const at = enabled.findIndex((item) => item.value === active);
      const next = enabled[(at + direction + enabled.length) % enabled.length];
      if (next) setCursor({ value: next.value, query });
    },
    [active, enabled, query],
  );
  const selectActive = useCallback(() => {
    if (active) select(active);
  }, [active, select]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const item = active ? items.get(active)?.ref : null;
    const element = typeof item === "function" || !item ? null : item.current;
    const list = element?.closest("[role=listbox]");
    if (!element || !list) return;
    const row = element.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    if (row.top < viewport.top) list.scrollTop -= viewport.top - row.top;
    else if (row.bottom > viewport.bottom) list.scrollTop += row.bottom - viewport.bottom;
  }, [active, items]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (disabled) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter") {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      selectActive();
    }
  };
  const activeItem = active ? items.get(active) : undefined;
  const context = useMemo<CommandContextValue>(
    () => ({
      query,
      setQuery,
      value,
      select,
      active,
      setActive,
      move,
      selectActive,
      register,
      unregister,
      visible: (next) =>
        !shouldFilter || !query.trim() || visibleItems.some((item) => item.value === next),
      groupVisible: (group) => visibleItems.some((item) => item.group === group),
      count: visibleItems.length,
      inputId: `${uid}-input`,
      listId: `${uid}-list`,
      activeId: activeItem?.id,
      activeLayoutId: `${uid}-active`,
      disabled,
    }),
    [
      active,
      activeItem?.id,
      disabled,
      items,
      query,
      register,
      select,
      selectActive,
      setActive,
      setQuery,
      shouldFilter,
      unregister,
      value,
      visibleItems,
      move,
      uid,
    ],
  );

  return (
    <CommandContext.Provider value={context}>
      <div
        {...props}
        ref={rootRef}
        role="group"
        data-slot="command"
        aria-label={label}
        data-disabled={disabled || undefined}
        tabIndex={tabIndex}
        onKeyDown={(event) => {
          props.onKeyDown?.(event);
          if (!event.defaultPrevented) onKeyDown(event);
        }}
        className={cn(
          "flex size-full flex-col overflow-hidden bg-popover text-popover-foreground",
          className,
        )}
      >
        {children}
      </div>
    </CommandContext.Provider>
  );
}

export type BeuiCommandInputProps = Omit<ComponentProps<"input">, "value" | "defaultValue"> & {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  wrapperClassName?: string;
};

export function BeuiCommandInput({
  className,
  wrapperClassName,
  onValueChange,
  onChange,
  onKeyDown,
  ...props
}: BeuiCommandInputProps) {
  const context = useCommand();
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div data-slot="command-input-wrapper" className={cn("p-1 pb-0", wrapperClassName)}>
      <div className="flex items-center rounded-lg border border-input/30 bg-input/30 shadow-none ring-0">
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          onClick={() => ref.current?.focus()}
          className="grid size-8 shrink-0 cursor-text place-items-center text-muted-foreground"
        >
          <Search aria-hidden className="size-4" />
        </button>
        <input
          {...props}
          ref={mergeRefs(props.ref, ref)}
          data-slot="input-group-control"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={context.listId}
          aria-activedescendant={context.activeId}
          autoComplete="off"
          disabled={context.disabled}
          value={context.query}
          onChange={(event) => {
            context.setQuery(event.target.value);
            onValueChange?.(event.target.value);
            onChange?.(event);
          }}
          onKeyDown={(event) => {
            onKeyDown?.(event);
            if (event.defaultPrevented || context.disabled) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              context.move(event.key === "ArrowDown" ? 1 : -1);
            } else if (event.key === "Enter") {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              event.preventDefault();
              context.selectActive();
            }
          }}
          className={cn(
            "h-9 min-w-0 flex-1 bg-transparent pr-3 text-body outline-none disabled:opacity-50",
            className,
          )}
        />
      </div>
    </div>
  );
}

export function BeuiCommandList({
  className,
  children,
  label,
  ...props
}: ComponentProps<"div"> & { label?: string }) {
  const context = useCommand();
  return (
    <div
      {...props}
      id={context.listId}
      role="listbox"
      aria-label={label}
      data-slot="command-list"
      className={cn("max-h-72 overflow-y-auto scroll-py-1 outline-none", className)}
    >
      {children}
    </div>
  );
}

export function BeuiCommandGroup({
  className,
  children,
  heading,
  ...props
}: ComponentProps<"div"> & { heading?: ReactNode }) {
  const context = useCommand();
  const group = useId();
  if (!context.groupVisible(group) && context.count > 0) return null;
  return (
    <GroupContext.Provider value={group}>
      <div {...props} data-slot="command-group" className={cn("overflow-hidden p-1", className)}>
        {heading ? (
          <div
            data-slot="command-group-heading"
            cmdk-group-heading=""
            className="px-2 py-1.5 text-label font-medium text-muted-foreground"
          >
            {heading}
          </div>
        ) : null}
        {children}
      </div>
    </GroupContext.Provider>
  );
}

export function BeuiCommandItem({
  value,
  className,
  children,
  disabled = false,
  onSelect,
  textValue,
  keywords = [],
  "aria-checked": ariaChecked,
  "data-checked": dataChecked,
  ...props
}: Omit<ComponentProps<"div">, "onSelect"> & {
  value: string;
  textValue?: string;
  keywords?: string[];
  disabled?: boolean;
  "data-checked"?: boolean | "true" | "false";
  onSelect?: (value: string) => void;
}) {
  const context = useCommand();
  const group = useContext(GroupContext);
  const reduce = useBeuiReducedMotion();
  const id = useId();
  const itemRef = useRef<HTMLDivElement>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const keywordKey = keywords.join("\0");
  const normalized = useMemo(() => (keywordKey ? keywordKey.split("\0") : []), [keywordKey]);
  useLayoutEffect(() => {
    context.register({
      value,
      keywords: normalized,
      disabled,
      group,
      id,
      onSelectRef,
      ref: itemRef,
    });
    return () => context.unregister(value);
  }, [context.register, context.unregister, disabled, group, id, normalized, value]);
  if (!context.visible(value)) return null;
  const active = context.active === value;
  const selected = context.value === value;
  const checked = ariaChecked ?? selected;
  return (
    <div
      {...props}
      ref={itemRef}
      id={id}
      role="option"
      aria-selected={selected}
      aria-checked={ariaChecked}
      aria-disabled={disabled || undefined}
      data-slot="command-item"
      data-value={value}
      data-active={active || undefined}
      data-selected={selected || undefined}
      data-checked={checked || undefined}
      data-disabled={disabled || undefined}
      tabIndex={-1}
      onPointerMove={() => {
        if (!disabled) context.setActive(value);
      }}
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => {
        if (!disabled) context.select(value);
      }}
      onKeyDown={(event) => {
        props.onKeyDown?.(event);
        if (!event.defaultPrevented && !disabled && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          context.select(value);
        }
      }}
      className={cn(
        "group/command-item relative flex w-full cursor-default items-center gap-2 rounded-lg px-2 py-2 text-left text-body outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
        className,
      )}
    >
      {active ? (
        <beuiMotion.span
          aria-hidden
          data-beui-command-active=""
          layoutId={context.activeLayoutId}
          transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 480, damping: 38 }}
          className="pointer-events-none absolute inset-0 -z-10 rounded-lg bg-accent"
        />
      ) : null}
      {children}
      <beuiMotion.span
        aria-hidden
        initial={false}
        animate={{ opacity: checked ? 1 : 0 }}
        className={cn(
          "ml-auto grid size-4 shrink-0 place-items-center",
          !checked && "pointer-events-none",
        )}
      >
        <Check className="size-4" />
      </beuiMotion.span>
    </div>
  );
}

export function BeuiCommandEmpty({ children, ...props }: ComponentProps<"div">) {
  const context = useCommand();
  if (context.count > 0) return null;
  return (
    <div {...props} role="status" data-slot="command-empty" className="py-6 text-center text-body">
      {children}
    </div>
  );
}

export function BeuiCommandSeparator({ className, ...props }: ComponentProps<"hr">) {
  return (
    <hr
      {...props}
      data-slot="command-separator"
      className={cn("-mx-1 h-px bg-border", className)}
    />
  );
}
