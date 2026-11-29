/**
 * @jest-environment node
 */
// Which credential reaches which Memory, and how a self-hosted one connects.
import { webcrypto } from "node:crypto";

import {
  createMemoryConnection,
  type ConnectionState,
} from "./memoryConnection";
import type { OidcConfig } from "./oidcAuth";
import { savePendingConnection } from "./selfHostedMemory";

if (!(globalThis.crypto && "subtle" in globalThis.crypto)) {
  Object.defineProperty(globalThis, "crypto", {
    value: webcrypto,
    configurable: true,
  });
}

const CONFIG: OidcConfig = {
  issuer: "https://hub.ci.computer/api/auth",
  clientId: "ci-browser-extension",
  scopes: "openid profile email offline_access",
};

const MEMORY = "https://memory.example.com";
const HUB_MEMORY = "https://ci-memory-den.companionintel.com";
const RESOURCE = "urn:ci:device:sh-0d9c1f4e-8a2b-4c7d-9e1f-2a3b4c5d6e7f";
const OTHER_RESOURCE = "urn:ci:device:sh-11111111-2222-3333-4444-555555555555";

const SELECTION = { url: MEMORY, resource: RESOURCE, name: "Home server" };

const jwt = (aud: string | string[]) =>
  `h.${Buffer.from(
    JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString("base64url")}.s`;
const addressed = (resource: string) => jwt(["ci-browser-extension", resource]);
const PLAIN = jwt("ci-browser-extension");

const storage: Record<string, unknown> = {};
let state: ConnectionState & Record<string, unknown>;

/** What the browser and servers do in the test at hand. */
let silentAuthWorks: boolean;
let portalRefuses: boolean;
let keysStatus: number;
let keysBody: object;
let granted: boolean;
let onInteractiveWindow: () => Promise<void>;
let tokenBodies: URLSearchParams[];
let keyRequests: { url: string; init: RequestInit }[];
let launches: boolean[];

function installBrowser({ safari = false } = {}) {
  (global as { browser?: unknown }).browser = {
    runtime: {
      getURL: () =>
        safari ? "safari-web-extension://uuid/" : "chrome-extension://abcd/",
    },
    identity: safari
      ? {}
      : {
          getRedirectURL: () => "https://abcd.chromiumapp.org/",
          launchWebAuthFlow: async ({
            url,
            interactive,
          }: {
            url: string;
            interactive: boolean;
          }) => {
            launches.push(interactive);
            if (!interactive && !silentAuthWorks) {
              throw new Error("interaction_required");
            }

            if (interactive) {
              await onInteractiveWindow();
            }

            const state = new URL(url).searchParams.get("state");

            return `https://abcd.chromiumapp.org/?code=C1&state=${state}`;
          },
        },
    permissions: { contains: async () => granted },
    storage: {
      local: {
        get: async (keys: string | string[]) =>
          Object.fromEntries(
            [keys]
              .flat()
              .filter((k) => k in storage)
              .map((k) => [k, storage[k]]),
          ),
        set: async (obj: Record<string, unknown>) => {
          Object.assign(storage, obj);
        },
        remove: async (keys: string | string[]) => {
          for (const key of [keys].flat()) {
            delete storage[key];
          }
        },
      },
    },
  };
}

function installServers() {
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/.well-known/")) {
      return Response.json({
        authorization_endpoint: `${CONFIG.issuer}/oauth2/authorize`,
        token_endpoint: `${CONFIG.issuer}/oauth2/token`,
      });
    }

    if (url.endsWith("/oauth2/token")) {
      const body = new URLSearchParams(String(init?.body));
      tokenBodies.push(body);
      const resource = body.get("resource");
      if (resource && portalRefuses) {
        return Response.json({ error: "invalid_target" }, { status: 400 });
      }

      return Response.json({
        access_token: "access",
        refresh_token: "refresh",
        expires_in: 3600,
        id_token: resource ? addressed(resource) : PLAIN,
      });
    }

    if (url.endsWith("/api/keys")) {
      keyRequests.push({ url, init: init! });

      return Response.json(keysBody, { status: keysStatus });
    }

    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

function signedInWith(idToken: string) {
  storage.oidcTokens = {
    access_token: "access",
    refresh_token: "refresh",
    expires_at: Date.now() + 3_600_000,
    id_token: idToken,
  };
}

function useSelfHosted() {
  state = { ...state, serverURL: MEMORY, selfHostedMemory: SELECTION };
}

const connection = () =>
  createMemoryConnection({
    getState: () => state,
    update: (patch) => {
      state = { ...state, ...patch };
    },
    config: () => CONFIG,
    keyName: () => "Companion browser extension · Chrome on macOS",
  });

beforeEach(() => {
  for (const key of Object.keys(storage)) {
    delete storage[key];
  }

  state = {
    serverURL: "",
    serverURLSource: null,
    selfHostedMemory: null,
    accessToken: null,
    captureKeyUrl: null,
  };
  silentAuthWorks = true;
  portalRefuses = false;
  keysStatus = 201;
  keysBody = { key: "capture-key-1", scopes: ["capture"] };
  granted = true;
  onInteractiveWindow = async () => undefined;
  tokenBodies = [];
  keyRequests = [];
  launches = [];
  installBrowser();
  installServers();
  signedInWith(PLAIN);
});

describe("connecting a picked self-hosted Memory", () => {
  const pick = () =>
    savePendingConnection({
      url: MEMORY,
      resource: RESOURCE,
      name: "Home server",
    });

  it("addresses the session to it silently, then uses it", async () => {
    await pick();

    await expect(
      connection().connectPending({ interactive: true }),
    ).resolves.toBe("connected");

    expect(tokenBodies[0].get("resource")).toBe(RESOURCE);
    expect(launches).toEqual([false]);
    expect(state.serverURL).toBe(MEMORY);
    expect(state.serverURLSource).toBe("manual");
    expect(state.selfHostedMemory).toMatchObject(SELECTION);
    expect(storage.pendingMemoryConnection).toBeUndefined();
  });

  it("waits until the browser has granted its origin", async () => {
    granted = false;
    await pick();

    await expect(
      connection().connectPending({ interactive: true }),
    ).resolves.toBe("waiting");
    expect(tokenBodies).toEqual([]);
    expect(state.serverURL).toBe("");
  });

  it("opens a sign-in window only right after the person acted", async () => {
    silentAuthWorks = false;
    await pick();
    const memory = connection();

    await expect(memory.connectPending({ interactive: false })).resolves.toBe(
      "waiting",
    );
    expect(launches).toEqual([false]);

    await expect(memory.connectPending({ interactive: true })).resolves.toBe(
      "connected",
    );
    expect(launches).toEqual([false, false, true]);
    expect(tokenBodies[0].get("resource")).toBe(RESOURCE);
  });

  it("reports a refusal, and leaves the Memory in use alone", async () => {
    portalRefuses = true;
    state = { ...state, serverURL: HUB_MEMORY };
    await pick();

    await expect(
      connection().connectPending({ interactive: true }),
    ).resolves.toBe("refused");
    expect(state.serverURL).toBe(HUB_MEMORY);
    expect(state.memoryConnectError).toBe("refused");
    expect(storage.pendingMemoryConnection).toBeUndefined();
    // Silent refusal is final: no window is opened for it.
    expect(launches).toEqual([false]);
  });

  it("drops a pick the person replaced while a window was open", async () => {
    silentAuthWorks = false;
    onInteractiveWindow = async () => {
      delete storage.pendingMemoryConnection;
    };

    await pick();

    await expect(
      connection().connectPending({ interactive: true }),
    ).resolves.toBe("none");
    expect(state.serverURL).toBe("");
  });

  it("leaves Safari's sign-in to the popup's tab, then finishes", async () => {
    installBrowser({ safari: true });
    await pick();
    const memory = connection();

    await expect(memory.connectPending({ interactive: true })).resolves.toBe(
      "waiting",
    );

    signedInWith(addressed(RESOURCE));
    await expect(memory.connectPending({ interactive: false })).resolves.toBe(
      "connected",
    );
    expect(state.serverURL).toBe(MEMORY);
  });

  it("saves a typed address without any sign-in", async () => {
    await savePendingConnection({ url: "https://typed.example.com" });

    await expect(
      connection().connectPending({ interactive: true }),
    ).resolves.toBe("connected");
    expect(state.serverURL).toBe("https://typed.example.com");
    expect(state.selfHostedMemory).toBeNull();
    expect(tokenBodies).toEqual([]);
  });
});

describe("which token reaches which Memory", () => {
  it("sends a self-hosted Memory only a token addressed to it", async () => {
    useSelfHosted();
    signedInWith(PLAIN);
    const memory = connection();

    await expect(memory.serverToken(MEMORY)).resolves.toBeNull();

    signedInWith(addressed(OTHER_RESOURCE));
    await expect(memory.serverToken(MEMORY)).resolves.toBeNull();

    signedInWith(addressed(RESOURCE));
    await expect(memory.serverToken(MEMORY)).resolves.toBe(addressed(RESOURCE));
  });

  it("never sends a self-hosted Memory's token or key anywhere else", async () => {
    useSelfHosted();
    signedInWith(addressed(RESOURCE));
    storage.memoryCaptureKey = { ...SELECTION, key: "capture-key-1" };
    const memory = connection();

    await expect(memory.serverToken(MEMORY)).resolves.toBe("capture-key-1");
    // A capture racing a switch asks for the old address: nothing.
    await expect(memory.serverToken(HUB_MEMORY)).resolves.toBeNull();

    // Switched to a Hub Memory: neither the key nor the addressed token.
    state = { ...state, serverURL: HUB_MEMORY, selfHostedMemory: null };
    await expect(memory.serverToken(HUB_MEMORY)).resolves.toBeNull();
    state = { ...state, accessToken: addressed(RESOURCE) };
    delete storage.oidcTokens;
    await expect(memory.serverToken(HUB_MEMORY)).resolves.toBeNull();
  });

  it("ignores a key minted for another registration of the same address", async () => {
    useSelfHosted();
    signedInWith(addressed(RESOURCE));
    storage.memoryCaptureKey = {
      url: MEMORY,
      resource: OTHER_RESOURCE,
      key: "stale",
    };

    await expect(connection().serverToken(MEMORY)).resolves.toBe(
      addressed(RESOURCE),
    );
  });

  it("still reports a session while no Memory is configured", async () => {
    // Safari: signed in to a picked Memory, not yet committed. Captures are
    // queued (nothing can be sent without an address), not dropped.
    signedInWith(addressed(RESOURCE));

    await expect(connection().serverToken("")).resolves.toBe(
      addressed(RESOURCE),
    );
  });

  it("gives Hub and typed Memories the portal id_token, as before", async () => {
    state = { ...state, serverURL: HUB_MEMORY };

    await expect(connection().serverToken(HUB_MEMORY)).resolves.toBe(PLAIN);
    expect(tokenBodies).toEqual([]);
  });
});

describe("capture key", () => {
  beforeEach(() => {
    useSelfHosted();
    signedInWith(addressed(RESOURCE));
  });

  it("mints a capture-only key with the addressed token, and keeps it", async () => {
    const memory = connection();

    await memory.ensureCaptureKey();
    await memory.ensureCaptureKey();

    expect(keyRequests).toHaveLength(1);
    expect(keyRequests[0].url).toBe(`${MEMORY}/api/keys`);
    expect(keyRequests[0].init).toMatchObject({
      method: "POST",
      credentials: "omit",
      redirect: "error",
      headers: { Authorization: `Bearer ${addressed(RESOURCE)}` },
    });
    expect(JSON.parse(String(keyRequests[0].init.body))).toEqual({
      name: "Companion browser extension · Chrome on macOS",
      scopes: ["capture"],
      sign_in: true,
    });
    expect(state.captureKeyUrl).toBe(MEMORY);
    await expect(memory.serverToken(MEMORY)).resolves.toBe("capture-key-1");
  });

  it("asks once when the Memory will not mint one", async () => {
    keysStatus = 403;
    keysBody = { message: "This Companion sign-in cannot manage keys" };
    const memory = connection();

    await memory.ensureCaptureKey();
    await memory.ensureCaptureKey();

    expect(keyRequests).toHaveLength(1);
    expect(state.captureKeyUrl).toBeNull();
    await expect(memory.serverToken(MEMORY)).resolves.toBe(addressed(RESOURCE));
  });

  it("asks again after a server error", async () => {
    keysStatus = 502;
    const memory = connection();

    await memory.ensureCaptureKey();
    await memory.ensureCaptureKey();

    expect(keyRequests).toHaveLength(2);
  });

  it("will not hold a key broader than capture", async () => {
    keysBody = { key: "full", scopes: [] };

    await connection().ensureCaptureKey();

    expect(JSON.stringify(storage)).not.toContain('"full"');
    expect(state.captureKeyUrl).toBeNull();
  });

  it("does not mint with a token that is not addressed to it", async () => {
    signedInWith(PLAIN);

    await connection().ensureCaptureKey();

    expect(keyRequests).toEqual([]);
  });

  it("drops the key once another Memory is in use", async () => {
    const memory = connection();
    await memory.ensureCaptureKey();

    state = { ...state, serverURL: HUB_MEMORY, selfHostedMemory: null };
    await memory.ensureCaptureKey();

    expect(storage.memoryCaptureKey).toBeUndefined();
    expect(state.captureKeyUrl).toBeNull();
  });

  it("does not replace a key the Memory refused until the next sign-in", async () => {
    const memory = connection();
    await memory.ensureCaptureKey();

    await memory.noteRejected(MEMORY, "capture-key-1");
    await memory.ensureCaptureKey();
    expect(keyRequests).toHaveLength(1);
    await expect(memory.serverToken(MEMORY)).resolves.toBe(addressed(RESOURCE));

    keysBody = { key: "capture-key-2", scopes: ["capture"] };
    await memory.afterSignIn();
    await memory.ensureCaptureKey();
    await expect(memory.serverToken(MEMORY)).resolves.toBe("capture-key-2");
  });

  it("is not saved by a request still in flight at sign-out", async () => {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    const servers = global.fetch;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/api/keys")) {
        await held;
      }

      return servers(url, init);
    }) as typeof fetch;
    const memory = connection();

    const minting = memory.ensureCaptureKey();
    const signingOut = memory.forget();
    answer();
    await Promise.all([minting, signingOut]);

    expect(storage.memoryCaptureKey).toBeUndefined();
    expect(state.captureKeyUrl).toBeNull();
  });

  it("is deleted on sign-out", async () => {
    const memory = connection();
    await memory.ensureCaptureKey();

    await memory.forget();

    expect(storage.memoryCaptureKey).toBeUndefined();
    expect(state.captureKeyUrl).toBeNull();
  });
});

describe("renewing the session", () => {
  it("keeps addressing the self-hosted Memory on silent renewals", async () => {
    useSelfHosted();
    // A refresh grant leaves no id_token behind.
    signedInWith(PLAIN);

    await expect(connection().sessionToken()).resolves.toBe(
      addressed(RESOURCE),
    );
    expect(tokenBodies[0].get("resource")).toBe(RESOURCE);
  });

  it("drops a Memory Portal no longer addresses, and renews plain", async () => {
    useSelfHosted();
    signedInWith(PLAIN);
    portalRefuses = true;

    await expect(connection().sessionToken()).resolves.toBe(PLAIN);
    expect(state.serverURL).toBe("");
    // So discovery asks, instead of picking another Memory for them.
    expect(state.serverURLSource).toBe("manual");
    expect(state.selfHostedMemory).toBeNull();
    expect(state.memoryConnectError).toBe("refused");
  });

  it("drops it when an interactive sign-in found it refused", async () => {
    useSelfHosted();
    storage.oidcRefusedResource = { resource: RESOURCE, at: Date.now() };

    await connection().afterSignIn();

    expect(state.selfHostedMemory).toBeNull();
    expect(state.serverURL).toBe("");
  });

  it("renews plain for a Hub Memory, with no resource", async () => {
    state = { ...state, serverURL: HUB_MEMORY };
    // Left over from a self-hosted Memory used before.
    signedInWith(addressed(RESOURCE));

    await expect(connection().sessionToken()).resolves.toBe(PLAIN);
    expect(tokenBodies[0].has("resource")).toBe(false);
  });
});
