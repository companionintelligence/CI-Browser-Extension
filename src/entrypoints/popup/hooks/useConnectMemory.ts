import { useCallback } from "react";
import { useDispatch } from "react-redux";
import { setState, saveUserSettings } from "@/store/ciStateSlice";
import { requestOriginAccess } from "@/lib/originAccess";
import {
  prepareAuthorizeRequest,
  shouldUseTabAuthFlow,
} from "@/services/oidcAuth";
import { portalOidcConfig } from "@/services/portalConfig";
import type { PortalApp } from "@/services/portalApps";
import {
  clearPendingConnection,
  savePendingConnection,
  typedAddressState,
} from "@/services/selfHostedMemory";
import { openSignInTab } from "./useAuth";
import { useCiState } from "./useCiState";

/**
 * Connecting a Memory the person names: a self-hosted entry they pick, or an
 * address they type.
 *
 * Both ask the browser for the origin first, straight from the click, and
 * record the connection before anything can close the popup (a permission
 * prompt may). The background finishes it if the popup is gone.
 */
export function useConnectMemory() {
  const dispatch = useDispatch();
  const { portalUrl, serverURL, selfHostedMemory } = useCiState();

  /** Call synchronously from the click: it asks for the origin first. */
  const connectSelfHosted = useCallback(
    (choice: PortalApp): Promise<"started" | "denied"> => {
      const access = requestOriginAccess(choice.url);
      const recorded = savePendingConnection({
        url: choice.url,
        resource: choice.resource,
        name: choice.deviceName,
        deviceSlug: choice.deviceSlug,
        scope: choice.scope,
      });
      dispatch(setState({ memoryConnectError: null }));

      return access.then(async (granted) => {
        await recorded;
        if (!granted) {
          await clearPendingConnection();

          return "denied";
        }

        if (shouldUseTabAuthFlow()) {
          // Safari signs in only in a visible tab, opened from here.
          await openSignInTab(
            await prepareAuthorizeRequest(portalOidcConfig({ portalUrl }), {
              resource: choice.resource,
              resourceOptional: true,
            }),
          );
        } else {
          await browser.runtime.sendMessage({ action: "CONNECT_MEMORY" });
        }

        return "started";
      });
    },
    [dispatch, portalUrl],
  );

  /** Call synchronously from the click or Enter, with a checked address. */
  const connectAddress = useCallback(
    (url: string): Promise<"saved" | "denied"> => {
      const access = requestOriginAccess(url);
      const recorded = savePendingConnection({ url });

      return access.then(async (granted) => {
        await recorded;
        if (!granted) {
          await clearPendingConnection();

          return "denied";
        }

        dispatch(
          setState(typedAddressState(url, { serverURL, selfHostedMemory })),
        );
        dispatch(saveUserSettings());
        await clearPendingConnection();
        browser.runtime
          .sendMessage({ action: "CHECK_AUTH_STATUS" })
          .catch(console.error);

        return "saved";
      });
    },
    [dispatch, serverURL, selfHostedMemory],
  );

  return { connectSelfHosted, connectAddress };
}
