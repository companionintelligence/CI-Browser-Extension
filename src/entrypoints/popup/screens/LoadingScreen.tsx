import { Skeleton } from "@ci/shadcn";
import { SectionCard } from "../components/SectionCard";

/**
 * Rendered immediately by main.tsx — before the proxy store even connects —
 * and kept until settings hydrate. Mirrors Home's geometry so the real screen
 * lands without a layout jump. No spinner, no text.
 */
export function LoadingScreen() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-ci-icon-gap border-b bg-card px-ci-panel-padding">
        <Skeleton className="size-7 rounded-full" />
        <Skeleton className="h-4 w-32" />
      </div>
      <div className="min-h-[360px] space-y-ci-section-gap p-ci-panel-padding">
        <div className="flex items-center gap-ci-icon-gap">
          <Skeleton className="size-2 rounded-full" />
          <Skeleton className="h-4 w-40" />
        </div>
        <SectionCard className="space-y-2">
          <Skeleton className="h-2.5 w-16" />
          <Skeleton className="h-4 w-52" />
          <Skeleton className="h-3 w-36" />
        </SectionCard>
        <SectionCard className="space-y-2">
          <Skeleton className="h-2.5 w-16" />
          <Skeleton className="h-4 w-44" />
          <Skeleton className="h-3 w-28" />
        </SectionCard>
        <SectionCard className="space-y-2">
          <Skeleton className="h-2.5 w-10" />
          <div className="flex gap-2">
            <Skeleton className="h-9 w-[120px]" />
            <Skeleton className="h-9 flex-1" />
          </div>
        </SectionCard>
      </div>
    </div>
  );
}
