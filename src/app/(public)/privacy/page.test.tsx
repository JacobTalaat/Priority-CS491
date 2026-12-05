import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import PrivacyPage from "./page";

describe("Privacy page", () => {
  it("describes data use, AI sharing, account deletion, and a contact method", () => {
    const html = renderToStaticMarkup(<PrivacyPage />);

    expect(html).toContain('id="main-content"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain("What Priority stores");
    expect(html).toContain("configured for that deployment");
    expect(html).toContain("delete your account");
    expect(html).toContain('href="mailto:sarmedkhan2099@gmail.com"');
    expect(html).not.toContain("[ADD PRIVACY POLICY]");
  });
});
