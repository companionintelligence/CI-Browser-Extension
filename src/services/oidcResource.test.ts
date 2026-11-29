/**
 * @jest-environment node
 */
// `resource` (RFC 8707) at the code exchange: how an id_token gets addressed to
// a self-hosted Memory. Node's environment for a working WebCrypto.
import { webcrypto } from "node:crypto";

import {
  exchangeFromCallbackPage,
  extensionOidcCallbackUri,
  isAddressedTo,
  loadRefusedResource,
  loadTokens,
  prepareAuthorizeRequest,
  refresh,
  ResourceRefusedError,
  savePendingAuth,
  signIn,
  signInSilently,
  tokenAudiences,
  type OidcConfig,
} from "./oidcAuth";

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

const RESOURCE = "urn:ci:device:sh-0d9c1f4e-8a2b-4c7d-9e1f-2a3b4c5d6e7f";

const jwt = (payload: object) =>
  `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;

const store: Record<string, unknown> = {};
const authorizeUrls: URL[] = [];
const tokenBodies: URLSearchParams[] = [];

/** Chrome-like: launchWebAuthFlow redirects straight back with a code. */
function installBrowser({ safari = false } = {}) {
  (global as { browser?: unknown }).browser = {
    runtime: {
      getURL: jest.fn(() =>
        safari ? "safari-web-extension://uuid/" : "chrome-extension://abcd/",
      ),
    },
    identity: safari
      ? {}
      : {
          getRedirectURL: () => "https://abcd.chromiumapp.org/",
          launchWebAuthFlow: jest.fn(async ({ url }: { url: string }) => {
            const authorize = new URL(url);
            authorizeUrls.push(authorize);

            return `https://abcd.chromiumapp.org/?code=C1&state=${authorize.searchParams.get("state")}`;
          }),
        },
    storage: {
      local: {
        get: jest.fn(async (k: string) =>
          k in store ? { [k]: store[k] } : {},
        ),
        set: jest.fn(async (obj: Record<string, unknown>) => {
          Object.assign(store, obj);
        }),
        remove: jest.fn(async (k: string | string[]) => {
          for (const key of Array.isArray(k) ? k : [k]) {
            delete store[key];
          }
        }),
      },
    },
  };
}

/** A Portal whose token endpoint addresses (or refuses to address) `resource`. */
function installPortal({ refuses = false } = {}) {
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/.well-known/openid-configuration")) {
      return Response.json({
        authorization_endpoint: `${CONFIG.issuer}/oauth2/authorize`,
        token_endpoint: `${CONFIG.issuer}/oauth2/token`,
      });
    }

    const body = new URLSearchParams(String(init?.body));
    tokenBodies.push(body);
    const resource = body.get("resource");
    if (resource && refuses) {
      return Response.json(
        { error: "invalid_target", error_description: "Not yours" },
        { status: 400 },
      );
    }

    return Response.json({
      access_token: "access",
      refresh_token: "refresh",
      expires_in: 3600,
      id_token:
        body.get("grant_type") === "refresh_token"
          ? undefined
          : jwt({
              aud: resource
                ? ["ci-browser-extension", resource]
                : "ci-browser-extension",
            }),
    });
  }) as typeof fetch;
}

beforeEach(() => {
  for (const key of Object.keys(store)) {
    delete store[key];
  }

  authorizeUrls.length = 0;
  tokenBodies.length = 0;
  installBrowser();
  installPortal();
});

describe("resource at the code exchange", () => {
  it("sends it on a silent renewal, not on the authorize request", async () => {
    const tokens = await signInSilently(CONFIG, { resource: RESOURCE });

    expect(tokenBodies.map((body) => body.get("resource"))).toEqual([RESOURCE]);
    expect(authorizeUrls[0].searchParams.has("resource")).toBe(false);
    expect(authorizeUrls[0].searchParams.has("prompt")).toBe(false);
    expect(isAddressedTo(tokens?.id_token, RESOURCE)).toBe(true);
  });

  it("sends it on an interactive sign-in without the account picker", async () => {
    await signIn(CONFIG, { resource: RESOURCE, selectAccount: false });

    expect(tokenBodies[0].get("resource")).toBe(RESOURCE);
    expect(authorizeUrls[0].searchParams.has("prompt")).toBe(false);
  });

  it("sends none for an ordinary sign-in", async () => {
    await signIn(CONFIG);

    expect(tokenBodies[0].has("resource")).toBe(false);
    expect(authorizeUrls[0].searchParams.get("prompt")).toBe("select_account");
  });

  it("never sends it on a refresh grant", async () => {
    await signInSilently(CONFIG, { resource: RESOURCE });
    await refresh(CONFIG);

    expect(tokenBodies[1].get("grant_type")).toBe("refresh_token");
    expect(tokenBodies[1].has("resource")).toBe(false);
  });

  it("is carried by the Safari callback page's exchange", async () => {
    installBrowser({ safari: true });
    const prepared = await prepareAuthorizeRequest(CONFIG, {
      resource: RESOURCE,
    });
    await savePendingAuth(prepared);

    await exchangeFromCallbackPage(
      `${extensionOidcCallbackUri(CONFIG.issuer)}?code=C1&state=${prepared.state}`,
    );

    expect(tokenBodies[0].get("resource")).toBe(RESOURCE);
  });

  it("says so when Portal refuses it, and keeps the session it had", async () => {
    installPortal({ refuses: true });
    store.oidcTokens = { access_token: "old", expires_at: 0 };

    await expect(
      signInSilently(CONFIG, { resource: RESOURCE }),
    ).rejects.toBeInstanceOf(ResourceRefusedError);
    expect((await loadTokens())?.access_token).toBe("old");
  });

  it("signs in without it, on the same code, when it is optional", async () => {
    installPortal({ refuses: true });

    await signIn(CONFIG, { resource: RESOURCE, resourceOptional: true });

    expect(tokenBodies.map((b) => [b.get("code"), b.get("resource")])).toEqual([
      ["C1", RESOURCE],
      ["C1", null],
    ]);
    expect((await loadTokens())?.access_token).toBe("access");
    expect((await loadRefusedResource())?.resource).toBe(RESOURCE);

    // A later addressed exchange makes the refusal history.
    installPortal();
    await signInSilently(CONFIG, { resource: RESOURCE });
    expect(await loadRefusedResource()).toBeNull();
  });
});

describe("token audiences", () => {
  it("reads a string or array aud, and nothing from anything else", () => {
    expect(tokenAudiences(jwt({ aud: "a" }))).toEqual(["a"]);
    expect(tokenAudiences(jwt({ aud: ["a", RESOURCE] }))).toEqual([
      "a",
      RESOURCE,
    ]);
    expect(tokenAudiences("opaque-key-0123")).toEqual([]);
    expect(isAddressedTo(null, RESOURCE)).toBe(false);
    expect(isAddressedTo(jwt({ aud: "a" }), RESOURCE)).toBe(false);
  });
});
