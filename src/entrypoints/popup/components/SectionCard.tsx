import type { ReactNode } from "react";
import { cn } from "@ci/shadcn";
import type { LucideIcon } from "@ci/shadcn/icons";
import { SectionTitle } from "./SectionRule";

/** Shared surface with an optional title and action. */
export function SectionCard({
  icon,
  kicker,
  kickerRight,
  children,
  className,
}: {
  icon?: LucideIcon;
  kicker?: string;
  kickerRight?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "rounded-lg border border-border bg-card p-ci-panel-padding text-card-foreground shadow-sm",
        className,
      )}
    >
      {kicker && (
        <header className="mb-2 flex items-center justify-between gap-2">
          <SectionTitle label={kicker} icon={icon} />
          {kickerRight}
        </header>
      )}
      {children}
    </section>
  );
}
