import { createHash } from "node:crypto";
import { CanvasError, canvasFetch } from "@/lib/canvas";
import { assertPublicHost } from "@/lib/public-host";
import { SYLLABUS_MAX_BYTES } from "@/lib/syllabus-text";
import { readBodyWithLimit } from "@/lib/read-limited-body";

// Where a course's syllabus was found on Canvas. The fingerprint changes when
// the professor replaces it, which is what tells sync to read it again. A file
// whose version can't be known before downloading (one on Google Drive) has
// no fingerprint; sync fingerprints its bytes instead.
export type FoundSyllabus =
  | { kind: "file"; fileName: string; fingerprint: string | null; download: () => Promise<Uint8Array | null> }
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
// "Syllabus", or what some professors call it instead ("course_outline_CS435.pdf").
const SYLLABUS_NAME = /syllab|course[\s_-]*(outline|info\b|information)/i;
const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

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

// Canvas file links in a page body, in order: /files/123 or /courses/9/files/123,
// relative or on the Canvas host. A /files/ path on another site is not a
// Canvas file.
export function linkedFileIds(html: string, baseUrl: string): string[] {
  const canvasHost = new URL(baseUrl).host;
  const ids: string[] = [];
  for (const match of html.matchAll(/(?:href|src)\s*=\s*["']([^"']+)["']/gi)) {
    let url: URL;
    try {
      url = new URL(match[1].replace(/&amp;/g, "&"), baseUrl);
    } catch {
      continue;
    }
    const id = url.host === canvasHost ? /\/files\/(\d+)/.exec(url.pathname)?.[1] : undefined;
    if (id && !ids.includes(id)) {
      ids.push(id);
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

function isUsableDocument(file: CanvasFile | null): file is CanvasFile {
  if (!file || file.locked_for_user === true || typeof file.url !== "string" || file.url === "") {
    return false;
  }
  if (typeof file.size === "number" && file.size > SYLLABUS_MAX_BYTES) {
    return false;
  }
  return (
    file["content-type"] === "application/pdf" ||
    file["content-type"] === DOCX_TYPE ||
    /\.(pdf|docx)$/i.test(fileName(file))
  );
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
    kind: "file",
    fileName: fileName(file),
    fingerprint: `file:${String(file.id)}:${typeof file.updated_at === "string" ? file.updated_at : String(file.size)}`,
    download: () => downloadCanvasFile(credentials, url),
  };
}

export type GoogleFileLink = { id: string; isDoc: boolean };

// Google Drive and Docs files a page links or embeds, including ones wrapped
// in a Canvas external tool launch (whose url= is percent-encoded, sometimes
// twice). Only the file id is kept; the address the page gave is never fetched.
export function googleFileLinks(html: string): GoogleFileLink[] {
  let text = html.replace(/&amp;/g, "&");
  for (let round = 0; round < 3; round += 1) {
    try {
      const decoded = decodeURIComponent(text);
      if (decoded === text) {
        break;
      }
      text = decoded;
    } catch {
      break;
    }
  }
  const links: GoogleFileLink[] = [];
  const add = (id: string, isDoc: boolean) => {
    if (!links.some((link) => link.id === id)) {
      links.push({ id, isDoc });
    }
  };
  for (const match of text.matchAll(/docs\.google\.com\/document\/(?:u\/\d+\/)?d\/([\w-]{20,})/g)) {
    add(match[1], true);
  }
  for (const match of text.matchAll(/drive\.google\.com\/(?:file\/(?:u\/\d+\/)?d\/|open\?(?:[^"'\s]*&)?id=|uc\?(?:[^"'\s]*&)?id=)([\w-]{20,})/g)) {
    add(match[1], false);
  }
  return links;
}

// A public Google file, fetched without any token: a Google Doc as plain text,
// anything else (an uploaded .docx or PDF) as its own bytes. A file shared
// only inside the school answers with a sign-in page, which the reader rejects.
function googleResult(credentials: Credentials, link: GoogleFileLink, name: string): FoundSyllabus {
  const id = encodeURIComponent(link.id);
  return {
    kind: "file",
    fileName: name.slice(0, 255),
    fingerprint: null,
    download: async () => {
      if (link.isDoc) {
        const text = await downloadCanvasFile(credentials, `https://docs.google.com/document/d/${id}/export?format=txt`);
        if (text) {
          return text;
        }
      }
      return downloadCanvasFile(credentials, `https://drive.google.com/uc?export=download&id=${id}`);
    },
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

// A syllabus in a page body: a linked PDF named like a syllabus, else the
// page's own text when it reads like one, else its only linked PDF. Pages
// that just say "the syllabus is attached" are found through their link.
async function fromHtml(
  credentials: Credentials,
  html: string,
  name: string,
  requireWeights: boolean,
): Promise<FoundSyllabus | null> {
  const linked: CanvasFile[] = [];
  for (const id of linkedFileIds(html, credentials.baseUrl).slice(0, 10)) {
    const file = await fileById(credentials, id);
    if (isUsableDocument(file)) {
      linked.push(file);
    }
  }
  const named = linked.find((file) => SYLLABUS_NAME.test(fileName(file)));
  if (named) {
    return pdfResult(credentials, named);
  }
  const text = htmlToText(html);
  if (text.length >= MIN_PAGE_TEXT_CHARS && (!requireWeights || text.includes("%"))) {
    return textResult(name.slice(0, 255), text);
  }
  if (linked.length === 1) {
    return pdfResult(credentials, linked[0]);
  }
  const google = googleFileLinks(html);
  if (google.length > 0) {
    return googleResult(credentials, google[0], name);
  }
  return null;
}

type ModuleItem = Record<string, unknown>;

// Canvas leaves a module's items out of the listing when it holds many, and
// points at its own items list instead.
async function moduleItems(credentials: Credentials, course: string, canvasModule: unknown): Promise<ModuleItem[]> {
  const entry = canvasModule as { id?: unknown; items?: unknown } | null;
  if (Array.isArray(entry?.items)) {
    return entry.items as ModuleItem[];
  }
  if (entry?.id === undefined || entry?.id === null) {
    return [];
  }
  const items = await tryCanvas(
    credentials,
    `/api/v1/courses/${course}/modules/${encodeURIComponent(String(entry.id))}/items?per_page=100`,
  );
  return Array.isArray(items) ? (items as ModuleItem[]) : [];
}

// Looks where professors put syllabi, in order: the Syllabus tab (a linked
// PDF or its own text), Files (a PDF named like a syllabus), Modules (a file
// or page named like one), then Pages named like one. Each spot that is
// hidden from students is skipped, not an error.
export async function findCanvasSyllabus(
  credentials: Credentials,
  canvasCourseId: string,
): Promise<FoundSyllabus | null> {
  const course = encodeURIComponent(canvasCourseId);

  const courseData = await tryCanvas(credentials, `/api/v1/courses/${course}?include[]=syllabus_body`);
  const syllabusBody = (courseData as { syllabus_body?: unknown } | null)?.syllabus_body;
  if (typeof syllabusBody === "string" && syllabusBody.trim() !== "") {
    // The tab often holds only a course description, so its text counts only
    // when it states percentages.
    const found = await fromHtml(credentials, syllabusBody, "Canvas syllabus page", true);
    if (found) {
      return found;
    }
  }

  const files: CanvasFile[] = [];
  for (const term of ["syllabus", "outline"]) {
    const found = await tryCanvas(credentials, `/api/v1/courses/${course}/files?search_term=${term}&per_page=20`);
    if (Array.isArray(found)) {
      files.push(...(found as CanvasFile[]));
    }
  }
  if (files.length > 0) {
    // "outline" also finds lecture outlines; only a course outline counts.
    const pdfs = files.filter((file) => isUsableDocument(file) && SYLLABUS_NAME.test(fileName(file)));
    pdfs.sort((a, b) => String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? "")));
    if (pdfs.length > 0) {
      return pdfResult(credentials, pdfs[0]);
    }
  }

  const modules = await tryCanvas(credentials, `/api/v1/courses/${course}/modules?include[]=items&per_page=50`);
  if (Array.isArray(modules)) {
    for (const canvasModule of modules) {
      for (const item of await moduleItems(credentials, course, canvasModule)) {
        if (typeof item.title !== "string" || !SYLLABUS_NAME.test(item.title)) {
          continue;
        }
        if (item.type === "File" && item.content_id !== undefined && item.content_id !== null) {
          const file = await fileById(credentials, String(item.content_id));
          if (isUsableDocument(file)) {
            return pdfResult(credentials, file);
          }
        }
        // A link or embedded tool, such as a syllabus kept in Google Drive.
        if (item.type === "ExternalUrl" || item.type === "ExternalTool") {
          const address = [item.external_url, item.url].filter((value) => typeof value === "string").join(" ");
          const google = googleFileLinks(address);
          if (google.length > 0) {
            return googleResult(credentials, google[0], item.title);
          }
        }
        if (item.type === "Page" && typeof item.page_url === "string") {
          const html = await pageText(credentials, canvasCourseId, item.page_url);
          const found = html ? await fromHtml(credentials, html, item.title, false) : null;
          if (found) {
            return found;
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
      const title = typeof page.title === "string" ? page.title : "Syllabus page";
      const found = html ? await fromHtml(credentials, html, title, false) : null;
      if (found) {
        return found;
      }
    }
  }
  return null;
}
