import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockCanvasFetch, mockAssertPublicHost } = vi.hoisted(() => ({
  mockCanvasFetch: vi.fn(),
  mockAssertPublicHost: vi.fn(),
}));

vi.mock("@/lib/canvas", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/canvas")>()),
  canvasFetch: mockCanvasFetch,
}));
vi.mock("@/lib/public-host", () => ({ assertPublicHost: mockAssertPublicHost }));

import { CanvasError } from "@/lib/canvas";
import { downloadCanvasFile, findCanvasSyllabus, googleFileLinks, htmlToText, linkedFileIds } from "./canvas-syllabus";

const CREDENTIALS = { baseUrl: "https://canvas.example.edu", token: "canvas-token-123" };
const LONG_TEXT = `Grading: Homework 40%, Exams 60%. ${"Course policies apply. ".repeat(20)}`;

function pdfFile(id: number, name: string, updatedAt = "2026-09-01T00:00:00Z") {
  return {
    id,
    display_name: name,
    "content-type": "application/pdf",
    url: `https://canvas.example.edu/files/${id}/download`,
    size: 2048,
    updated_at: updatedAt,
  };
}

// Answers Canvas paths from a table; anything missing is a hidden tab (403).
function routes(table: Record<string, unknown>) {
  mockCanvasFetch.mockImplementation(async (_base: string, _token: string, path: string) => {
    if (path in table) {
      return { data: table[path] };
    }
    throw new CanvasError("unauthorized", "forbidden", 403);
  });
}

describe("findCanvasSyllabus", () => {
  beforeEach(() => {
    mockCanvasFetch.mockReset();
    mockAssertPublicHost.mockReset();
    mockAssertPublicHost.mockResolvedValue(undefined);
  });

  it("prefers a syllabus PDF linked from the Syllabus tab", async () => {
    routes({
      "/api/v1/courses/55?include[]=syllabus_body": {
        syllabus_body: '<p>See <a href="/courses/55/files/7">schedule</a> and <a href="/courses/55/files/9/download">syllabus</a></p>',
      },
      "/api/v1/files/7": pdfFile(7, "Schedule.pdf"),
      "/api/v1/files/9": pdfFile(9, "CS491 Syllabus.pdf"),
    });
    const found = await findCanvasSyllabus(CREDENTIALS, "55");
    expect(found).toMatchObject({ kind: "file", fileName: "CS491 Syllabus.pdf", fingerprint: "file:9:2026-09-01T00:00:00Z" });
  });

  it("reads the Syllabus tab's own text when it states the grading", async () => {
    routes({ "/api/v1/courses/55?include[]=syllabus_body": { syllabus_body: `<p>${LONG_TEXT}</p>` } });
    const found = await findCanvasSyllabus(CREDENTIALS, "55");
    expect(found).toMatchObject({ kind: "text", fileName: "Canvas syllabus page" });
    expect(found?.kind === "text" && found.text).toContain("Homework 40%");
    expect(found?.fingerprint).toMatch(/^text:/);
  });

  it("falls back to the newest PDF in Files named like a syllabus", async () => {
    routes({
      "/api/v1/courses/55?include[]=syllabus_body": { syllabus_body: null },
      "/api/v1/courses/55/files?search_term=syllabus&per_page=20": [
        pdfFile(1, "syllabus-old.pdf", "2026-01-01T00:00:00Z"),
        pdfFile(2, "syllabus-fall.pdf", "2026-08-20T00:00:00Z"),
        { ...pdfFile(3, "syllabus-locked.pdf", "2026-09-01T00:00:00Z"), locked_for_user: true },
      ],
    });
    expect(await findCanvasSyllabus(CREDENTIALS, "55")).toMatchObject({ fileName: "syllabus-fall.pdf" });
  });

  it("finds a syllabus file or page inside a module", async () => {
    routes({
      "/api/v1/courses/55/modules?include[]=items&per_page=50": [
        { items: [{ title: "Week 1 notes", type: "File", content_id: 4 }, { title: "Course Syllabus", type: "Page", page_url: "course-syllabus" }] },
      ],
      "/api/v1/courses/55/pages/course-syllabus": { body: `<div>${LONG_TEXT}</div>` },
    });
    expect(await findCanvasSyllabus(CREDENTIALS, "55")).toMatchObject({ kind: "text", fileName: "Course Syllabus" });
    expect(mockCanvasFetch).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), "/api/v1/files/4");
  });

  it("follows a module page that only links the syllabus PDF", async () => {
    routes({
      "/api/v1/courses/55/modules?include[]=items&per_page=50": [
        { id: 1, items: [{ title: "Syllabus", type: "Page", page_url: "syllabus" }] },
      ],
      "/api/v1/courses/55/pages/syllabus": { body: '<p>The syllabus is <a href="/courses/55/files/12">here</a>.</p>' },
      "/api/v1/files/12": pdfFile(12, "CS491-F26.pdf"),
    });
    expect(await findCanvasSyllabus(CREDENTIALS, "55")).toMatchObject({ kind: "file", fileName: "CS491-F26.pdf" });
  });

  it("lists a module's items itself when Canvas leaves them out", async () => {
    routes({
      "/api/v1/courses/55/modules?include[]=items&per_page=50": [{ id: 3, items_url: "x" }],
      "/api/v1/courses/55/modules/3/items?per_page=100": [{ title: "Course syllabus.pdf", type: "File", content_id: 21 }],
      "/api/v1/files/21": pdfFile(21, "Course syllabus.pdf"),
    });
    expect(await findCanvasSyllabus(CREDENTIALS, "55")).toMatchObject({ kind: "file", fileName: "Course syllabus.pdf" });
  });

  it("reads a Syllabus tab that links one PDF under another name", async () => {
    routes({
      "/api/v1/courses/55?include[]=syllabus_body": { syllabus_body: '<p>See <a href="/courses/55/files/4">course info</a></p>' },
      "/api/v1/files/4": pdfFile(4, "CS491 info.pdf"),
    });
    expect(await findCanvasSyllabus(CREDENTIALS, "55")).toMatchObject({ kind: "file", fileName: "CS491 info.pdf" });
  });

  it("finds a syllabus kept in Google Drive behind a module's external tool", async () => {
    const launch =
      "https://canvas.example.edu/courses/55/external_tools/retrieve?url=" +
      encodeURIComponent("https://lti.example.com/launch?file=https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit?rtpof=true");
    routes({
      "/api/v1/courses/55/modules?include[]=items&per_page=50": [
        { id: 1, items: [{ title: "Syllabus", type: "ExternalTool", external_url: launch }] },
      ],
    });
    const found = await findCanvasSyllabus(CREDENTIALS, "55");
    expect(found).toMatchObject({ kind: "file", fileName: "Syllabus", fingerprint: null });

    const fetchMock = vi.fn().mockResolvedValue(new Response("Course Syllabus text"));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const bytes = found?.kind === "file" ? await found.download() : null;
      expect(new TextDecoder().decode(bytes ?? new Uint8Array())).toBe("Course Syllabus text");
      const first = fetchMock.mock.calls[0][0] as URL;
      expect(first.toString()).toBe("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/export?format=txt");
      // Google never gets the Canvas token.
      expect(fetchMock.mock.calls[0][1].headers).toEqual({});
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("falls back to the Drive download when a Google Doc won't export", async () => {
    routes({
      "/api/v1/courses/55/modules?include[]=items&per_page=50": [
        { id: 1, items: [{ title: "Syllabus", type: "ExternalUrl", external_url: "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit" }] },
      ],
    });
    const found = await findCanvasSyllabus(CREDENTIALS, "55");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("nope", { status: 404 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([80, 75, 3, 4])));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const bytes = found?.kind === "file" ? await found.download() : null;
      expect(Array.from(bytes ?? [])).toEqual([80, 75, 3, 4]);
      expect((fetchMock.mock.calls[1][0] as URL).toString()).toBe(
        "https://drive.google.com/uc?export=download&id=1AbCdEfGhIjKlMnOpQrStUvWxYz012345",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("follows a Google Drive file embedded in a syllabus page", async () => {
    routes({
      "/api/v1/courses/55/pages?search_term=syllabus&per_page=10": [{ url: "syllabus", title: "Syllabus" }],
      "/api/v1/courses/55/pages/syllabus": {
        body: '<iframe src="https://drive.google.com/file/d/1ZyXwVuTsRqPoNmLkJiHgFeDcBa98765/preview"></iframe>',
      },
    });
    expect(await findCanvasSyllabus(CREDENTIALS, "55")).toMatchObject({ kind: "file", fileName: "Syllabus", fingerprint: null });
  });

  it("takes a Word syllabus from Files too", async () => {
    routes({
      "/api/v1/courses/55/files?search_term=syllabus&per_page=20": [
        { ...pdfFile(5, "Syllabus.docx"), "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
      ],
    });
    expect(await findCanvasSyllabus(CREDENTIALS, "55")).toMatchObject({ kind: "file", fileName: "Syllabus.docx" });
  });

  it("finds a course outline in a module, the name some professors use", async () => {
    routes({
      "/api/v1/courses/55/modules?include[]=items&per_page=50": [
        { id: 1, items: [{ title: "0-Introduction.pptx", type: "File", content_id: 1 }, { title: "course_outline_CS435-001.pdf", type: "File", content_id: 2 }] },
      ],
      "/api/v1/files/2": pdfFile(2, "course_outline_CS435-001.pdf"),
    });
    expect(await findCanvasSyllabus(CREDENTIALS, "55")).toMatchObject({ kind: "file", fileName: "course_outline_CS435-001.pdf" });
    expect(mockCanvasFetch).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), "/api/v1/files/1");
  });

  it("finds a course outline in Files but not a lecture outline", async () => {
    routes({
      "/api/v1/courses/55/files?search_term=outline&per_page=20": [
        pdfFile(3, "Week 3 lecture outline.pdf", "2026-10-01T00:00:00Z"),
        pdfFile(4, "Course Outline Fall 2026.pdf", "2026-08-20T00:00:00Z"),
      ],
    });
    expect(await findCanvasSyllabus(CREDENTIALS, "55")).toMatchObject({ fileName: "Course Outline Fall 2026.pdf" });
  });

  it("skips a Syllabus tab link to a /files/ path on another site", async () => {
    routes({
      "/api/v1/courses/55?include[]=syllabus_body": {
        syllabus_body: '<a href="https://njit.example.org/files/11020/guide.pdf">guide</a><a href="https://canvas.example.edu/courses/55/files/9?wrap=1">syllabus</a>',
      },
      "/api/v1/files/9": pdfFile(9, "CS485 Syllabus.pdf"),
    });
    expect(await findCanvasSyllabus(CREDENTIALS, "55")).toMatchObject({ fileName: "CS485 Syllabus.pdf" });
    expect(mockCanvasFetch).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), "/api/v1/files/11020");
  });

  it("searches pages last", async () => {
    routes({
      "/api/v1/courses/55/pages?search_term=syllabus&per_page=10": [{ url: "syllabus", title: "Syllabus" }],
      "/api/v1/courses/55/pages/syllabus": { body: LONG_TEXT },
    });
    expect(await findCanvasSyllabus(CREDENTIALS, "55")).toMatchObject({ kind: "text", fileName: "Syllabus" });
  });

  it("returns null when every place is hidden or empty", async () => {
    routes({});
    await expect(findCanvasSyllabus(CREDENTIALS, "55")).resolves.toBeNull();
  });

  it("skips a PDF over the size limit", async () => {
    routes({
      "/api/v1/courses/55/files?search_term=syllabus&per_page=20": [{ ...pdfFile(1, "syllabus.pdf"), size: 50 * 1024 * 1024 }],
    });
    await expect(findCanvasSyllabus(CREDENTIALS, "55")).resolves.toBeNull();
  });

  it("lets errors that aren't from Canvas through", async () => {
    mockCanvasFetch.mockRejectedValue(new Error("boom"));
    await expect(findCanvasSyllabus(CREDENTIALS, "55")).rejects.toThrow("boom");
  });
});

describe("downloadCanvasFile", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    mockAssertPublicHost.mockReset();
    mockAssertPublicHost.mockResolvedValue(undefined);
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends the token to Canvas only, then follows the redirect to storage", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://files.example-cdn.com/x.pdf?sig=1" } }))
      .mockResolvedValueOnce(new Response(new Uint8Array([37, 80, 68, 70])));
    const bytes = await downloadCanvasFile(CREDENTIALS, "https://canvas.example.edu/files/9/download");
    expect(Array.from(bytes ?? [])).toEqual([37, 80, 68, 70]);
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ Authorization: "Bearer canvas-token-123" });
    expect(fetchMock.mock.calls[1][1].headers).toEqual({});
  });

  it("refuses a redirect to plain http", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "http://files.example-cdn.com/x.pdf" } }));
    await expect(downloadCanvasFile(CREDENTIALS, "https://canvas.example.edu/files/9/download")).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a private host", async () => {
    mockAssertPublicHost.mockRejectedValue(new Error("private"));
    await expect(downloadCanvasFile(CREDENTIALS, "https://canvas.example.edu/files/9/download")).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops after too many redirects", async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 302, headers: { location: "https://canvas.example.edu/again" } }));
    await expect(downloadCanvasFile(CREDENTIALS, "https://canvas.example.edu/files/9/download")).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
});

describe("helpers", () => {
  it("turns syllabus HTML into readable text", () => {
    expect(htmlToText("<table><tr><td>Homework</td><td>40%</td></tr></table><p>A&amp;B &#37; &nbsp;x</p><script>x()</script>")).toBe(
      "Homework | 40% |\n\nA&B % x",
    );
  });

  it("lists linked Canvas file ids once each", () => {
    expect(
      linkedFileIds(
        '<a href="/courses/1/files/5">a</a><a href="https://canvas.example.edu/files/5/download">b</a><a href="/files/8?wrap=1&amp;x=1">c</a>',
        CREDENTIALS.baseUrl,
      ),
    ).toEqual(["5", "8"]);
  });

  it("ignores /files/ paths on other sites", () => {
    expect(
      linkedFileIds('<a href="https://my.uq.edu.au/files/11020/guide.pdf">guide</a><a href="/courses/1/files/7">s</a>', CREDENTIALS.baseUrl),
    ).toEqual(["7"]);
  });

  it("finds Google file ids however they are linked", () => {
    expect(
      googleFileLinks(
        '<a href="https://docs.google.com/document/u/0/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit">a</a>' +
          '<a href="https://drive.google.com/open?usp=x&amp;id=1ZyXwVuTsRqPoNmLkJiHgFeDcBa98765">b</a>' +
          '<a href="https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/view">again</a>',
      ),
    ).toEqual([
      { id: "1AbCdEfGhIjKlMnOpQrStUvWxYz012345", isDoc: true },
      { id: "1ZyXwVuTsRqPoNmLkJiHgFeDcBa98765", isDoc: false },
    ]);
    expect(googleFileLinks("https://example.com/document/d/short")).toEqual([]);
  });
});
