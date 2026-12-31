import { useEffect, useState, type ReactNode } from "react";
import { useDispatch } from "react-redux";
import { useTheme } from "next-themes";
import {
  Badge,
  Button,
  LoadingButton,
  ToggleGroup,
  useToast,
} from "@ci/shadcn";
import {
  Archive,
  ArrowRightLeft,
  CircleUserRound,
  Database,
  EyeOff,
  LogOut,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  Save,
  Search,
  Server,
  ShieldCheck,
  Sun,
} from "@ci/shadcn/icons";
import {
  setState,
  saveUserSettings,
  setScrapeConsent,
  toggleAutoSync,
  toggleBookmarkSync,
  toggleDownloadSync,
  toggleHistorySync,
} from "@/store/ciStateSlice";
import { parseUrl } from "@/utils";
import { SCRAPE_PROFILES } from "@/scrape/profiles";
import { dataCategoriesOf } from "@/scrape/types";
import {
  hasBookmarksApi,
  hasDownloadsApi,
  hasHistoryApi,
} from "@/lib/browserCapabilities";
import { checkTypedAddress } from "@/lib/memoryAddress";
import { NO_MEMORY_HINT } from "@/services/portalApps";
import {
  clearPendingConnection,
  isSignedIn,
  selfHostedFor,
  typedAddressState,
} from "@/services/selfHostedMemory";
import {
  isErrorReportingEnabled,
  setErrorReportingEnabled,
  watchErrorReporting,
} from "@/lib/telemetry/userSetting";
import { copy } from "../copy";
import { useRouter } from "../routes";
import { hostFromUrl, relativeTime } from "../lib/formatters";
import { ERROR_REPORTING_COMPILED_IN } from "../lib/errorReporting";
import { useCiState } from "../hooks/useCiState";
import { useDiscovery } from "../hooks/useDiscovery";
import { useConnectMemory } from "../hooks/useConnectMemory";
import type { useAuth } from "../hooks/useAuth";
import { MemoryAddressField } from "../components/MemoryAddressField";
import { SectionCard } from "../components/SectionCard";
import { PopupShell } from "../components/PopupShell";
import { SectionRule } from "../components/SectionRule";
import { SettingRow } from "../components/SettingRow";
import { RowLink } from "../components/RowLink";
import { Banner } from "../components/Banner";

const HISTORY_API = hasHistoryApi();
const BOOKMARKS_API = hasBookmarksApi();
const DOWNLOADS_API = hasDownloadsApi();

function syncedDescription(base: string, rel: string | null): string {
  return `${base} · ${rel ? copy.settings.lastSynced(rel) : copy.settings.neverSynced}`;
}

/**
 * The error-reporting kill switch. A Sentry DSN compiled into a published
 * extension cannot be revoked — this setting is the only real control, so it
 * must stay reachable when signed out (Welcome → "Privacy & settings").
 * Rendered only when the installed build has reporting compiled in.
 */
function TelemetryRow() {
  const [enabled, setEnabled] = useState(true);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;

    void isErrorReportingEnabled().then((value) => {
      if (active) {
        setEnabled(value);
        setLoaded(true);
      }
    });

    const stop = watchErrorReporting((value) => {
      if (active) {
        setEnabled(value);
      }
    });

    return () => {
      active = false;
      stop();
    };
  }, []);

  if (!ERROR_REPORTING_COMPILED_IN) {
    return null;
  }

  return (
    <SettingRow
      id="error-reporting-enabled"
      title={copy.settings.telemetry}
      description={copy.settings.telemetrySub}
      checked={enabled}
      disabled={!loaded}
      onCheckedChange={(checked) => {
        setEnabled(checked);
        void setErrorReportingEnabled(checked);
      }}
    />
  );
}

function ThemeSection() {
  const { theme, setTheme } = useTheme();

  return (
    <>
      <SectionRule icon={Palette} label={copy.settings.kickerAppearance} />
      <ToggleGroup
        type="single"
        value={theme ?? "system"}
        onValueChange={(value: string) => {
          if (value) {
            setTheme(value);
          }
        }}
        aria-label={copy.settings.kickerAppearance}
        className="w-full gap-1 rounded-lg border border-border bg-card p-1 shadow-sm"
      >
        <ToggleGroup.Item
          value="light"
          className="flex-1 gap-ci-icon-gap rounded-md text-sm popup-hit"
        >
          <Sun
            aria-hidden="true"
            className="size-ci-icon-size"
            strokeWidth={1.75}
          />
          {copy.settings.themeLight}
        </ToggleGroup.Item>
        <ToggleGroup.Item
          value="dark"
          className="flex-1 gap-ci-icon-gap rounded-md text-sm popup-hit"
        >
          <Moon
            aria-hidden="true"
            className="size-ci-icon-size"
            strokeWidth={1.75}
          />
          {copy.settings.themeDark}
        </ToggleGroup.Item>
        <ToggleGroup.Item
          value="system"
          className="flex-1 gap-ci-icon-gap rounded-md text-sm popup-hit"
        >
          <Monitor
            aria-hidden="true"
            className="size-ci-icon-size"
            strokeWidth={1.75}
          />
          {copy.settings.themeSystem}
        </ToggleGroup.Item>
      </ToggleGroup>
    </>
  );
}

/** `canFind`: a Portal session, so the account can be asked for Memories. */
function MemorySection({ canFind }: { canFind: boolean }) {
  const dispatch = useDispatch();
  const { toast } = useToast();
  const { pop } = useRouter();
  const { serverURL, serverURLSource, selfHostedMemory, discoveryHint } =
    useCiState();
  const { discovering, recheck } = useDiscovery();
  const { connectAddress } = useConnectMemory();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(serverURL);
  const [invalid, setInvalid] = useState(false);
  const [deniedHost, setDeniedHost] = useState<string | null>(null);

  useEffect(() => {
    setDraft(serverURL);
  }, [serverURL]);

  const host = hostFromUrl(serverURL);
  const selfHosted = !!selfHostedFor({ serverURL, selfHostedMemory });

  const clearAddress = () => {
    void clearPendingConnection();
    dispatch(setState(typedAddressState("", { serverURL })));
    dispatch(saveUserSettings());
  };

  const save = () => {
    setDeniedHost(null);
    // Saving an empty box forgets the address.
    if (!draft.trim()) {
      setInvalid(false);
      setDraft("");
      clearAddress();
      browser.runtime
        .sendMessage({ action: "CHECK_AUTH_STATUS" })
        .catch(console.error);
      toast(copy.settings.addressSaved);

      return;
    }

    const address = checkTypedAddress(draft);
    if (!address) {
      setInvalid(true);

      return;
    }

    setInvalid(false);
    // First thing in this click: ask for access to the address.
    connectAddress(address)
      .then((result) => {
        if (result === "saved") {
          setDraft(address);
          toast(copy.settings.addressSaved);
        } else {
          setDeniedHost(parseUrl(address)?.host ?? address);
        }
      })
      .catch(console.error);
  };

  const clearManual = () => {
    setDraft("");
    clearAddress();
  };

  // Returned choices render as the Pick Memory takeover, which sits BELOW the
  // settings route in the resolver — pop back so the user actually sees it.
  const find = async () => {
    const found = await recheck();
    if (found > 0) {
      pop();
    }
  };

  return (
    <>
      <SectionRule icon={Database} label={copy.settings.kickerMemory} />
      {discoveryHint && discoveryHint !== NO_MEMORY_HINT && (
        <Banner tone="warning">{discoveryHint}</Banner>
      )}
      <RowLink
        icon={Server}
        expanded={open}
        title={selfHosted ? serverURL : (host ?? copy.settings.memoryNone)}
        titleAttr={serverURL || undefined}
        sub={
          selfHosted
            ? copy.settings.memorySubSelfHosted
            : copy.settings.memorySub
        }
        trailing={
          serverURL ? (
            <Badge variant="outline">
              {selfHosted
                ? copy.settings.memorySelfHosted
                : serverURLSource === "manual"
                  ? copy.settings.memoryManual
                  : copy.settings.memoryAuto}
            </Badge>
          ) : undefined
        }
        onClick={() => setOpen((value) => !value)}
      />
      {open && (
        <SectionCard className="space-y-3">
          <MemoryAddressField
            id="settings-memory-address"
            value={draft}
            invalid={invalid}
            onChange={setDraft}
            onSave={save}
          />
          <Button className="w-full popup-hit" onClick={save}>
            <Save aria-hidden="true" strokeWidth={1.75} />
            {copy.settings.saveAddress}
          </Button>
          {deniedHost && (
            <Banner tone="warning">{copy.manual.denied(deniedHost)}</Banner>
          )}
          {serverURL && serverURLSource === "manual" && (
            <>
              <p className="text-xs text-muted-foreground">
                {copy.settings.manualNote}
              </p>
              <Button
                variant="ghost"
                size="sm"
                className="w-full text-muted-foreground popup-hit"
                onClick={clearManual}
              >
                {copy.settings.clearManual}
              </Button>
            </>
          )}
          {canFind && (
            <LoadingButton
              variant="outline"
              size="sm"
              className="w-full popup-hit"
              loading={discovering}
              onClick={find}
            >
              {!discovering && <Search aria-hidden="true" strokeWidth={1.75} />}
              {discovering ? copy.settings.finding : copy.settings.find}
            </LoadingButton>
          )}
        </SectionCard>
      )}
    </>
  );
}

export function SettingsScreen({
  auth,
}: {
  auth: Pick<ReturnType<typeof useAuth>, "signOut" | "switchAccount">;
}) {
  const dispatch = useDispatch();
  const { toast } = useToast();
  const { push, reset } = useRouter();
  const ciState = useCiState();
  const {
    accessToken,
    portalUrl,
    lastHistorySync,
    historySyncEnabled,
    bookmarkSyncEnabled,
    downloadSyncEnabled,
    autoSyncEnabled,
    siteBlacklist,
    pageBlacklist,
    scrapeConsent,
  } = ciState;

  const signedIn = isSignedIn(ciState);
  // The switch appears only when a shipped profile reads financial data, so it
  // never offers to control nothing.
  const readsFinancial = SCRAPE_PROFILES.some((profile) =>
    dataCategoriesOf(profile).includes("financial"),
  );
  const [switching, setSwitching] = useState(false);
  const [lastSyncTimes, setLastSyncTimes] = useState<{
    bookmarks: number | null;
    downloads: number | null;
  }>({ bookmarks: null, downloads: null });

  // Stored on every bookmark/download sync but never previously displayed.
  useEffect(() => {
    browser.storage.local
      .get(["lastBookmarkSync", "lastDownloadSync"])
      .then((stored) => {
        setLastSyncTimes({
          bookmarks:
            typeof stored.lastBookmarkSync === "number"
              ? stored.lastBookmarkSync
              : null,
          downloads:
            typeof stored.lastDownloadSync === "number"
              ? stored.lastDownloadSync
              : null,
        });
      })
      .catch(() => undefined);
  }, []);

  const toggle = (action: () => { type: string }) => () => {
    dispatch(action());
    dispatch(saveUserSettings());
  };

  const signOut = async () => {
    await auth.signOut();
    // Land on Welcome rather than the signed-out Settings variant — that
    // variant exists for Welcome's gear, not as a post-sign-out destination.
    reset();
    toast(copy.settings.signedOut);
  };

  const switchAccount = async () => {
    setSwitching(true);
    reset();
    await auth.switchAccount();
  };

  let body: ReactNode;
  if (signedIn) {
    body = (
      <>
        <SectionRule icon={Archive} label={copy.settings.kickerSaved} />
        {HISTORY_API && (
          <SettingRow
            id="history-sync-enabled"
            title={copy.settings.history}
            description={syncedDescription(
              copy.settings.historySub,
              relativeTime(lastHistorySync),
            )}
            checked={historySyncEnabled}
            onCheckedChange={toggle(toggleHistorySync)}
          />
        )}
        {BOOKMARKS_API && (
          <SettingRow
            id="bookmark-sync-enabled"
            title={copy.settings.bookmarks}
            description={syncedDescription(
              copy.settings.bookmarksSub,
              relativeTime(lastSyncTimes.bookmarks),
            )}
            checked={bookmarkSyncEnabled}
            onCheckedChange={toggle(toggleBookmarkSync)}
          />
        )}
        {DOWNLOADS_API && (
          <SettingRow
            id="download-sync-enabled"
            title={copy.settings.downloads}
            description={syncedDescription(
              copy.settings.downloadsSub,
              relativeTime(lastSyncTimes.downloads),
            )}
            checked={downloadSyncEnabled}
            onCheckedChange={toggle(toggleDownloadSync)}
          />
        )}

        <SectionRule icon={RefreshCw} label={copy.settings.kickerSync} />
        {HISTORY_API ? (
          <SettingRow
            id="auto-sync-enabled"
            title={copy.settings.autoSync}
            description={copy.settings.autoSyncSub}
            checked={autoSyncEnabled}
            onCheckedChange={toggle(toggleAutoSync)}
          />
        ) : (
          <p className="py-2 text-xs text-muted-foreground">
            {copy.settings.autoSyncSafari}
          </p>
        )}

        <SectionRule icon={ShieldCheck} label={copy.settings.kickerPrivacy} />
        <RowLink
          icon={EyeOff}
          title={copy.settings.ignoredRow}
          sub={copy.settings.ignoredRowSub}
          trailing={
            <Badge variant="secondary">
              {siteBlacklist.length + pageBlacklist.length}
            </Badge>
          }
          onClick={() => push("ignored")}
        />
        {readsFinancial && (
          <SettingRow
            id="financial-data-consent"
            title={copy.settings.financialData}
            description={copy.settings.financialDataSub}
            checked={scrapeConsent.financial === true}
            onCheckedChange={(granted) => {
              dispatch(setScrapeConsent({ category: "financial", granted }));
              dispatch(saveUserSettings());
            }}
          />
        )}
        <TelemetryRow />

        <MemorySection canFind={!!accessToken} />

        <SectionRule
          icon={CircleUserRound}
          label={copy.settings.kickerAccount}
        />
        <p className="text-xs text-muted-foreground">
          {copy.settings.signedInVia(hostFromUrl(portalUrl) ?? portalUrl)}
        </p>
        <div className="flex gap-2 pt-1">
          <LoadingButton
            variant="outline"
            size="sm"
            className="flex-1 popup-hit"
            loading={switching}
            onClick={switchAccount}
          >
            {!switching && (
              <ArrowRightLeft
                aria-hidden="true"
                className="size-ci-icon-size"
                strokeWidth={1.75}
              />
            )}
            {copy.settings.switch}
          </LoadingButton>
          <Button
            variant="outline"
            size="sm"
            className="flex-1 popup-hit border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={signOut}
          >
            <LogOut
              aria-hidden="true"
              className="size-ci-icon-size"
              strokeWidth={1.75}
            />
            {copy.settings.signOut}
          </Button>
        </div>

        <ThemeSection />
      </>
    );
  } else {
    // Pre-onboarding: privacy (the legal telemetry path), manual Memory
    // address, and appearance only — no capture/sync/account jargon.
    body = (
      <>
        {ERROR_REPORTING_COMPILED_IN && (
          <>
            <SectionRule
              icon={ShieldCheck}
              label={copy.settings.kickerPrivacy}
            />
            <TelemetryRow />
          </>
        )}
        <MemorySection canFind={false} />
        <ThemeSection />
      </>
    );
  }

  return (
    <PopupShell
      title={copy.settings.title}
      back
      footer={
        <p className="text-center text-xs text-muted-foreground">
          {copy.app.title} v{browser.runtime.getManifest().version}
        </p>
      }
    >
      {body}
    </PopupShell>
  );
}
