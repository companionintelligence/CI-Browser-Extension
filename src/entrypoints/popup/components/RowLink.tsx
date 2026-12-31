import type { ReactNode } from "react";
import { cn } from "@ci/shadcn";
import { ChevronDown, ChevronRight } from "@ci/shadcn/icons";
import type { LucideIcon } from "@ci/shadcn/icons";

/** Tappable list row: leading icon tile, two truncated lines, trailing slot. */
export function RowLink({
  icon: Icon,
  title,
  titleAttr,
  sub,
  trailing,
  expanded,
  onClick,
  className,
}: {
  icon: LucideIcon;
  title: string;
  titleAttr?: string;
  sub?: string;
  trailing?: ReactNode;
  expanded?: boolean;
  onClick: () => void;
  className?: string;
}) {
  const Chevron = expanded ? ChevronDown : ChevronRight;

  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={expanded}
      className={cn(
        "popup-hit flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-lg border border-border bg-card p-3 text-left text-card-foreground hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50",
        className,
      )}
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-md bg-primary/10">
        <Icon
          aria-hidden="true"
          className="size-ci-icon-size-lg text-primary"
          strokeWidth={1.75}
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium" title={titleAttr}>
          {title}
        </span>
        {sub && (
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
            {sub}
          </span>
        )}
      </span>
      {trailing}
      <Chevron
        aria-hidden="true"
        className="size-ci-icon-size shrink-0 text-muted-foreground"
        strokeWidth={1.75}
      />
    </button>
  );
}
