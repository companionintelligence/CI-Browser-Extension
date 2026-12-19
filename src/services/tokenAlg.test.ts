/**
 * @jest-environment node
 */
// Which token signature the extension asks Portal for (ADR 004, decision 6).
import {
  ED25519_ONLY_TTL_MS,
  HEALTH_TIMEOUT_MS,
  healthListsMlDsa,
  isEd25519Only,
  jwtAlg,
  markEd25519Only,
  resetTokenAlgCache,
  tokenAlgFor,
} from "./tokenAlg";

const MEMORY = "https://ci-memory-den.companionintel.com";
const storage: Record<string, unknown> = {};
let healthCalls: string[];

function answerHealth(respond: (signal?: AbortSignal) => Promise<Response>) {
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    healthCalls.push(url);

    return respond(init?.signal ?? undefined);
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  for (const key of Object.keys(storage)) {
    delete storage[key];
  }

  healthCalls = [];
  resetTokenAlgCache();
  (global as { browser?: unknown }).browser = {
    storage: {
      local: {
        get: async (key: string) =>
          key in storage ? { [key]: storage[key] } : {},
        set: async (obj: Record<string, unknown>) => {
          Object.assign(storage, obj);
        },
      },
    },
  };
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("healthListsMlDsa", () => {
  it("is true only for an array that lists ML-DSA-65", () => {
    expect(healthListsMlDsa({ portalTokenAlgs: ["EdDSA", "ML-DSA-65"] })).toBe(
      true,
    );
    expect(healthListsMlDsa({ portalTokenAlgs: ["EdDSA"] })).toBe(false);
    expect(healthListsMlDsa({ portalTokenAlgs: "ML-DSA-65" })).toBe(false);
    expect(healthListsMlDsa({ status: "ok" })).toBe(false);
    expect(healthListsMlDsa(null)).toBe(false);
  });
});

describe("tokenAlgFor", () => {
  it("asks for ML-DSA-65 when the Memory's health lists it", async () => {
    answerHealth(async () =>
      Response.json({ portalTokenAlgs: ["EdDSA", "ML-DSA-65"] }),
    );

    await expect(tokenAlgFor(`${MEMORY}/`)).resolves.toBe("ML-DSA-65");
    expect(healthCalls).toEqual([`${MEMORY}/api/health`]);
  });

  it.each([
    ["the field is missing", async () => Response.json({ status: "ok" })],
    [
      "the field is not an array",
      async () => Response.json({ portalTokenAlgs: "ML-DSA-65" }),
    ],
    ["the health read fails", async () => new Response("", { status: 502 })],
    [
      "the Memory cannot be reached",
      async () => {
        throw new TypeError("Failed to fetch");
      },
    ],
  ])("asks for nothing when %s", async (_, respond) => {
    answerHealth(respond);

    await expect(tokenAlgFor(MEMORY)).resolves.toBeNull();
  });

  it("asks for nothing when the health read times out", async () => {
    jest.useFakeTimers();
    answerHealth(
      (signal) =>
        new Promise((_, reject) => {
          signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );

    const answer = tokenAlgFor(MEMORY);
    await jest.advanceTimersByTimeAsync(HEALTH_TIMEOUT_MS);

    await expect(answer).resolves.toBeNull();
  });

  it("asks for nothing without a Memory, and reads no health", async () => {
    answerHealth(async () => Response.json({ portalTokenAlgs: ["ML-DSA-65"] }));

    await expect(tokenAlgFor("")).resolves.toBeNull();
    expect(healthCalls).toEqual([]);
  });

  it("reads health once per start unless asked fresh (a sign-in)", async () => {
    answerHealth(async () => Response.json({ portalTokenAlgs: ["ML-DSA-65"] }));

    await tokenAlgFor(MEMORY);
    await tokenAlgFor(MEMORY);
    expect(healthCalls).toHaveLength(1);

    await tokenAlgFor(MEMORY, { fresh: true });
    expect(healthCalls).toHaveLength(2);
  });

  it("asks for nothing for 24 hours after a refusal, then asks again", async () => {
    answerHealth(async () => Response.json({ portalTokenAlgs: ["ML-DSA-65"] }));
    const start = Date.now();
    const now = jest.spyOn(Date, "now").mockReturnValue(start);

    await markEd25519Only(MEMORY);
    await expect(isEd25519Only(`${MEMORY}/`)).resolves.toBe(true);
    await expect(tokenAlgFor(MEMORY, { fresh: true })).resolves.toBeNull();
    expect(healthCalls).toEqual([]);

    now.mockReturnValue(start + ED25519_ONLY_TTL_MS + 1);
    await expect(isEd25519Only(MEMORY)).resolves.toBe(false);
    await expect(tokenAlgFor(MEMORY)).resolves.toBe("ML-DSA-65");
  });
});

describe("jwtAlg", () => {
  const b64 = (o: unknown) =>
    Buffer.from(JSON.stringify(o)).toString("base64url");

  it("reads the header alg", () => {
    expect(jwtAlg(`${b64({ alg: "ML-DSA-65" })}.${b64({})}.s`)).toBe(
      "ML-DSA-65",
    );
    expect(jwtAlg(`${b64({ alg: "EdDSA" })}.${b64({})}.s`)).toBe("EdDSA");
  });

  it("is null for anything that is not a JWT", () => {
    expect(jwtAlg("capture-key-1")).toBeNull();
    expect(jwtAlg(null)).toBeNull();
  });
});
