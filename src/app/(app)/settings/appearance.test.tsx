// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { THEME_STORAGE_KEY } from "@/lib/theme";
import { Appearance } from "./appearance";

describe("Appearance", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn() })));
    window.matchMedia = globalThis.matchMedia;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

  function radio(value: string) {
    return container.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)!;
  }

  it("offers System, Light and Dark, starting on System", async () => {
    await act(async () => {
      root.render(<Appearance />);
    });
    expect(container.textContent).toContain("Appearance");
    expect(radio("system").checked).toBe(true);
    expect(radio("light").checked).toBe(false);
    expect(radio("dark").checked).toBe(false);
  });

  it("shows the saved choice", async () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, "dark");
    await act(async () => {
      root.render(<Appearance />);
    });
    expect(radio("dark").checked).toBe(true);
  });

  it("switches the page and remembers the choice when one is picked", async () => {
    await act(async () => {
      root.render(<Appearance />);
    });
    await act(async () => {
      radio("light").click();
    });
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(radio("light").checked).toBe(true);
  });
});
