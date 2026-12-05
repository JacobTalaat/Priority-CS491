import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/font/google", () => ({
  Archivo: () => ({ variable: "font-archivo" }),
}));

import RootLayout from "./layout";

describe("root layout keyboard navigation", () => {
  it("puts a skip-to-main link before page content", () => {
    const html = renderToStaticMarkup(
      <RootLayout>
        <main id="main-content">Page content</main>
      </RootLayout>,
    );

    expect(html.indexOf('href="#main-content"')).toBeLessThan(html.indexOf("Page content"));
    expect(html).toContain("Skip to main content");
  });
});
