import { inflateRawSync } from "node:zlib";

// A .docx is a zip; its text lives in word/document.xml. Only that one entry
// is read, with its inflated size capped so a crafted file can't balloon.
const MAX_XML_BYTES = 20 * 1024 * 1024;

function u16(bytes: Uint8Array, at: number): number {
  return bytes[at] | (bytes[at + 1] << 8);
}

function u32(bytes: Uint8Array, at: number): number {
  return (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16)) + bytes[at + 3] * 0x1000000;
}

function documentXml(bytes: Uint8Array): Uint8Array | null {
  // The end-of-central-directory record sits in the last 22 bytes plus an
  // optional comment of up to 64 KB.
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at -= 1) {
    if (u32(bytes, at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) {
    return null;
  }
  const entries = u16(bytes, end + 10);
  let at = u32(bytes, end + 16);
  const decoder = new TextDecoder();
  for (let index = 0; index < entries; index += 1) {
    if (at + 46 > bytes.length || u32(bytes, at) !== 0x02014b50) {
      return null;
    }
    const method = u16(bytes, at + 10);
    const compressedSize = u32(bytes, at + 20);
    const nameLength = u16(bytes, at + 28);
    const extraLength = u16(bytes, at + 30);
    const commentLength = u16(bytes, at + 32);
    const localOffset = u32(bytes, at + 42);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (name === "word/document.xml") {
      if (localOffset + 30 > bytes.length || u32(bytes, localOffset) !== 0x04034b50) {
        return null;
      }
      const start = localOffset + 30 + u16(bytes, localOffset + 26) + u16(bytes, localOffset + 28);
      const data = bytes.subarray(start, start + compressedSize);
      if (data.length !== compressedSize) {
        return null;
      }
      if (method === 0) {
        return compressedSize <= MAX_XML_BYTES ? data : null;
      }
      if (method !== 8) {
        return null;
      }
      try {
        return inflateRawSync(data, { maxOutputLength: MAX_XML_BYTES });
      } catch {
        return null;
      }
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  return null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

// The text of a .docx with paragraphs on their own lines and table cells
// split by " | ", so a grading table still reads as rows. Null when the
// bytes aren't a readable .docx.
export function readDocxText(bytes: Uint8Array): string | null {
  const xml = documentXml(bytes);
  if (!xml) {
    return null;
  }
  return new TextDecoder()
    .decode(xml)
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br[^>]*\/>/g, "\n")
    .replace(/<\/w:tc>/g, " | ")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, entity: string) => {
      if (entity.startsWith("#")) {
        const code = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : " ";
      }
      return ENTITIES[entity.toLowerCase()] ?? whole;
    })
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
