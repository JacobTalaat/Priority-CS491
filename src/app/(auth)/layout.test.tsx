import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import AuthLayout from "./layout";

describe("auth layout keyboard navigation", () => {
  it("provides a focusable main target and public resource links", () => {
    const html = renderToStaticMarkup(
      <AuthLayout>
        <h1>Sign in</h1>
      </AuthLayout>,
    );

    expect(html).toContain('<main id="main-content"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('href="/help"');
    expect(html).toContain('href="/privacy"');
  });
});
