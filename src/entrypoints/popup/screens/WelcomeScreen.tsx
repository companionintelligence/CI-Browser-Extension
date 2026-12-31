import { useEffect, useState } from "react";
import { Button, Tooltip } from "@ci/shadcn";
import {
  Bookmark,
  Clock3,
  LogIn,
  Server,
  Settings,
  ShieldCheck,
  UserPlus,
} from "@ci/shadcn/icons";
import { shouldUseTabAuthFlow } from "@/services/oidcAuth";
import { hasBookmarksApi, hasDownloadsApi } from "@/lib/browserCapabilities";
import { isErrorReportingEnabled } from "@/lib/telemetry/userSetting";
import { copy } from "../copy";
import { useRouter } from "../routes";
import { useCiState } from "../hooks/useCiState";
import { friendlyError } from "../lib/friendlyErrors";
import { ERROR_REPORTING_COMPILED_IN } from "../lib/errorReporting";
import { PopupShell } from "../components/PopupShell";
import { BrandButton } from "../components/BrandButton";
import { Banner } from "../components/Banner";
import { SectionCard } from "../components/SectionCard";
import { StepDots } from "../components/StepDots";

const BOOKMARKS_BULLET = hasBookmarksApi() || hasDownloadsApi();

export function WelcomeScreen({
  authorizing,
  authError,
  onAuthorize,
  onCancel,
  onDismissError,
}: {
  authorizing: boolean;
  authError: string | null;
  onAuthorize: () => void;
  onCancel: () => void;
  onDismissError: () => void;
}) {
  const { push } = useRouter();
  const { portalUrl } = useCiState();
  // The raw error sits behind "Show details". Keying the open state to the
  // error text means every new error starts collapsed.
  const [detailsFor, setDetailsFor] = useState<string | null>(null);
  const detailsOpen = authError !== null && detailsFor === authError;
  // Stays null in builds without error reporting, and until the switch is read.
  const [reportsOn, setReportsOn] = useState<boolean | null>(null);

  useEffect(() => {
    if (!ERROR_REPORTING_COMPILED_IN) {
      return;
    }

    let active = true;
    void isErrorReportingEnabled().then((value) => {
      if (active) {
        setReportsOn(value);
      }
    });

    return () => {
      active = false;
    };
  }, []);

  return (
    <PopupShell
      title={copy.app.title}
      status={authError ? "err" : authorizing ? "busy" : undefined}
      // Onboarding carries no footer chrome: the version belongs in Settings
      // (which prints it at the bottom), and Settings is reached by the same
      // header gear Home uses rather than a footer link.
      headerRight={
        <Tooltip>
          <Tooltip.Trigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={copy.welcome.privacyLink}
              onClick={() => push("settings")}
            >
              <Settings
                aria-hidden="true"
                className="size-ci-icon-size-lg"
                strokeWidth={1.75}
              />
            </Button>
          </Tooltip.Trigger>
          <Tooltip.Content>{copy.welcome.privacyLink}</Tooltip.Content>
        </Tooltip>
      }
      bodyClassName="flex min-h-[360px] flex-col items-center justify-center-safe text-center"
    >
      {authorizing ? (
        <>
          <h2 className="text-xl leading-snug font-bold text-balance">
            {copy.auth.finishing}
          </h2>
          <p className="popup-copy-wide text-sm text-balance text-muted-foreground">
            {shouldUseTabAuthFlow()
              ? copy.auth.helperSafari
              : copy.auth.helperWindow}
          </p>
          <BrandButton loading disabled className="h-10 w-full">
            {copy.auth.waiting}
          </BrandButton>
          <Button
            variant="ghost"
            size="sm"
            className="w-full popup-hit"
            onClick={onCancel}
          >
            {copy.common.cancel}
          </Button>
        </>
      ) : (
        <>
          <h2 className="text-xl leading-snug font-bold text-balance">
            {copy.welcome.headline}
          </h2>
          <p className="popup-copy-wide text-sm text-balance text-muted-foreground">
            {copy.welcome.body}
          </p>

          <SectionCard className="w-full text-left">
            <ul className="space-y-3 text-sm">
              <li className="flex items-start gap-ci-icon-gap">
                <Clock3
                  aria-hidden="true"
                  className="mt-0.5 size-ci-icon-size shrink-0 text-primary"
                  strokeWidth={1.75}
                />
                {copy.welcome.bulletPages}
              </li>
              {BOOKMARKS_BULLET && (
                <li className="flex items-start gap-ci-icon-gap">
                  <Bookmark
                    aria-hidden="true"
                    className="mt-0.5 size-ci-icon-size shrink-0 text-primary"
                    strokeWidth={1.75}
                  />
                  {copy.welcome.bulletBookmarks}
                </li>
              )}
              <li className="flex items-start gap-ci-icon-gap">
                <ShieldCheck
                  aria-hidden="true"
                  className="mt-0.5 size-ci-icon-size shrink-0 text-primary"
                  strokeWidth={1.75}
                />
                {copy.welcome.bulletPrivacy}
              </li>
            </ul>
          </SectionCard>

          <p className="popup-copy-wide text-xs text-muted-foreground">
            {copy.welcome.needs}
          </p>

          {authError && (
            <Banner
              tone="destructive"
              onDismiss={onDismissError}
              className="w-full"
            >
              <p className="font-semibold">{copy.auth.errorTitle}</p>
              <p className="text-muted-foreground">
                {friendlyError(authError)}
              </p>
              <Button
                variant="link"
                size="sm"
                className="h-auto p-0 text-xs text-destructive popup-hit-area"
                aria-expanded={detailsOpen}
                onClick={() => setDetailsFor(detailsOpen ? null : authError)}
              >
                {detailsOpen
                  ? copy.welcome.hideDetails
                  : copy.welcome.showDetails}
              </Button>
              {detailsOpen && (
                <p className="mt-0.5 font-mono text-xxs break-all text-muted-foreground">
                  {authError}
                </p>
              )}
            </Banner>
          )}

          <BrandButton className="h-10 w-full" onClick={onAuthorize}>
            <LogIn
              aria-hidden="true"
              className="size-ci-icon-size"
              strokeWidth={1.75}
            />
            {authError ? copy.welcome.ctaRetry : copy.welcome.cta}
          </BrandButton>
          <p className="text-xs text-muted-foreground">{copy.welcome.helper}</p>

          <div className="grid w-full gap-2">
            <Button
              variant="outline"
              className="popup-hit"
              onClick={() => window.open(portalUrl, "_blank")}
            >
              <UserPlus aria-hidden="true" strokeWidth={1.75} />
              {copy.welcome.createAccount}
            </Button>
            <Button
              variant="outline"
              className="popup-hit"
              onClick={() => push("memory")}
            >
              <Server aria-hidden="true" strokeWidth={1.75} />
              {copy.memoryAddress.ownMemory}
            </Button>
          </div>

          {reportsOn !== null && (
            <p className="popup-copy-wide text-xs text-muted-foreground">
              {reportsOn ? copy.welcome.reportsOn : copy.welcome.reportsOff}{" "}
              <Button
                variant="link"
                size="sm"
                className="h-auto p-0 align-baseline text-xs text-muted-foreground popup-hit-area"
                onClick={() => push("settings")}
              >
                {copy.welcome.privacyLink}
              </Button>
            </p>
          )}
        </>
      )}

      <StepDots step={1} />
    </PopupShell>
  );
}
