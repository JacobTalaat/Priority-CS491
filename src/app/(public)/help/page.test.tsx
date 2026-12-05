import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import HelpPage from "./page";

describe("Help page", () => {
  it("explains Today ranking, supported grade behavior, and Canvas token setup", () => {
    const html = renderToStaticMarkup(<HelpPage />);

    expect(html).toContain('id="main-content"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain("How the Today list is ranked");
    expect(html).toContain("grade impact per estimated hour");
    expect(html).toContain("Which grading rules are supported");
    expect(html).toContain("reports the grade as unsupported");
    expect(html).toContain("How to get a Canvas token");
    expect(html).toContain('href="/settings/canvas-token-guide"');
  });
});
