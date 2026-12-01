import { createHash } from "node:crypto";
import { CanvasError, canvasFetch } from "@/lib/canvas";
import { assertPublicHost } from "@/lib/public-host";
import { SYLLABUS_MAX_BYTES } from "@/lib/syllabus-text";
import { readBodyWithLimit } from "@/lib/read-limited-body";

// Where a course's syllabus was found on Canvas. The fingerprint changes when
// the professor replaces it, which is what tells sync to read it again.
export type FoundSyllabus =
  | { kind: "pdf"; fileName: string; fingerprint: string; download: () => Promise<Uint8Array | null> }
  | { kind: "text"; fileName: string; fingerprint: string; text: string };

type Credentials = { baseUrl: string; token: string };

type CanvasFile = {
  id?: unknown;
  display_name?: unknown;
  filename?: unknown;
  "content-type"?: unknown;
  url?: unknown;
  size?: unknown;
  updated_at?: unknown;
  locked_for_user?: unknown;
};

// A syllabus page shorter than this is usually "see the attached PDF".
const MIN_PAGE_TEXT_CHARS = 300;
const MAX_REDIRECTS = 5;
const SYLLABUS_NAME = /syllab/i;

// Hidden tabs and missing pages answer 401/403/404; none of that is a reason
// to fail a sync, only a sign the syllabus isn't there.
async function tryCanvas(credentials: Credentials, path: string): Promise<unknown> {
  try {
    const { data } = await canvasFetch(credentials.baseUrl, credentials.token, path);
    return data;
  } catch (error) {
    if (error instanceof CanvasError) {
      return null;
    }
    throw error;
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

// Plain text for the syllabus reader: block ends and table cells keep their
// breaks so a weights table still reads as rows.
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|table|ul|ol)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " | ")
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

// Canvas file links in a page body, in order: /files/123 or /courses/9/files/123.
export function linkedFileIds(html: string): string[] {
  const ids: string[] = [];
  for (const match of html.matchAll(/\/files\/(\d+)/g)) {
    if (!ids.includes(match[1])) {
      ids.push(match[1]);
    }
  }
  return ids;
}

function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 32);
}

function fileName(file: CanvasFile): string {
  const name = typeof file.display_name === "string" ? file.display_name : file.filename;
  return typeof name === "string" && name.trim() ? name.trim().slice(0, 255) : "syllabus.pdf";
}

function isUsablePdf(file: CanvasFile | null): file is CanvasFile {
  if (!file || file.locked_for_user === true || typeof file.url !== "string" || file.url === "") {
    return false;
  }
  if (typeof file.size === "number" && file.size > SYLLABUS_MAX_BYTES) {
    return false;
  }
  return file["content-type"] === "application/pdf" || /\.pdf$/i.test(fileName(file));
}

// Fetches a Canvas file's bytes. The token only goes to the Canvas address;
// Canvas usually redirects to its file storage, which gets a plain request.
// Every hop must be https on a public host, and the size is capped.
export async function downloadCanvasFile(credentials: Credentials, url: string): Promise<Uint8Array | null> {
  const canvasOrigin = new URL(credentials.baseUrl).origin;
  let target: URL;
  try {
    target = new URL(url, credentials.baseUrl);
  } catch {
    return null;
  }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (target.protocol !== "https:") {
      return null;
    }
    try {
      await assertPublicHost(target.hostname);
    } catch {
      return null;
    }
    let response: Response;
    try {
      response = await fetch(target, {
        redirect: "manual",
        headers: target.origin === canvasOrigin ? { Authorization: `Bearer ${credentials.token}` } : {},
      });
    } catch {
      return null;
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        return null;
      }
      target = new URL(location, target);
      continue;
    }
    if (!response.ok) {
      return null;
    }
    const body = await readBodyWithLimit(response.body, SYLLABUS_MAX_BYTES);
    return body.ok ? body.bytes : null;
  }
  return null;
}

function pdfResult(credentials: Credentials, file: CanvasFile): FoundSyllabus {
  const url = file.url as string;
  return {
    kind: "pdf",
    fileName: fileName(file),
    fingerprint: `file:${String(file.id)}:${typeof file.updated_at === "string" ? file.updated_at : String(file.size)}`,
    download: () => downloadCanvasFile(credentials, url),
  };
}

function textResult(name: string, text: string): FoundSyllabus {
  return { kind: "text", fileName: name, fingerprint: `text:${hash(text)}`, text };
}

async function fileById(credentials: Credentials, id: string): Promise<CanvasFile | null> {
  const data = await tryCanvas(credentials, `/api/v1/files/${encodeURIComponent(id)}`);
  return data && typeof data === "object" && !Array.isArray(data) ? (data as CanvasFile) : null;
}

async function pageText(credentials: Credentials, canvasCourseId: string, pageUrl: string): Promise<string | null> {
  const data = await tryCanvas(
    credentials,
    `/api/v1/courses/${encodeURIComponent(canvasCourseId)}/pages/${encodeURIComponent(pageUrl)}`,
  );
  const body = (data as { body?: unknown } | null)?.body;
  return typeof body === "string" ? body : null;
}

// Looks where professors put syllabi, in order: a PDF linked from the
// Syllabus tab, the Syllabus tab's own text, a file named like a syllabus, a
// module item named like one, then a page named like one.
export async function findCanvasSyllabus(
  credentials: Credentials,
  canvasCourseId: string,
): Promise<FoundSyllabus | null> {
  const course = encodeURIComponent(canvasCourseId);

  const courseData = await tryCanvas(credentials, `/api/v1/courses/${course}?include[]=syllabus_body`);
  const syllabusBody = (courseData as { syllabus_body?: unknown } | null)?.syllabus_body;
  if (typeof syllabusBody === "string" && syllabusBody.trim() !== "") {
    const linked: CanvasFile[] = [];
    for (const id of linkedFileIds(syllabusBody).slice(0, 10)) {
      const file = await fileById(credentials, id);
      if (isUsablePdf(file)) {
        linked.push(file);
      }
    }
    const named = linked.find((file) => SYLLABUS_NAME.test(fileName(file)));
    if (named) {
      return pdfResult(credentials, named);
    }
    const text = htmlToText(syllabusBody);
    if (text.length >= MIN_PAGE_TEXT_CHARS && text.includes("%")) {
      return textResult("Canvas syllabus page", text);
    }
    if (linked.length === 1) {
      return pdfResult(credentials, linked[0]);
    }
  }

  const files = await tryCanvas(credentials, `/api/v1/courses/${course}/files?search_term=syllabus&per_page=20`);
  if (Array.isArray(files)) {
    const pdfs = (files as CanvasFile[]).filter(isUsablePdf);
    pdfs.sort((a, b) => String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? "")));
    if (pdfs.length > 0) {
      return pdfResult(credentials, pdfs[0]);
    }
  }

  const modules = await tryCanvas(credentials, `/api/v1/courses/${course}/modules?include[]=items&per_page=50`);
  if (Array.isArray(modules)) {
    for (const canvasModule of modules as { items?: unknown }[]) {
      const items = Array.isArray(canvasModule?.items) ? (canvasModule.items as Record<string, unknown>[]) : [];
      for (const item of items) {
        if (typeof item.title !== "string" || !SYLLABUS_NAME.test(item.title)) {
          continue;
        }
        if (item.type === "File" && item.content_id !== undefined && item.content_id !== null) {
          const file = await fileById(credentials, String(item.content_id));
          if (isUsablePdf(file)) {
            return pdfResult(credentials, file);
          }
        }
        if (item.type === "Page" && typeof item.page_url === "string") {
          const html = await pageText(credentials, canvasCourseId, item.page_url);
          const text = html ? htmlToText(html) : "";
          if (text.length >= MIN_PAGE_TEXT_CHARS) {
            return textResult(item.title.slice(0, 255), text);
          }
        }
      }
    }
  }

  const pages = await tryCanvas(credentials, `/api/v1/courses/${course}/pages?search_term=syllabus&per_page=10`);
  if (Array.isArray(pages)) {
    for (const page of pages as { url?: unknown; title?: unknown }[]) {
      if (typeof page?.url !== "string") {
        continue;
      }
      const html = await pageText(credentials, canvasCourseId, page.url);
      const text = html ? htmlToText(html) : "";
      if (text.length >= MIN_PAGE_TEXT_CHARS) {
        return textResult(typeof page.title === "string" ? page.title.slice(0, 255) : "Syllabus page", text);
      }
    }
  }
  return null;
}
