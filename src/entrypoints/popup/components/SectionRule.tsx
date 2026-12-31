import type { LucideIcon } from "@ci/shadcn/icons";

type SectionTitleProps = {
  label: string;
  icon?: LucideIcon;
};

export function SectionTitle({ label, icon: Icon }: SectionTitleProps) {
  return (
    <h2 className="flex items-center gap-ci-icon-gap text-sm font-semibold">
      {Icon && (
        <Icon
          aria-hidden="true"
          className="size-ci-icon-size shrink-0 text-primary"
          strokeWidth={1.75}
        />
      )}
      {label}
    </h2>
  );
}

/** Label and rule for settings groups, activity days, and the ignored list. */
export function SectionRule({
  count,
  ...title
}: SectionTitleProps & { count?: number }) {
  return (
    <div className="flex items-center gap-ci-icon-gap pt-1">
      <SectionTitle {...title} />
      {count !== undefined && (
        <span className="text-xs text-muted-foreground tabular-nums">
          {count}
        </span>
      )}
      <div className="h-px flex-1 bg-input/40" />
    </div>
  );
}
