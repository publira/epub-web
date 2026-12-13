import { cn } from "cn";

export const Skeleton = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "rounded-control bg-muted motion-safe:animate-pulse",
      className
    )}
    {...props}
  />
);
