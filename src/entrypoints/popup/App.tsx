import { useEffect } from "react";
import { useToast } from "@ci/shadcn";
import "@/theme.css";
import { NO_MEMORY_HINT } from "@/services/portalApps";
import { isSignedIn } from "@/services/selfHostedMemory";
import { copy } from "./copy";
import { RouterProvider, useRouter } from "./routes";
import { useCiState } from "./hooks/useCiState";
import { useAuth } from "./hooks/useAuth";
import { useQueueStatus } from "./hooks/useQueueStatus";
import { LoadingScreen } from "./screens/LoadingScreen";
import { WelcomeScreen } from "./screens/WelcomeScreen";
import { ConnectScreen } from "./screens/ConnectScreen";
import { PickMemoryScreen } from "./screens/PickMemoryScreen";
import { HomeScreen } from "./screens/HomeScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { IgnoredSitesScreen } from "./screens/IgnoredSitesScreen";
import { ActivityScreen } from "./screens/ActivityScreen";
import { DevPanelScreen } from "./screens/DevPanelScreen";
import { ConnectedScreen } from "./screens/ConnectedScreen";
import { MemoryAddressScreen } from "./screens/MemoryAddressScreen";

/**
 * Screen resolver: root screens (Welcome → Connect/Pick → Connected → Home)
 * are DERIVED from state and auto-advance; pushed screens (Settings, Memory,
 * Activity, Ignored, Dev) sit on an explicit stack. Priority order matters —
 * first match wins:
 *
 * - Settings resolves before the token check so its signed-out variant keeps
 *   the telemetry kill switch reachable pre-onboarding (a consent requirement).
 * - Dev resolves before the token check because Portal-environment switching
 *   is a signed-out use case.
 * - Pick Memory takes over the WHOLE popup, even when connected — the memory
 *   picker and the dashboard can never render together.
 * - A user with no serverURL can never land on Home; connected users with a
 *   non-sentinel discovery hint stay on Home (the hint shows in Settings).
 * - The one-time Connected card (`firstRunPending`) sits between a Memory
 *   connecting and Home, and stays until the user dismisses it.
 */
function AppInner() {
  const { toast } = useToast();
  const { top, pop, push, reset } = useRouter();
  const ciState = useCiState();
  const auth = useAuth();
  const queued = useQueueStatus();

  const {
    serverURL,
    discoveryHint,
    memoryAppChoices,
    settingsLoaded,
    firstRunPending,
  } = ciState;
  const signedIn = isSignedIn(ciState);

  useEffect(() => {
    browser.runtime
      .sendMessage({ action: "CHECK_AUTH_STATUS" })
      .catch(() => undefined);
  }, [settingsLoaded, serverURL]);

  // Escape pops one level (an empty stack lets the browser close the popup);
  // Alt+Shift+Period opens the hidden dev panel from anywhere.
  useEffect(() => {
    // Radix overlays (Select, DropdownMenu, AlertDialog) close themselves on
    // Escape — the same keypress must not ALSO navigate a screen back.
    const overlayOpen = () =>
      !!document.querySelector(
        '[data-state="open"][role="dialog"], [data-state="open"][role="alertdialog"], [data-state="open"][role="menu"], [data-state="open"] [role="listbox"]',
      );

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !overlayOpen()) {
        pop();
      }

      if (e.altKey && e.shiftKey && (e.key === "." || e.code === "Period")) {
        e.preventDefault();
        if (top === "dev") {
          pop();
        } else {
          toast(copy.dev.unlocked);
          push("dev");
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pop, push, toast, top]);

  // Signing out clears stale pushed screens — except Settings, Memory and Dev,
  // which have signed-out variants and must survive in place.
  useEffect(() => {
    if (
      !signedIn &&
      top !== null &&
      top !== "settings" &&
      top !== "memory" &&
      top !== "dev"
    ) {
      reset();
    }
  }, [signedIn, top, reset]);

  if (!settingsLoaded) {
    return <LoadingScreen />;
  }

  if (top === "settings") {
    return <SettingsScreen auth={auth} />;
  }

  if (top === "dev") {
    return <DevPanelScreen queued={queued} />;
  }

  // Ahead of the token check: "I run my own Memory" is reachable from Welcome.
  if (top === "memory") {
    return <MemoryAddressScreen />;
  }

  if (!signedIn) {
    return (
      <WelcomeScreen
        authorizing={auth.authorizing}
        authError={auth.authError}
        onAuthorize={auth.authorize}
        onCancel={auth.cancelAuthorize}
        onDismissError={auth.dismissAuthError}
      />
    );
  }

  if (memoryAppChoices && memoryAppChoices.length > 0) {
    return <PickMemoryScreen auth={auth} />;
  }

  // Above the serverURL gate: the ignore list and activity are usable (and
  // were reachable in the old popup) before a Memory is connected — Settings
  // links to them from the Connect screen.
  if (top === "ignored") {
    return <IgnoredSitesScreen />;
  }

  if (top === "activity") {
    return <ActivityScreen queued={queued} />;
  }

  if (!serverURL) {
    if (discoveryHint === NO_MEMORY_HINT) {
      return <ConnectScreen variant="none" queued={queued} />;
    }

    if (discoveryHint) {
      return <ConnectScreen variant="error" queued={queued} />;
    }

    return <ConnectScreen variant="searching" queued={queued} />;
  }

  if (firstRunPending) {
    return <ConnectedScreen />;
  }

  return <HomeScreen queued={queued} authError={auth.authError} />;
}

export default function App() {
  return (
    <RouterProvider>
      <AppInner />
    </RouterProvider>
  );
}
