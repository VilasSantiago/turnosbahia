import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export type LabelProps = ComponentProps<"label">;

export function Label({ className, ...props }: LabelProps) {
  return (
    <label
      data-slot="label"
      className={cn(
        "block text-sm font-medium leading-snug text-foreground select-none",
        className,
      )}
      {...props}
    />
  );
}
