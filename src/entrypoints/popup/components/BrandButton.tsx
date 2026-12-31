import type { ReactNode } from "react";
import { Button, LoadingButton, cn } from "@ci/shadcn";

type ButtonProps = React.ComponentProps<typeof Button>;

/**
 * Primary action. At most one per screen —
 * Welcome "Sign in", Connect "Open CI-Portal" (or "Check again" after an
 * error), Connected "Got it", Home "Sync now".
 */
export function BrandButton({
  className,
  loading,
  children,
  ...props
}: ButtonProps & { loading?: boolean; children: ReactNode }) {
  if (loading !== undefined) {
    return (
      <LoadingButton
        loading={loading}
        {...props}
        className={cn("popup-hit", className)}
      >
        {children}
      </LoadingButton>
    );
  }

  return (
    <Button {...props} className={cn("popup-hit", className)}>
      {children}
    </Button>
  );
}
