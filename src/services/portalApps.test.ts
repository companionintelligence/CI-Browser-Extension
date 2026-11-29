import {
  decideDiscovery,
  fetchPortalApps,
  meAppsUrl,
  memoryAppsFrom,
  MEMORY_APP_SLUG,
  type PortalApp,
} from "./portalApps";

const SH_RESOURCE = "urn:ci:device:sh-0d9c1f4e-8a2b-4c7d-9e1f-2a3b4c5d6e7f";

function selfHosted(url: string, extra: Partial<PortalApp> = {}): PortalApp {
  return {
    slug: MEMORY_APP_SLUG,
    url,
    deviceName: "Home server",
    deviceSlug: "home-server",
    resource: SH_RESOURCE,
    source: "self-hosted",
    scope: "network",
    ...extra,
  };
}

const hub = (url: string, extra: Partial<PortalApp> = {}): PortalApp => ({
  slug: MEMORY_APP_SLUG,
  url,
  deviceName: "Den",
  // Portal sends a resource for Hub Memories too; the extension ignores it.
  resource: "urn:ci:device:3f2b9c1e-7a4d",
  ...extra,
});

function jsonResponse(status: number, body?: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

describe("portalApps", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    delete (global as { fetch?: unknown }).fetch;
  });

  describe("meAppsUrl", () => {
    it("builds the endpoint URL and strips trailing slashes", () => {
      expect(meAppsUrl("https://hub.ci.computer", "ci-memory")).toBe(
        "https://hub.ci.computer/api/users/me/apps?slug=ci-memory&include=self-hosted",
      );
      expect(meAppsUrl("https://hub.ci.computer///", "ci-memory")).toBe(
        "https://hub.ci.computer/api/users/me/apps?slug=ci-memory&include=self-hosted",
      );
    });
  });

  describe("fetchPortalApps", () => {
    it("returns ok with the apps list and sends the Bearer token", async () => {
      const fetchMock = jest.fn().mockResolvedValue(
        jsonResponse(200, {
          apps: [{ slug: "ci-memory", url: "https://mem.example.com" }],
        }),
      );
      (global as { fetch?: unknown }).fetch = fetchMock;

      const result = await fetchPortalApps("https://hub.ci.computer", "tok-1");

      expect(result).toEqual({
        status: "ok",
        apps: [{ slug: "ci-memory", url: "https://mem.example.com" }],
      });
      expect(fetchMock).toHaveBeenCalledWith(
        // Self-hosted Memories are only listed when asked for.
        "https://hub.ci.computer/api/users/me/apps?slug=ci-memory&include=self-hosted",
        expect.objectContaining({
          headers: { Authorization: "Bearer tok-1" },
        }),
      );
    });

    it("returns ok with empty apps for a malformed body", async () => {
      (global as { fetch?: unknown }).fetch = jest
        .fn()
        .mockResolvedValue(jsonResponse(200, { nope: true }));

      const result = await fetchPortalApps("https://hub.ci.computer", "t");

      expect(result).toEqual({ status: "ok", apps: [] });
    });

    it("maps 404 to unsupported (older portal)", async () => {
      (global as { fetch?: unknown }).fetch = jest
        .fn()
        .mockResolvedValue(jsonResponse(404));

      const result = await fetchPortalApps("https://hub.ci.computer", "t");

      expect(result).toEqual({ status: "unsupported" });
    });

    it("maps 401 to unauthorized", async () => {
      (global as { fetch?: unknown }).fetch = jest
        .fn()
        .mockResolvedValue(jsonResponse(401));

      const result = await fetchPortalApps("https://hub.ci.computer", "t");

      expect(result).toEqual({ status: "unauthorized" });
    });

    it("maps other HTTP failures to error", async () => {
      (global as { fetch?: unknown }).fetch = jest
        .fn()
        .mockResolvedValue(jsonResponse(500));

      const result = await fetchPortalApps("https://hub.ci.computer", "t");

      expect(result).toEqual({ status: "error", error: "HTTP 500" });
    });

    it("maps network failures to error", async () => {
      (global as { fetch?: unknown }).fetch = jest
        .fn()
        .mockRejectedValue(new Error("network down"));

      const result = await fetchPortalApps("https://hub.ci.computer", "t");

      expect(result).toEqual({ status: "error", error: "network down" });
    });
  });

  describe("memoryAppsFrom", () => {
    it("returns an empty list when the Portal returned no apps", () => {
      expect(memoryAppsFrom([])).toEqual([]);
    });

    it("keeps renamed instances the Portal matched by canonical name", () => {
      // Portal filters by ?slug=ci-memory (slug OR canonical name), so a
      // returned app may carry a user-chosen slug like ci-memory2.
      const apps = memoryAppsFrom([
        { slug: "ci-memory2", url: "https://mem2.example.com" },
      ]);

      expect(apps.map((app) => app.url)).toEqual(["https://mem2.example.com"]);
    });

    it("returns memory apps with normalized URLs, keeping device identity", () => {
      expect(
        memoryAppsFrom([
          {
            slug: MEMORY_APP_SLUG,
            url: "https://mem.example.com/",
            deviceName: "Den",
            deviceSlug: "disc-one",
          },
        ]),
      ).toEqual([
        {
          slug: MEMORY_APP_SLUG,
          url: "https://mem.example.com",
          deviceName: "Den",
          deviceSlug: "disc-one",
        },
      ]);
    });

    it("keeps one entry per device, deduplicated by URL", () => {
      const apps = memoryAppsFrom([
        { slug: MEMORY_APP_SLUG, url: "https://one.example.com" },
        { slug: MEMORY_APP_SLUG, url: "https://two.example.com" },
        { slug: MEMORY_APP_SLUG, url: "https://one.example.com/" },
      ]);

      expect(apps.map((app) => app.url)).toEqual([
        "https://one.example.com",
        "https://two.example.com",
      ]);
    });
  });

  describe("self-hosted entries", () => {
    it("passes Hub entries through unchanged, with or without the new fields", () => {
      const plain = {
        slug: MEMORY_APP_SLUG,
        url: "https://mem.example.com",
        deviceName: "Den",
        deviceSlug: "disc-one",
      };

      expect(memoryAppsFrom([plain])).toEqual([plain]);
      // Rules for self-hosted addresses never apply to Hub entries: Portal
      // issues those on its own domains, and a dev Hub may serve plain http.
      expect(
        memoryAppsFrom([
          hub("https://ci-memory-den.companionintel.com"),
          hub("http://ci-server.localhost"),
        ]).map((app) => app.url),
      ).toEqual([
        "https://ci-memory-den.companionintel.com",
        "http://ci-server.localhost",
      ]);
    });

    it("keeps a valid self-hosted entry as its origin, with the scope re-derived", () => {
      expect(
        memoryAppsFrom([
          selfHosted("http://127.0.0.1:3000/", { scope: "network" }),
        ]),
      ).toEqual([
        selfHosted("http://127.0.0.1:3000", { scope: "this-computer" }),
      ]);
    });

    it("drops entries that break the address rules or cannot be addressed", () => {
      expect(
        memoryAppsFrom(
          [
            selfHosted("http://memory.example.com"),
            selfHosted("https://192.168.1.10"),
            selfHosted("https://memory.example.com/path"),
            selfHosted("https://memory-den.companionintel.com"),
            selfHosted("https://portal.example.org"),
            selfHosted("https://a.example.com", { resource: undefined }),
            selfHosted("https://b.example.com", {
              resource: "urn:ci:device:3f2b9c1e-7a4d",
            }),
          ],
          "https://portal.example.org",
        ),
      ).toEqual([]);
    });

    it("lets a Hub entry win an address both list", () => {
      const apps = memoryAppsFrom([
        hub("https://memory.example.com"),
        selfHosted("https://memory.example.com"),
      ]);

      expect(apps).toHaveLength(1);
      expect(apps[0].source).toBeUndefined();
    });
  });

  describe("decideDiscovery", () => {
    const none = { serverURL: "", serverURLSource: null, force: false };

    it("never adopts a self-hosted Memory, even the only one", () => {
      const apps = [selfHosted("https://memory.example.com")];

      expect(decideDiscovery(apps, none)).toEqual({ action: "offer", apps });
    });

    it("never keeps an auto address only a self-hosted entry now lists", () => {
      const apps = [selfHosted("https://memory.example.com")];

      expect(
        decideDiscovery(apps, {
          serverURL: "https://memory.example.com",
          serverURLSource: "auto",
          force: false,
        }),
      ).toEqual({ action: "offer", apps });
    });

    it("still adopts the single Hub Memory beside self-hosted ones", () => {
      const den = hub("https://den.example.com");
      const apps = [den, selfHosted("https://memory.example.com")];

      expect(decideDiscovery(apps, none)).toEqual({
        action: "adopt",
        app: den,
      });
    });

    it("offers every Memory when there are several Hub ones", () => {
      const apps = [
        hub("https://one.example.com"),
        hub("https://two.example.com"),
        selfHosted("https://memory.example.com"),
      ];

      expect(decideDiscovery(apps, none)).toEqual({ action: "offer", apps });
    });

    it("asks again when the person's own choice went away", () => {
      const apps = [hub("https://den.example.com")];

      // A lone Hub Memory is not picked for them after a self-hosted choice.
      expect(
        decideDiscovery(apps, {
          serverURL: "",
          serverURLSource: "manual",
          force: false,
        }),
      ).toEqual({ action: "offer", apps });
    });

    it("behaves as before for Hub Memories", () => {
      const apps = [hub("https://den.example.com")];

      expect(decideDiscovery([], none)).toEqual({ action: "none" });
      expect(decideDiscovery(apps, { ...none, force: true })).toEqual({
        action: "offer",
        apps,
      });
      expect(
        decideDiscovery(apps, {
          serverURL: "https://typed.example.com",
          serverURLSource: "manual",
          force: false,
        }),
      ).toEqual({ action: "keep-manual" });
      expect(
        decideDiscovery(apps, {
          serverURL: "https://den.example.com",
          serverURLSource: "auto",
          force: false,
        }),
      ).toEqual({ action: "keep-auto" });
      expect(
        decideDiscovery(apps, {
          serverURL: "https://gone.example.com",
          serverURLSource: "auto",
          force: false,
        }),
      ).toEqual({ action: "adopt", app: apps[0] });
    });
  });
});
