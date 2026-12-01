import { readDocxText } from "@/lib/docx-text";
import { readSyllabusPdf, type SyllabusReadResult } from "@/lib/syllabus-text";

// Fewer characters than this is a cover page or an error, not a syllabus.
const MIN_TEXT_CHARS = 300;

// Reads a syllabus file found on Canvas or Google Drive by what its bytes
// are, not by its name: a PDF, a Word .docx, or plain text (a Google Doc
// exported as text). A web page, such as Google's sign-in page for a file
// that isn't shared publicly, is not a syllabus.
export async function readSyllabusDocument(bytes: Uint8Array): Promise<SyllabusReadResult> {
  if (bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    return readSyllabusPdf(bytes);
  }
  let text: string | null;
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    text = readDocxText(bytes);
    if (text === null) {
      return { ok: false, reason: "unreadable" };
    }
  } else {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "").trim();
    } catch {
      return { ok: false, reason: "unreadable" };
    }
    if (/^<(!doctype|html|\?xml|head|body)/i.test(text)) {
      return { ok: false, reason: "unreadable" };
    }
  }
  if (text.length < MIN_TEXT_CHARS) {
    return { ok: false, reason: "no-text" };
  }
  return { ok: true, text, pageCount: 1 };
}
