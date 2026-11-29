import { useEffect, useState } from "react";
import { useDispatch } from "react-redux";
import { Badge, Button, Spinner, cn, useToast } from "@ci/shadcn";
import { ChevronRight, Database } from "@ci/shadcn/icons";
import { setState, saveUserSettings } from "@/store/ciStateSlice";
import { isSelfHostedApp, type PortalApp } from "@/services/portalApps";
import { clearPendingConnection } from "@/services/selfHostedMemory";
import { parseUrl } from "@/utils";
import { copy } from "../copy";
import type { useAuth } from "../hooks/useAuth";
import { useCiState } from "../hooks/useCiState";
import { useConnectMemory } from "../hooks/useConnectMemory";
import { Banner } from "../components/Banner";
import { PopupShell } from "../components/PopupShell";
import { StepDots } from "../components/StepDots";

/** A self-hosted connect may need a sign-in; rows free up again after this. */
const CONNECT_TIMEOUT_MS = 30_000;

const choiceTitle = (choice: PortalApp) =>
  choice.deviceName ??
  choice.deviceSlug ??
  parseUrl(choice.url)?.host ??
  choice.url;

/**
 * Full-screen takeover whenever memoryAppChoices is non-empty — never stacked
 * on top of the dashboard. Single-choice rediscovery renders the same screen
 * with one row.
 */
export function PickMemoryScreen({
  auth,
}: {
  auth: Pick<ReturnType<typeof useAuth>, "signOut">;
}) {
  const dispatch = useDispatch();
  const { toast } = useToast();
  const { memoryAppChoices, serverURL, memoryConnectError } = useCiState();
  const { connectSelfHosted } = useConnectMemory();
  const [savingUrl, setSavingUrl] = useState<string | null>(null);
  const [deniedHost, setDeniedHost] = useState<string | null>(null);

  // The background reports a failed connect through state: free the rows.
  useEffect(() => {
    if (memoryConnectError) {
      setSavingUrl(null);
    }
  }, [memoryConnectError]);

  const choices = [...(memoryAppChoices ?? [])].sort((a, b) => {
    if (a.url === serverURL) {
      return -1;
    }

    if (b.url === serverURL) {
      return 1;
    }

    return choiceTitle(a).localeCompare(choiceTitle(b));
  });

  // An explicit user choice is saved as "manual" so later discoveries never
  // silently switch it. The proxy-store dispatch resolves asynchronously and
  // never throws here — success shows as this screen unmounting when the
  // background clears memoryAppChoices. The timeout covers a dead background
  // so the rows can't stay disabled behind a spinner forever.
  const choose = (choice: PortalApp) => {
    setSavingUrl(choice.url);
    setDeniedHost(null);

    // A self-hosted Memory needs access to its address and a token addressed
    // to it. connectSelfHosted asks for access first, inside this click.
    if (isSelfHostedApp(choice)) {
      connectSelfHosted(choice)
        .then((result) => {
          if (result === "denied") {
            setSavingUrl(null);
            setDeniedHost(parseUrl(choice.url)?.host ?? choice.url);
          }
        })
        .catch((error) => {
          console.error(error);
          setSavingUrl(null);
        });
      setTimeout(() => setSavingUrl(null), CONNECT_TIMEOUT_MS);

      return;
    }

    void clearPendingConnection();
    dispatch(
      setState({
        serverURL: choice.url,
        serverURLSource: "manual",
        selfHostedMemory: null,
        memoryAppChoices: null,
        discoveryHint: null,
        memoryConnectError: null,
      }),
    );
    dispatch(saveUserSettings());
    browser.runtime
      .sendMessage({ action: "CHECK_AUTH_STATUS" })
      .catch(console.error);
    toast(copy.pick.connected(parseUrl(choice.url)?.host ?? choice.url));
    setTimeout(() => setSavingUrl(null), 5000);
  };

  const keepCurrent = () => {
    void clearPendingConnection();
    dispatch(setState({ memoryAppChoices: null, memoryConnectError: null }));
  };

  const error = deniedHost
    ? copy.pick.denied(deniedHost)
    : memoryConnectError === "refused"
      ? copy.pick.refused
      : memoryConnectError
        ? copy.pick.connectFailed
        : null;

  const currentHost = serverURL
    ? (parseUrl(serverURL)?.host ?? serverURL)
    : null;

  return (
    <PopupShell
      title={copy.app.title}
      status="warn"
      footer={
        currentHost ? (
          <Button
            variant="ghost"
            size="sm"
            className="w-full text-muted-foreground"
            onClick={keepCurrent}
          >
            <span className="truncate">{copy.pick.keep(currentHost)}</span>
          </Button>
        ) : (
          // First-run has no Memory to fall back to, so the way out is the
          // account itself — SIGN_OUT clears memoryAppChoices in the
          // background, dropping the resolver to Welcome.
          <Button
            variant="ghost"
            size="sm"
            className="w-full text-muted-foreground"
            disabled={savingUrl !== null}
            onClick={() => void auth.signOut()}
          >
            {copy.pick.signOut}
          </Button>
        )
      }
      bodyClassName="min-h-[360px]"
    >
      <h2 className="text-lg leading-tight font-semibold">{copy.pick.title}</h2>
      <p className="text-xs text-muted-foreground">
        {choices.some(isSelfHostedApp)
          ? copy.pick.bodySelfHosted
          : copy.pick.body}
      </p>

      {error && <Banner tone="warning">{error}</Banner>}

      <div className="flex flex-col gap-2">
        {choices.map((choice) => {
          const isCurrent = choice.url === serverURL;
          const host = parseUrl(choice.url)?.host ?? choice.url;
          const selfHosted = isSelfHostedApp(choice);

          return (
            <Button
              key={choice.url}
              variant="outline"
              onClick={() => choose(choice)}
              disabled={savingUrl !== null}
              // shadcn Button defaults to h-9 + whitespace-nowrap. Chrome then
              // sizes the <button> to one line and clips the device name + URL.
              // min-h-16 is two text lines + padding; h-auto lets it grow.
              className="h-auto min-h-16 w-full items-center justify-start gap-3 whitespace-normal px-3 py-2.5 text-left"
            >
              {savingUrl === choice.url ? (
                <Spinner className="size-4 shrink-0 text-primary" />
              ) : (
                <Database
                  className="size-4 shrink-0 text-primary"
                  strokeWidth={1.75}
                />
              )}
              <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                <span className="flex w-full min-w-0 items-center gap-1.5">
                  <span
                    className="min-w-0 truncate text-sm leading-snug font-medium"
                    title={choiceTitle(choice)}
                  >
                    {choiceTitle(choice)}
                  </span>
                  {selfHosted && (
                    <Badge variant="outline" className="shrink-0">
                      {copy.pick.selfHosted}
                    </Badge>
                  )}
                </span>
                {/* A self-hosted address is shown whole: it is what the
                    person checks before choosing it. */}
                <span
                  className={cn(
                    "w-full text-xs leading-snug text-muted-foreground",
                    selfHosted ? "break-all" : "truncate",
                  )}
                  title={choice.url}
                >
                  {selfHosted ? choice.url : host}
                </span>
                {selfHosted && choice.scope === "this-computer" && (
                  <span className="text-xs leading-snug text-muted-foreground">
                    {copy.pick.thisComputer}
                  </span>
                )}
              </span>
              {isCurrent ? (
                <Badge variant="secondary">{copy.pick.current}</Badge>
              ) : (
                <ChevronRight
                  className="size-4 shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                />
              )}
            </Button>
          );
        })}
      </div>

      <StepDots step={2} />
    </PopupShell>
  );
}
