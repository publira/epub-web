import type { ReactNode } from "react";

import { Button } from "#components/ui/button";

interface ConversionControlsProps {
  actions: ReactNode;
  children: ReactNode;
  picker: ReactNode;
}

export const ConversionControls = ({
  actions,
  children,
  picker,
}: ConversionControlsProps) => (
  <div className="grid items-start gap-x-4 gap-y-3 md:grid-cols-[minmax(0,1fr)_18rem] md:grid-rows-[auto_1fr]">
    {picker}
    <div className="grid min-w-0 gap-3 border border-border bg-surface p-3 md:col-start-2 md:row-span-2 md:row-start-1">
      {actions}
    </div>
    <div className="grid min-w-0 gap-3 empty:hidden md:col-start-1 md:row-start-2">
      {children}
    </div>
  </div>
);

interface ConversionSubmitProps {
  children: ReactNode;
  disabled: boolean;
  pending: boolean;
}

export const ConversionSubmit = ({
  children,
  disabled,
  pending,
}: ConversionSubmitProps) => (
  <Button
    className="h-auto min-h-10 px-3 py-2 text-center whitespace-normal"
    size="lg"
    type="submit"
    disabled={disabled}
  >
    {pending && (
      <span
        aria-hidden="true"
        className="size-4 shrink-0 animate-spin rounded-full border-2 border-primary-foreground/35 border-t-primary-foreground"
      />
    )}
    <span>{children}</span>
  </Button>
);
