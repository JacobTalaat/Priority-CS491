import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Home from "./page";

describe("landing page resources", () => {
  it("links to the help and privacy pages and provides a main-content target", () => {
    const html = renderToStaticMarkup(<Home />);

    expect(html).toContain('<main id="main-content" tabindex="-1">');
    expect(html).toContain('href="/help"');
    expect(html).toContain('href="/privacy"');
    expect(html).toContain("Read the privacy policy");
    expect(html).not.toContain("[ADD PRIVACY POLICY]");
  });
});
