import {
  checkSelfHostedUrl,
  checkTypedAddress,
  OPTIONAL_MEMORY_ORIGINS,
  originPattern,
} from "./memoryAddress";

describe("checkSelfHostedUrl", () => {
  it.each([
    ["https://memory.example.com", "https://memory.example.com", "network"],
    ["https://Memory.Example.COM/", "https://memory.example.com", "network"],
    [
      "https://memory.example.com:8443",
      "https://memory.example.com:8443",
      "network",
    ],
    ["https://box.tail1234.ts.net", "https://box.tail1234.ts.net", "network"],
    ["http://127.0.0.1:3000", "http://127.0.0.1:3000", "this-computer"],
    ["http://localhost:3000/", "http://localhost:3000", "this-computer"],
    ["http://[::1]:3000", "http://[::1]:3000", "this-computer"],
    ["https://localhost:8443", "https://localhost:8443", "this-computer"],
    ["https://127.0.0.1", "https://127.0.0.1", "this-computer"],
  ])("accepts %s as an origin", (input, url, scope) => {
    expect(checkSelfHostedUrl(input)).toEqual({ url, scope });
  });

  it.each([
    // plain http anywhere but this computer
    "http://memory.example.com",
    "http://192.168.1.20:3000",
    "http://box.localhost:3000",
    // IP literals other than loopback
    "https://192.168.1.20",
    "https://10.0.0.5:8443",
    "https://[2001:db8::1]",
    "https://[::ffff:127.0.0.1]",
    // anything more than an origin
    "https://memory.example.com/memory",
    "https://memory.example.com?x=1",
    "https://memory.example.com?",
    "https://memory.example.com#top",
    "https://user:secret@memory.example.com",
    "https://memory.example.com.",
    // other schemes, and non-addresses
    "ftp://memory.example.com",
    "chrome-extension://abcd",
    "memory.example.com",
    "",
    // Portal's own hosts and the addresses it issues
    "https://hub.ci.computer",
    "https://hub.companionintelligence.com",
    "https://memory-den-acme.companionintel.com",
    "https://x.ci.computer",
    "https://memory.ci.localhost",
  ])("refuses %s", (input) => {
    expect(checkSelfHostedUrl(input)).toBeNull();
  });

  it("refuses the configured Portal's host, and its origin on loopback", () => {
    expect(
      checkSelfHostedUrl(
        "https://portal.example.org",
        "https://portal.example.org",
      ),
    ).toBeNull();
    expect(
      checkSelfHostedUrl("http://localhost:8787", "http://localhost:8787"),
    ).toBeNull();
    // Another port on a developer's loopback is a different service.
    expect(
      checkSelfHostedUrl("http://localhost:3000", "http://localhost:8787"),
    ).not.toBeNull();
  });

  it("refuses values that are not strings", () => {
    expect(checkSelfHostedUrl(undefined)).toBeNull();
    expect(checkSelfHostedUrl(42)).toBeNull();
  });
});

describe("checkTypedAddress", () => {
  it.each([
    ["memory.example.com", "https://memory.example.com"],
    ["https://memory.example.com/", "https://memory.example.com"],
    // A path stays: a Memory may sit behind a path prefix.
    ["https://example.com/memory", "https://example.com/memory"],
    ["https://192.168.1.20:8443", "https://192.168.1.20:8443"],
    ["http://localhost:3000", "http://localhost:3000"],
    ["http://127.0.0.1:3000", "http://127.0.0.1:3000"],
    ["http://[::1]:3000", "http://[::1]:3000"],
    ["http://ci-server.localhost", "http://ci-server.localhost"],
  ])("accepts %s", (input, expected) => {
    expect(checkTypedAddress(input)).toBe(expected);
  });

  it.each([
    "",
    "   ",
    "http://memory.example.com",
    "http://192.168.1.20:3000",
    "ftp://memory.example.com",
    "https://user@memory.example.com",
    "https://memory.example.com/?token=1",
    "https://memory.example.com/#x",
    "https://",
  ])("refuses %j", (input) => {
    expect(checkTypedAddress(input)).toBeNull();
  });
});

describe("originPattern", () => {
  it("drops the port and path", () => {
    expect(originPattern("https://memory.example.com:8443/x")).toBe(
      "https://memory.example.com/*",
    );
    expect(originPattern("http://127.0.0.1:3000")).toBe("http://127.0.0.1/*");
    expect(originPattern("http://[::1]:3000")).toBe("http://[::1]/*");
  });

  it("is null for what no optional permission covers", () => {
    expect(originPattern("http://ci-server.localhost")).toBeNull();
    expect(originPattern("http://192.168.1.20")).toBeNull();
    expect(originPattern("not a url")).toBeNull();
  });

  it("only produces patterns the manifest can grant", () => {
    const grants = (pattern: string) =>
      OPTIONAL_MEMORY_ORIGINS.includes(pattern) ||
      (pattern.startsWith("https://") &&
        OPTIONAL_MEMORY_ORIGINS.includes("https://*/*"));

    for (const address of [
      "https://memory.example.com",
      "http://localhost:1",
      "http://127.0.0.1:1",
      "http://[::1]:1",
    ]) {
      expect(grants(originPattern(address)!)).toBe(true);
    }
  });
});
