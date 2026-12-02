import { cn } from "@ella/ui-web/lib/utils";
import type * as React from "react";
import { BeuiOtpCaret } from "../../beui/controls.js";
import { BeuiOtpDigit, BeuiOtpInput, useBeuiOtpSlot } from "../../beui/otp-input.js";

function InputOTP({
  className,
  containerClassName,
  ...props
}: React.ComponentProps<typeof BeuiOtpInput>) {
  return <BeuiOtpInput containerClassName={containerClassName} className={className} {...props} />;
}

function InputOTPGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div data-slot="input-otp-group" className={cn("flex items-center", className)} {...props} />
  );
}

function InputOTPSlot({
  index,
  className,
  ...props
}: React.ComponentProps<"div"> & {
  index: number;
}) {
  const { char, isActive, status } = useBeuiOtpSlot(index);
  return (
    <div
      data-slot="input-otp-slot"
      data-active={isActive}
      aria-invalid={status === "error" || undefined}
      className={cn(
        "relative flex size-8 items-center justify-center overflow-hidden border-y border-r border-input text-body outline-none first:rounded-l-lg first:border-l last:rounded-r-lg aria-invalid:border-destructive data-[active=true]:z-10 data-[active=true]:border-ring data-[active=true]:ring-3 data-[active=true]:ring-ring/50 data-[active=true]:aria-invalid:border-destructive dark:bg-input/30",
        className,
      )}
      {...props}
    >
      <BeuiOtpDigit char={char} />
      {isActive && status !== "success" ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <BeuiOtpCaret />
        </div>
      ) : null}
    </div>
  );
}

function InputOTPSeparator({ ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="input-otp-separator"
      className="flex items-center [&_svg:not([class*='size-'])]:size-4"
      role="separator"
      {...props}
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <path d="M5 12h14" />
      </svg>
    </div>
  );
}

export { InputOTP, InputOTPGroup, InputOTPSeparator, InputOTPSlot };
