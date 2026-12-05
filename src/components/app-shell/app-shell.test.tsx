import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./tab-nav", () => ({
  TabNav: () => <nav aria-label="Main">Today</nav>,
}));
vi.mock("./log-out-button", () => ({
  LogOutButton: () => <button type="button">Log out</button>,
}));

import { AppShell } from "./app-shell";

describe("AppShell keyboard navigation", () => {
  it("provides a focusable main target and links to help and privacy", () => {
    const html = renderToStaticMarkup(
      <AppShell>
        <h1>Today</h1>
      </AppShell>,
    );

    expect(html).toContain('<main id="main-content"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('href="/help"');
    expect(html).toContain('href="/privacy"');
  });
});
