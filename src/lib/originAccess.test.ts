import { hasOriginAccess, requestOriginAccess } from "./originAccess";

const request = jest.fn();
const contains = jest.fn();

beforeEach(() => {
  request.mockReset().mockResolvedValue(true);
  contains.mockReset().mockResolvedValue(true);
  (globalThis as { browser?: unknown }).browser = {
    permissions: { request, contains },
  };
});

describe("requestOriginAccess", () => {
  it("asks for the address's origin at once, inside the caller's gesture", async () => {
    const pending = requestOriginAccess("https://memory.example.com:8443");

    // Before any await: Firefox refuses a request made after one.
    expect(request).toHaveBeenCalledWith({
      origins: ["https://memory.example.com/*"],
    });
    await expect(pending).resolves.toBe(true);
  });

  it("resolves false when the person denies it", async () => {
    request.mockResolvedValue(false);

    await expect(
      requestOriginAccess("https://memory.example.com"),
    ).resolves.toBe(false);
  });

  it("resolves false when the browser rejects or throws", async () => {
    request.mockRejectedValueOnce(new Error("no user gesture"));
    await expect(
      requestOriginAccess("https://memory.example.com"),
    ).resolves.toBe(false);

    request.mockImplementationOnce(() => {
      throw new Error("invalid pattern");
    });
    await expect(
      requestOriginAccess("https://memory.example.com"),
    ).resolves.toBe(false);
  });

  it("does not ask for what no optional permission covers", async () => {
    await expect(
      requestOriginAccess("http://ci-server.localhost"),
    ).resolves.toBe(true);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("hasOriginAccess", () => {
  it("checks the granted origin", async () => {
    contains.mockResolvedValue(false);

    await expect(hasOriginAccess("http://localhost:3000")).resolves.toBe(false);
    expect(contains).toHaveBeenCalledWith({ origins: ["http://localhost/*"] });
  });

  it("is true where there is no permissions API", async () => {
    (globalThis as { browser?: unknown }).browser = {};

    await expect(hasOriginAccess("https://memory.example.com")).resolves.toBe(
      true,
    );
  });
});
