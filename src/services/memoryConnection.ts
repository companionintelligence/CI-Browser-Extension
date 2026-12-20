/**
 * Which credential goes to the Memory in use, and how a self-hosted Memory
 * gets one. The background's logic, kept here so it can be tested.
 *
 * Rules for a self-hosted Memory (see ./selfHostedMemory):
 * - it receives only tokens addressed to it, or its own capture key;
 * - neither ever goes anywhere else;
 * - Portal refusing to address it means it left the account: it is dropped.
 */

import { hasOriginAccess } from "@/lib/originAccess";
import {
  clearCaptureKey,
  isRecordFor,
  loadCaptureKeyRecord,
  mintCaptureKey,
  saveCaptureKeyRecord,
} from "./captureKey";
import {
  clearRefusedResource,
  getIdToken,
  isAddressedTo,
  loadRefusedResource,
  loadTokens,
  refresh,
  ResourceRefusedError,
  shouldUseTabAuthFlow,
  signIn,
  signInSilently,
  tokenAudiences,
  type OidcConfig,
  type OidcTokens,
} from "./oidcAuth";
import {
  clearPendingConnection,
  loadPendingConnection,
  SELF_HOSTED_RESOURCE_PREFIX,
  selfHostedFor,
  selfHostedState,
  typedAddressState,
  type PendingConnection,
  type SelfHostedMemory,
} from "./selfHostedMemory";
import { jwtAlg, markEd25519Only, ML_DSA_65 } from "./tokenAlg";

export type MemoryConnectError = "refused" | "failed";

/** The slice of the store this reads. */
export interface ConnectionState {
  serverURL: string;
  selfHostedMemory: SelfHostedMemory | null;
  accessToken: string | null;
  captureKeyUrl: string | null;
}

export interface MemoryConnectionDeps {
  getState(): ConnectionState;
  /** Apply to the store and persist the user settings. */
  update(patch: Record<string, unknown>): void;
  config(): OidcConfig;
  /** The name the Memory lists a capture key under. */
  keyName(): string;
}

export type ConnectOutcome =
  | "none"
  | "waiting"
  | "connected"
  | "refused"
  | "failed";

function namesSelfHostedMemory(token: string): boolean {
  return tokenAudiences(token).some((aud) =>
    aud.startsWith(SELF_HOSTED_RESOURCE_PREFIX),
  );
}

export function createMemoryConnection(deps: MemoryConnectionDeps) {
  // Connects and key updates each run one at a time, in order.
  let connectQueue: Promise<unknown> = Promise.resolve();
  let keyQueue: Promise<unknown> = Promise.resolve();

  const selected = () => selfHostedFor(deps.getState());

  /** Whether this id_token may be sent to the Memory in use. */
  function fits(idToken: string): boolean {
    const memory = selected();

    return memory
      ? isAddressedTo(idToken, memory.resource)
      : !namesSelfHostedMemory(idToken);
  }

  function setKeyUrl(url: string | null): void {
    if (deps.getState().captureKeyUrl !== url) {
      deps.update({ captureKeyUrl: url });
    }
  }

  /**
   * The Bearer for `url`, or null. Only the Memory in use is ever given one:
   * a self-hosted Memory gets its capture key, else an id_token addressed to
   * it; anything else gets the portal id_token, never one addressed to a
   * self-hosted Memory.
   */
  async function serverToken(url: string): Promise<string | null> {
    if (url !== deps.getState().serverURL) {
      return null;
    }

    const memory = selfHostedFor(deps.getState(), url);
    if (memory) {
      const record = await loadCaptureKeyRecord();
      if (record?.key && isRecordFor(record, memory)) {
        return record.key;
      }

      const idToken = await getIdToken(deps.config());

      return isAddressedTo(idToken, memory.resource) ? idToken : null;
    }

    const idToken = await getIdToken(deps.config());
    const token = idToken ?? deps.getState().accessToken ?? null;

    // With no Memory yet nothing can be sent, and callers only ask whether
    // there is a session: captures made meanwhile must still be queued.
    return token && (!url || !namesSelfHostedMemory(token)) ? token : null;
  }

  async function dropSelection(error: MemoryConnectError): Promise<void> {
    await clearCaptureKey();
    deps.update({
      serverURL: "",
      // Still "manual": the person chose, so discovery asks them again rather
      // than choosing another Memory for them (decideDiscovery).
      serverURLSource: "manual",
      selfHostedMemory: null,
      captureKeyUrl: null,
      discoveryHint: null,
      memoryConnectError: error,
    });
  }

  /** Silent renewal, addressed to the self-hosted Memory when one is in use. */
  async function renew(): Promise<OidcTokens | null> {
    const memory = selected();
    if (!memory) {
      return signInSilently(deps.config());
    }

    try {
      return await signInSilently(deps.config(), {
        resource: memory.resource,
      });
    } catch (error) {
      if (!(error instanceof ResourceRefusedError)) {
        throw error;
      }

      console.warn("Portal no longer addresses the self-hosted Memory");
      await dropSelection("refused");

      return signInSilently(deps.config());
    }
  }

  /**
   * The portal id_token for the Memory in use, renewed silently when it has
   * expired or is addressed elsewhere. Null when that needs the person.
   */
  async function sessionToken(): Promise<string | null> {
    const idToken = await getIdToken(deps.config());
    if (idToken && fits(idToken)) {
      return idToken;
    }

    // An expired id_token does not necessarily mean the user must sign in
    // again: the refresh grant just doesn't reissue one. If the portal session
    // is still good, a non-interactive auth-code round trip mints a fresh one.
    if (!(await loadTokens())) {
      return null;
    }

    const renewed = await renew();
    if (renewed?.id_token && fits(renewed.id_token)) {
      console.log("[CI] Renewed the portal session silently");

      return renewed.id_token;
    }

    return null;
  }

  async function syncCaptureKey(): Promise<void> {
    let record = await loadCaptureKeyRecord();
    const memory = selected();

    // A key is only ever held for the Memory in use.
    if (record && !(memory && isRecordFor(record, memory))) {
      await clearCaptureKey();
      record = null;
    }

    if (!memory) {
      setKeyUrl(null);

      return;
    }

    setKeyUrl(record?.key ? memory.url : null);
    if (record?.key || record?.declined) {
      return;
    }

    const idToken = await getIdToken(deps.config());
    if (!idToken || !isAddressedTo(idToken, memory.resource)) {
      return;
    }

    const result = await mintCaptureKey(memory.url, idToken, deps.keyName());

    // The person may have switched while the Memory answered.
    const now = selected();
    if (!now || !isRecordFor(memory, now)) {
      return;
    }

    if (result.status === "minted") {
      await saveCaptureKeyRecord({
        url: memory.url,
        resource: memory.resource,
        key: result.key,
      });
      setKeyUrl(memory.url);
    } else if (result.status === "declined") {
      await saveCaptureKeyRecord({
        url: memory.url,
        resource: memory.resource,
        declined: true,
      });
    }
  }

  function inKeyOrder(task: () => Promise<void>): Promise<void> {
    const run = keyQueue.then(task);
    keyQueue = run.catch(() => undefined);

    return run;
  }

  /** Hold a capture key for the self-hosted Memory in use, if it mints one. */
  function ensureCaptureKey(): Promise<void> {
    return inKeyOrder(syncCaptureKey);
  }

  /**
   * The Memory answered 401 to `token`. A refused capture key (revoked there,
   * say) is not replaced until the person signs in or picks the Memory again.
   */
  async function noteRejected(url: string, token: string): Promise<void> {
    const record = await loadCaptureKeyRecord();
    if (!record?.key || record.url !== url || record.key !== token) {
      return;
    }

    await saveCaptureKeyRecord({
      url: record.url,
      resource: record.resource,
      declined: true,
    });
    setKeyUrl(null);
  }

  // The fallback for the last refused token, shared by requests refused with
  // it at the same time, so they make one refresh between them.
  let lastFallback: { token: string; run: Promise<string | null> } | null =
    null;

  async function ed25519Token(url: string): Promise<string | null> {
    await markEd25519Only(url);
    // Without a refresh token the next sign-in asks for Ed25519 instead.
    if (!(await loadTokens())?.refresh_token) {
      return null;
    }

    try {
      let tokens: OidcTokens | null = await refresh(deps.config(), {
        tokenAlg: null,
      });
      // A refresh that brings no id_token: renew it as sessionToken does,
      // which now asks for Ed25519 too.
      if (!tokens.id_token) {
        tokens = await renew();
      }

      const idToken = tokens?.id_token;

      return idToken && fits(idToken) && jwtAlg(idToken) !== ML_DSA_65
        ? idToken
        : null;
    } catch (error) {
      console.warn("Getting an Ed25519 token after a refusal failed:", error);

      return null;
    }
  }

  /**
   * The Memory at `url` answered 401 to `token`. When that was an ML-DSA-65
   * token, the Hub gateway in front of the Memory may predate ML-DSA-65 (ADR
   * 004, decision 6): the Memory is remembered as Ed25519-only for 24 hours
   * and one Ed25519 token is fetched for one retry. Null means do not retry,
   * which is always the answer for a token that is not ML-DSA-65, so a
   * refused retry never loops.
   */
  function fallBackToEd25519(
    url: string,
    token: string,
  ): Promise<string | null> {
    if (jwtAlg(token) !== ML_DSA_65 || url !== deps.getState().serverURL) {
      return Promise.resolve(null);
    }

    if (lastFallback?.token !== token) {
      lastFallback = { token, run: ed25519Token(url) };
    }

    return lastFallback.run;
  }

  async function forgetDeclinedKey(): Promise<void> {
    const record = await loadCaptureKeyRecord();
    if (record?.declined) {
      await clearCaptureKey();
    }
  }

  async function addressedIdToken(
    resource: string,
    interactive: boolean,
  ): Promise<string | null> {
    const current = await getIdToken(deps.config());
    if (current && isAddressedTo(current, resource)) {
      return current;
    }

    // Safari signs in only in a visible tab: the popup runs it, and the next
    // wake finishes the connection.
    if (shouldUseTabAuthFlow()) {
      return null;
    }

    let tokens = await signInSilently(deps.config(), { resource });
    if (!tokens && interactive) {
      tokens = await signIn(deps.config(), {
        resource,
        selectAccount: false,
      });
    }

    if (!tokens) {
      return null;
    }

    if (!tokens.id_token || !isAddressedTo(tokens.id_token, resource)) {
      throw new Error("CI-Portal did not address the sign-in to this Memory");
    }

    return tokens.id_token;
  }

  async function stillPending(pending: PendingConnection): Promise<boolean> {
    const now = await loadPendingConnection();

    return (
      now?.requestedAt === pending.requestedAt &&
      now.url === pending.url &&
      now.resource === pending.resource
    );
  }

  async function fail(
    pending: PendingConnection,
    error: MemoryConnectError,
  ): Promise<ConnectOutcome> {
    if (!(await stillPending(pending))) {
      return "none";
    }

    await clearPendingConnection();
    deps.update({ memoryConnectError: error });

    return error;
  }

  async function connectNow(interactive: boolean): Promise<ConnectOutcome> {
    const pending = await loadPendingConnection();
    if (!pending) {
      return "none";
    }

    if (!(await hasOriginAccess(pending.url))) {
      return "waiting";
    }

    const { url, resource } = pending;
    if (!resource) {
      deps.update(typedAddressState(url, deps.getState()));
      await clearPendingConnection();

      return "connected";
    }

    const refused = await loadRefusedResource();
    if (refused?.resource === resource && refused.at >= pending.requestedAt) {
      return fail(pending, "refused");
    }

    try {
      if (!(await addressedIdToken(resource, interactive))) {
        return "waiting";
      }
    } catch (error) {
      if (error instanceof ResourceRefusedError) {
        return fail(pending, "refused");
      }

      console.warn("Connecting the self-hosted Memory failed:", error);

      return interactive ? fail(pending, "failed") : "waiting";
    }

    // The person may have chosen something else while a window was open.
    if (!(await stillPending(pending))) {
      return "none";
    }

    // Picking it again is leave to ask for a capture key again.
    await forgetDeclinedKey();
    deps.update(
      selfHostedState({
        url,
        resource,
        name: pending.name,
        deviceSlug: pending.deviceSlug,
        scope: pending.scope,
      }),
    );
    await clearPendingConnection();

    return "connected";
  }

  /**
   * Finish what the popup asked to connect, once the browser has granted its
   * origin. A self-hosted Memory also needs a token addressed to it: silently
   * if possible, else (when `interactive`) in a sign-in window.
   */
  function connectPending(options: {
    interactive: boolean;
  }): Promise<ConnectOutcome> {
    const run = connectQueue.then(() => connectNow(options.interactive));
    connectQueue = run.catch(() => undefined);

    return run;
  }

  /**
   * Drop the Memory in use when a sign-in found Portal would not address it
   * (the sign-in itself went ahead without it).
   */
  async function dropRefusedSelection(): Promise<void> {
    const refused = await loadRefusedResource();
    if (refused && refused.resource === selected()?.resource) {
      await clearRefusedResource();
      await dropSelection("refused");
    }
  }

  /** After an interactive sign-in, a capture key may be asked for again. */
  async function afterSignIn(): Promise<void> {
    await forgetDeclinedKey();
    await dropRefusedSelection();
  }

  /** Signing out drops every credential for the Memory. */
  async function forget(): Promise<void> {
    await clearPendingConnection();
    await clearRefusedResource();
    // After any key request in flight, or it would save its key afterwards.
    await inKeyOrder(async () => {
      await clearCaptureKey();
      deps.update({ captureKeyUrl: null, memoryConnectError: null });
    });
  }

  return {
    serverToken,
    sessionToken,
    ensureCaptureKey,
    noteRejected,
    fallBackToEd25519,
    connectPending,
    dropRefusedSelection,
    afterSignIn,
    forget,
  };
}
