/**
 * Self-hosted Memories in the popup: how they are labelled, that the browser is
 * asked for their origin from inside the click, and that Hub picks and typed
 * addresses behave as the rules say. Real screens, real store, stubbed
 * extension APIs.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import type { ReactElement } from "react";
import ciStateReducer from "@/store/ciStateSlice";
import type { PortalApp } from "@/services/portalApps";
import { copy } from "../copy";
import { RouterProvider } from "../routes";
import App from "../App";
import { MemoryAddressScreen } from "./MemoryAddressScreen";
import { PickMemoryScreen } from "./PickMemoryScreen";

jest.mock("@/lib/telemetry/buildEnv", () => ({ BUILD_TELEMETRY_ENV: {} }));
// App imports its theme through the "@/" alias, which jest.config maps before
// its CSS rule.
jest.mock("@/theme.css", () => ({}));
jest.mock("react-resizable-panels", () => ({}));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }),
});

const RESOURCE = "urn:ci:device:sh-0d9c1f4e-8a2b-4c7d-9e1f-2a3b4c5d6e7f";

const SELF_HOSTED: PortalApp = {
  slug: "ci-memory",
  url: "http://127.0.0.1:3000",
  deviceName: "Laptop",
  deviceSlug: "laptop",
  resource: RESOURCE,
  source: "self-hosted",
  scope: "this-computer",
};

const HUB: PortalApp = {
  slug: "ci-memory",
  url: "https://ci-memory-den.companionintel.com",
  deviceName: "Den",
};

const sendMessage = jest.fn();
const request = jest.fn();
const storage: Record<string, unknown> = {};

function renderWithStore(
  ui: ReactElement,
  ciState: Partial<Record<string, unknown>> = {},
) {
  const base = ciStateReducer(undefined, { type: "test/init" });
  const store = configureStore({
    reducer: { ciState: ciStateReducer },
    preloadedState: {
      ciState: { ...base, settingsLoaded: true, ...ciState },
    },
  });

  return {
    store,
    ...render(
      <Provider store={store}>
        <RouterProvider>{ui}</RouterProvider>
      </Provider>,
    ),
  };
}

const sentActions = () =>
  sendMessage.mock.calls.map(([message]) => message?.action);

beforeEach(() => {
  for (const key of Object.keys(storage)) {
    delete storage[key];
  }

  sendMessage.mockReset().mockResolvedValue({ success: true });
  request.mockReset().mockResolvedValue(true);
  (globalThis as { browser?: unknown }).browser = {
    permissions: { request },
    tabs: { query: jest.fn().mockResolvedValue([]), create: jest.fn() },
    identity: {
      getRedirectURL: () => "https://abcd.chromiumapp.org/",
      launchWebAuthFlow: jest.fn(),
    },
    runtime: {
      sendMessage,
      getURL: () => "chrome-extension://abcd/",
      onMessage: { addListener: jest.fn(), removeListener: jest.fn() },
      getManifest: () => ({ version: "0.0.0" }),
    },
    storage: {
      local: {
        get: jest.fn().mockResolvedValue({}),
        set: jest.fn(async (obj: Record<string, unknown>) => {
          Object.assign(storage, obj);
        }),
        remove: jest.fn(async (key: string) => {
          delete storage[key];
        }),
      },
      onChanged: { addListener: jest.fn(), removeListener: jest.fn() },
    },
  };
});

const pick = (state: Partial<Record<string, unknown>> = {}) =>
  renderWithStore(<PickMemoryScreen auth={{ signOut: jest.fn() }} />, {
    accessToken: "token",
    memoryAppChoices: [SELF_HOSTED, HUB],
    ...state,
  });

const selfHostedRow = () => screen.getByRole("button", { name: /Laptop/ });

describe("Choose your Memory", () => {
  it("labels a self-hosted Memory and shows its whole address", () => {
    pick();

    const row = selfHostedRow();
    expect(row.textContent).toContain(copy.pick.selfHosted);
    expect(row.textContent).toContain("http://127.0.0.1:3000");
    expect(row.textContent).toContain(copy.pick.thisComputer);
    expect(screen.getByText(copy.pick.bodySelfHosted)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Den/ }).textContent,
    ).not.toContain(copy.pick.selfHosted);
  });

  it("asks for its origin inside the click, then connects it", async () => {
    const { store } = pick();

    fireEvent.click(selfHostedRow());

    // Synchronously: Firefox refuses a request made after an await.
    expect(request).toHaveBeenCalledWith({ origins: ["http://127.0.0.1/*"] });
    await waitFor(() => expect(sentActions()).toContain("CONNECT_MEMORY"));
    expect(storage.pendingMemoryConnection).toMatchObject({
      url: "http://127.0.0.1:3000",
      resource: RESOURCE,
      name: "Laptop",
    });
    // Nothing is configured until the background has an addressed token.
    expect(store.getState().ciState.serverURL).toBe("");
  });

  it("does not connect when access is denied", async () => {
    request.mockResolvedValue(false);
    pick();

    fireEvent.click(selfHostedRow());

    await waitFor(() =>
      expect(screen.getByText(copy.pick.denied("127.0.0.1:3000"))).toBeTruthy(),
    );
    expect(sentActions()).not.toContain("CONNECT_MEMORY");
    expect(storage.pendingMemoryConnection).toBeUndefined();
  });

  it("says why the background could not connect it", () => {
    pick({ memoryConnectError: "refused" });

    expect(screen.getByText(copy.pick.refused)).toBeTruthy();
  });

  it("picks a Hub Memory as before, with no permission prompt", () => {
    const { store } = pick({
      selfHostedMemory: { url: SELF_HOSTED.url, resource: RESOURCE },
    });

    fireEvent.click(screen.getByRole("button", { name: /Den/ }));

    expect(request).not.toHaveBeenCalled();
    const state = store.getState().ciState;
    expect(state.serverURL).toBe(HUB.url);
    expect(state.serverURLSource).toBe("manual");
    expect(state.selfHostedMemory).toBeNull();
    expect(state.memoryAppChoices).toBeNull();
  });
});

describe("Typed Memory address", () => {
  const type = (value: string) => {
    fireEvent.change(screen.getByLabelText(copy.manual.label), {
      target: { value },
    });
    fireEvent.click(
      screen.getByRole("button", { name: copy.settings.saveAddress }),
    );
  };

  it("refuses plain http beyond this computer without asking", () => {
    renderWithStore(<MemoryAddressScreen />);

    type("http://192.168.1.20:3000");

    expect(screen.getByText(copy.manual.invalid)).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });

  it("asks for the typed origin and saves once granted", async () => {
    const { store } = renderWithStore(<MemoryAddressScreen />);

    type("memory.example.com:8443");

    expect(request).toHaveBeenCalledWith({
      origins: ["https://memory.example.com/*"],
    });
    await waitFor(() =>
      expect(store.getState().ciState.serverURL).toBe(
        "https://memory.example.com:8443",
      ),
    );
  });

  it("saves nothing when access is denied", async () => {
    request.mockResolvedValue(false);
    const { store } = renderWithStore(<MemoryAddressScreen />);

    type("memory.example.com");

    await waitFor(() =>
      expect(
        screen.getByText(copy.manual.denied("memory.example.com")),
      ).toBeTruthy(),
    );
    expect(store.getState().ciState.serverURL).toBe("");
    expect(storage.pendingMemoryConnection).toBeUndefined();
  });
});

describe("Signed-in state", () => {
  it("stays on Home with a capture key after the Portal session ends", () => {
    renderWithStore(<App />, {
      accessToken: null,
      serverURL: "https://memory.example.com",
      captureKeyUrl: "https://memory.example.com",
    });

    expect(screen.queryByText(copy.welcome.cta)).toBeNull();
    expect(screen.getByText(copy.home.kickerSync)).toBeTruthy();
    for (const name of [copy.home.activityLabel, copy.home.settingsLabel]) {
      const action = screen.getByRole("button", { name });
      expect(action.classList.contains("ci-icon-button")).toBe(true);
      expect(action.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
        "true",
      );
    }
  });

  it("goes to Welcome when the key is for another Memory", () => {
    renderWithStore(<App />, {
      accessToken: null,
      serverURL: "https://other.example.com",
      captureKeyUrl: "https://memory.example.com",
    });

    expect(screen.getByText(copy.welcome.cta)).toBeTruthy();
  });
});
