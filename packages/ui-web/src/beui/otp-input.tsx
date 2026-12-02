"use client";

import type { ComponentProps, KeyboardEvent, ReactNode } from "react";
import { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import { cn } from "../lib/utils.js";
import { BeuiOtpCaret } from "./controls.js";
import { EASE_OUT } from "./ease.js";
import { AnimatePresence, beuiAnimate, beuiMotion, useBeuiReducedMotion } from "./motion.js";

export type BeuiOtpStatus = "idle" | "error" | "success";

type OtpContextValue = {
  slots: string[];
  active: number;
  status: BeuiOtpStatus;
};

const OtpContext = createContext<OtpContextValue | null>(null);

function toSlots(raw: string, length: number) {
  const digits = raw.replace(/\D/g, "").slice(0, length);
  return Array.from({ length }, (_, index) => digits[index] ?? "");
}

/** BEUI otp-input.tsx's fixed-slot editing, roll, shake and success draw. */
export function BeuiOtpInput({
  maxLength = 6,
  value: controlledValue,
  defaultValue = "",
  onChange,
  onComplete,
  status = "idle",
  disabled = false,
  autoFocus = false,
  children,
  className,
  containerClassName,
  errorMessage,
  successMessage,
  hint,
  ...props
}: Omit<ComponentProps<"input">, "value" | "defaultValue" | "maxLength" | "onChange"> & {
  maxLength?: number;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  onComplete?: (value: string) => void;
  status?: BeuiOtpStatus;
  errorMessage?: ReactNode;
  successMessage?: ReactNode;
  hint?: ReactNode;
  containerClassName?: string;
}) {
  const uid = useId();
  const reduce = useBeuiReducedMotion();
  const inputRef = useRef<HTMLInputElement>(null);
  const slotsRef = useRef<HTMLDivElement>(null);
  const controlled = controlledValue !== undefined;
  const [slots, setSlots] = useState(() =>
    toSlots(controlled ? (controlledValue ?? "") : defaultValue, maxLength),
  );
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      toSlots(controlled ? (controlledValue ?? "") : defaultValue, maxLength).findIndex(
        (char) => !char,
      ),
    ),
  );
  const [announcement, setAnnouncement] = useState("");
  const joined = slots.join("");
  const joinedRef = useRef(joined);
  useEffect(() => {
    joinedRef.current = joined;
  }, [joined]);
  useEffect(() => {
    if (!controlled) return;
    const incoming = controlledValue ?? "";
    if (incoming.replace(/\D/g, "").slice(0, maxLength) !== joinedRef.current) {
      setSlots(toSlots(incoming, maxLength));
    }
  }, [controlled, controlledValue, maxLength]);

  const commit = (next: string[]) => {
    const complete = slots.every(Boolean);
    const changed = next.filter((char, index) => char !== slots[index]).length;
    const nextValue = next.join("");
    setAnnouncement(`${changed} of ${maxLength} digits entered.`);
    setSlots(next);
    onChange?.(nextValue);
    if (!complete && next.every(Boolean)) onComplete?.(nextValue);
  };
  const insert = (raw: string) => {
    const digits = raw.replace(/\D/g, "");
    if (!digits) return;
    const next = [...slots];
    let at = active;
    for (const digit of digits) {
      if (at >= maxLength) break;
      next[at] = digit;
      at += 1;
    }
    commit(next);
    setActive(Math.min(at, maxLength - 1));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    props.onKeyDown?.(event);
    if (event.defaultPrevented || disabled || event.metaKey || event.ctrlKey || event.altKey)
      return;
    if (/^[0-9]$/.test(event.key)) {
      event.preventDefault();
      insert(event.key);
    } else if (event.key === "Backspace") {
      event.preventDefault();
      const next = [...slots];
      if (next[active]) next[active] = "";
      else if (active > 0) {
        next[active - 1] = "";
        setActive(active - 1);
      }
      commit(next);
    } else if (event.key === "Delete") {
      event.preventDefault();
      const next = [...slots];
      next[active] = "";
      commit(next);
    } else if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      setActive(
        event.key === "ArrowLeft"
          ? Math.max(0, active - 1)
          : event.key === "ArrowRight"
            ? Math.min(maxLength - 1, active + 1)
            : event.key === "Home"
              ? 0
              : maxLength - 1,
      );
    }
  };
  useEffect(() => {
    if (status !== "error" || reduce || !slotsRef.current) return;
    const controls = beuiAnimate(
      slotsRef.current,
      { x: [0, -5, 5, -3, 3, -1, 0] },
      { duration: 0.45, ease: EASE_OUT },
    );
    return () => controls.stop();
  }, [status, reduce]);

  const focusSlot = (clientX: number) => {
    const elements = slotsRef.current?.querySelectorAll<HTMLElement>("[data-slot=input-otp-slot]");
    if (!elements?.length) return;
    let index = maxLength - 1;
    for (let at = 0; at < elements.length; at += 1) {
      const element = elements[at];
      if (element && clientX < element.getBoundingClientRect().right) {
        index = at;
        break;
      }
    }
    const firstEmpty = slots.indexOf("");
    setActive(Math.min(index, firstEmpty === -1 ? maxLength - 1 : firstEmpty));
    inputRef.current?.focus();
  };
  const success = status === "success";
  const message = success ? successMessage : status === "error" ? errorMessage : hint;
  return (
    <div className={cn("inline-flex flex-col gap-2", className)}>
      <OtpContext.Provider value={{ slots, active: focused ? active : -1, status }}>
        <fieldset
          className={cn(
            "relative m-0 inline-flex items-center border-0 p-0 has-disabled:opacity-50",
            containerClassName,
          )}
          onMouseDown={(event) => {
            if (disabled) return;
            event.preventDefault();
            focusSlot(event.clientX);
          }}
        >
          <input
            {...props}
            ref={inputRef}
            inputMode="numeric"
            autoComplete="one-time-code"
            // biome-ignore lint/a11y/noAutofocus: explicit opt-in for verification screens.
            autoFocus={autoFocus}
            disabled={disabled}
            aria-invalid={status === "error" || props["aria-invalid"]}
            value=""
            maxLength={maxLength}
            onKeyDown={onKeyDown}
            onChange={(event) => {
              const digits = event.target.value.replace(/\D/g, "").slice(0, maxLength);
              if (!digits) return;
              commit(toSlots(digits, maxLength));
              setActive(Math.min(digits.length, maxLength - 1));
            }}
            onPaste={(event) => {
              props.onPaste?.(event);
              if (event.defaultPrevented || disabled) return;
              event.preventDefault();
              insert(event.clipboardData.getData("text"));
            }}
            onFocus={(event) => {
              setFocused(true);
              props.onFocus?.(event);
            }}
            onBlur={(event) => {
              setFocused(false);
              props.onBlur?.(event);
            }}
            className="absolute inset-0 z-20 h-full w-full cursor-text bg-transparent text-transparent caret-transparent opacity-0 outline-none disabled:cursor-not-allowed"
          />
          <div ref={slotsRef} className="flex items-center gap-2 [&>*]:shrink-0">
            {children ??
              Array.from({ length: maxLength }, (_, index) => (
                <div
                  key={`${uid}-${index}`}
                  data-slot="input-otp-slot"
                  data-active={index === (focused ? active : -1)}
                  className="relative flex size-12 items-center justify-center overflow-hidden rounded-xl border border-input text-heading3 aria-invalid:border-destructive data-[active=true]:z-10 data-[active=true]:border-ring data-[active=true]:ring-3 data-[active=true]:ring-ring/50"
                >
                  <BeuiOtpDigit char={slots[index] ?? ""} />
                  {index === (focused ? active : -1) && !success ? (
                    <BeuiOtpCaret className="absolute" />
                  ) : null}
                </div>
              ))}
          </div>
          <AnimatePresence>{success ? <BeuiOtpSuccess /> : null}</AnimatePresence>
        </fieldset>
      </OtpContext.Provider>
      <span aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </span>
      {message ? (
        <p
          aria-live="polite"
          className={cn(
            "text-body-sm",
            success
              ? "text-success"
              : status === "error"
                ? "text-destructive"
                : "text-muted-foreground",
          )}
        >
          {message}
        </p>
      ) : null}
    </div>
  );
}

export function BeuiOtpDigit({ char, mask = false }: { char: string; mask?: boolean }) {
  const reduce = useBeuiReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {char ? (
        <beuiMotion.span
          key={char}
          data-beui-otp-digit=""
          aria-hidden="true"
          initial={reduce ? { opacity: 0 } : { y: 14, opacity: 0, filter: "blur(4px)" }}
          animate={reduce ? { opacity: 1 } : { y: 0, opacity: 1, filter: "blur(0px)" }}
          exit={reduce ? { opacity: 0 } : { y: -14, opacity: 0, filter: "blur(4px)" }}
          transition={reduce ? { duration: 0 } : { duration: 0.22, ease: EASE_OUT }}
          className="absolute inset-0 grid place-items-center leading-none"
        >
          {mask ? "•" : char}
        </beuiMotion.span>
      ) : null}
    </AnimatePresence>
  );
}

export function BeuiOtpSuccess() {
  const reduce = useBeuiReducedMotion();
  return (
    <beuiMotion.span
      data-beui-otp-success=""
      aria-hidden="true"
      initial={reduce ? { opacity: 0 } : { scale: 0.6, opacity: 0 }}
      animate={reduce ? { opacity: 1 } : { scale: 1, opacity: 1 }}
      exit={reduce ? { opacity: 0 } : { scale: 0.6, opacity: 0 }}
      transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 500, damping: 28 }}
      className="pointer-events-none absolute -right-7 top-1/2 -translate-y-1/2 text-success"
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <beuiMotion.path
          d="M5 13l4 4L19 7"
          initial={reduce ? { pathLength: 1, opacity: 1 } : { pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={reduce ? { duration: 0 } : { duration: 0.35, ease: EASE_OUT, delay: 0.1 }}
        />
      </svg>
    </beuiMotion.span>
  );
}

export function useBeuiOtpSlot(index: number) {
  const context = useContext(OtpContext);
  return {
    char: context?.slots[index] ?? "",
    isActive: context?.active === index,
    status: context?.status ?? "idle",
  };
}
