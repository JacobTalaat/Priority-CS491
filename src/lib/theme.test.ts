// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  THEME_SCRIPT,
  THEME_STORAGE_KEY,
  parseThemePreference,
  readThemePreference,
  resolveTheme,
  saveThemePreference,
} from "./theme";

function fakeSystem(prefersLight: boolean) {
  const listeners: (() => void)[] = [];
  const query = {
    matches: prefersLight,
    addEventListener: (_type: string, listener: () => void) => listeners.push(listener),
  };
  vi.stubGlobal("matchMedia", vi.fn(() => query));
  window.matchMedia = globalThis.matchMedia;
  return {
    change(next: boolean) {
      query.matches = next;
      listeners.forEach((listener) => listener());
    },
  };
}

beforeEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("parseThemePreference", () => {
  it("keeps light and dark and treats anything else as System", () => {
    expect(parseThemePreference("light")).toBe("light");
    expect(parseThemePreference("dark")).toBe("dark");
    expect(parseThemePreference(null)).toBe("system");
    expect(parseThemePreference("sepia")).toBe("system");
  });
});

describe("resolveTheme", () => {
  it("follows the device only for System", () => {
    expect(resolveTheme("system", true)).toBe("light");
    expect(resolveTheme("system", false)).toBe("dark");
    expect(resolveTheme("light", false)).toBe("light");
    expect(resolveTheme("dark", true)).toBe("dark");
  });
});

describe("saveThemePreference", () => {
  it("remembers Light and Dark, forgets for System, and applies each right away", () => {
    fakeSystem(false);
    saveThemePreference("light");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(readThemePreference()).toBe("light");

    saveThemePreference("system");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(readThemePreference()).toBe("system");
  });
});

describe("THEME_SCRIPT", () => {
  const run = () => new Function(THEME_SCRIPT)();

  it("applies a saved choice before anything else runs", () => {
    fakeSystem(false);
    window.localStorage.setItem(THEME_STORAGE_KEY, "light");
    run();
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("follows the device for System, including when it changes", () => {
    const system = fakeSystem(true);
    run();
    expect(document.documentElement.dataset.theme).toBe("light");
    system.change(false);
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("falls back to System when storage throws", () => {
    fakeSystem(true);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    run();
    expect(document.documentElement.dataset.theme).toBe("light");
    vi.restoreAllMocks();
  });
});
