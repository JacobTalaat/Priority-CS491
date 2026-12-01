import { describe, expect, it, vi } from "vitest";

const { mockReadPdf } = vi.hoisted(() => ({ mockReadPdf: vi.fn() }));
vi.mock("@/lib/syllabus-text", () => ({ readSyllabusPdf: mockReadPdf }));

import { zip } from "./docx-test-zip";
import { readSyllabusDocument } from "./syllabus-document";

const LONG = "Grading: Homework 40%, Exams 60%. ".repeat(12);

describe("readSyllabusDocument", () => {
  it("hands a PDF to the PDF reader", async () => {
    mockReadPdf.mockResolvedValue({ ok: true, text: "pdf", pageCount: 3 });
    await expect(readSyllabusDocument(new TextEncoder().encode("%PDF-1.7 ..."))).resolves.toEqual({ ok: true, text: "pdf", pageCount: 3 });
  });

  it("reads a Word document", async () => {
    const bytes = zip({ "word/document.xml": `<w:document><w:p><w:t>${LONG}</w:t></w:p></w:document>` });
    const read = await readSyllabusDocument(bytes);
    expect(read).toMatchObject({ ok: true, pageCount: 1 });
    expect(read.ok && read.text).toContain("Homework 40%");
  });

  it("reads plain text, such as a Google Doc exported as text", async () => {
    const read = await readSyllabusDocument(new TextEncoder().encode(`﻿${LONG}`));
    expect(read.ok && read.text.startsWith("Grading")).toBe(true);
  });

  it("rejects a web page, such as Google's sign-in page", async () => {
    await expect(readSyllabusDocument(new TextEncoder().encode(`<!DOCTYPE html><html>${LONG}</html>`))).resolves.toEqual({
      ok: false,
      reason: "unreadable",
    });
  });

  it("rejects text too short to be a syllabus and bytes that aren't text", async () => {
    await expect(readSyllabusDocument(new TextEncoder().encode("Syllabus"))).resolves.toEqual({ ok: false, reason: "no-text" });
    await expect(readSyllabusDocument(new Uint8Array([0xff, 0xfe, 0x00, 0xd8]))).resolves.toEqual({ ok: false, reason: "unreadable" });
  });
});
