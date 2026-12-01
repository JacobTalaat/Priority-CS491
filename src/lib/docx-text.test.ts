import { describe, expect, it } from "vitest";
import { zip } from "./docx-test-zip";
import { readDocxText } from "./docx-text";

const DOCUMENT = `<?xml version="1.0"?><w:document><w:body>
<w:p><w:r><w:t>Course Syllabus - Fall 2026</w:t></w:r></w:p>
<w:p><w:r><w:t>Office Hours:</w:t></w:r><w:r><w:tab/><w:t>Tuesday 3:30 &amp; by appointment</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Homework</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>30%</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
</w:body></w:document>`;

describe("readDocxText", () => {
  it("reads paragraphs, tabs and table cells from word/document.xml", () => {
    const text = readDocxText(zip({ "[Content_Types].xml": "<Types/>", "word/document.xml": DOCUMENT }));
    expect(text).toContain("Course Syllabus - Fall 2026");
    expect(text).toContain("Office Hours: Tuesday 3:30 & by appointment");
    expect(text).toMatch(/Homework\s*\|\s*30%/);
  });

  it("reads a stored (uncompressed) entry", () => {
    expect(readDocxText(zip({ "word/document.xml": DOCUMENT }, 0))).toContain("Course Syllabus");
  });

  it("returns null for a zip without a Word document or for garbage", () => {
    expect(readDocxText(zip({ "xl/workbook.xml": "<x/>" }))).toBeNull();
    expect(readDocxText(new Uint8Array([80, 75, 3, 4, 1, 2, 3]))).toBeNull();
  });
});
