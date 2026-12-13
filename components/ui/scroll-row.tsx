import { cn } from "#lib/cn";

export const ScrollRow = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex min-w-0 touch-pan-x snap-x snap-mandatory gap-3 overflow-x-auto pb-2",
      className
    )}
    {...props}
  />
);
