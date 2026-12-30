import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import {
  mapSearchToolArguments,
  startIndexedSearch,
} from "../packages/server/src/indexed-search-arguments.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function memoryFile(initial) {
  let text = initial;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function makeEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: overrides.kind ?? marked("skill"),
    sources: overrides.sources ?? marked(["https://example.test"]),
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.version === undefined ? {} : { version: overrides.version }),
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
    ...(overrides.useCases === undefined
      ? {}
      : { useCases: overrides.useCases }),
    ...(overrides.sourceTags === undefined
      ? {}
      : { sourceTags: overrides.sourceTags }),
    ...(overrides.sourceCategories === undefined
      ? {}
      : { sourceCategories: overrides.sourceCategories }),
  };
}

async function createFixtureIndex() {
  const index = await openLocalIndex(memoryFile());
  await index.add("fixture", [
    makeEntry({
      id: "belt:pdf-suite",
      name: "PDF Suite",
      kind: marked("belt"),
      description: "Convert PDF files into text and extract tables.",
      sourceTags: ["pdf", "documents"],
    }),
    makeEntry({
      id: "skill:pdf-notes",
      name: "PDF Notes",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      description: "Summarize PDF manuals for teams.",
      tasks: marked([{ verb: "convert", object: "PDF manuals to notes" }]),
      useCases: marked(["prepare release summaries from PDF manuals"]),
    }),
    makeEntry({
      id: "tool:pdf-render",
      name: "PDF Render Tool",
      kind: marked("tool"),
      category: marked("documents-and-files"),
      description: "Render PDF pages to PNG previews.",
      tasks: marked([{ verb: "render", object: "PDF pages" }]),
      useCases: marked(["preview PDF invoices before export"]),
    }),
    makeEntry({
      id: "belt:release-check",
      name: "Release Check Belt",
      kind: marked("belt"),
      category: marked("testing-and-quality"),
      description: "Run automated checks before shipping a site.",
      tasks: marked([{ verb: "check", object: "a website release" }]),
      useCases: marked(["verify links and accessibility"]),
    }),
    makeEntry({
      id: "tool:dep-audit",
      name: "Dependency Audit",
      kind: marked("tool"),
      category: marked("security"),
      description: "Scan packages for known vulnerabilities.",
      tasks: marked([{ verb: "scan", object: "dependencies" }]),
      useCases: marked(["check npm packages in CI"]),
    }),
    makeEntry({
      id: "skill:doc-lint",
      name: "Docs Linter",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      description: "Lint markdown and text documentation files.",
      tasks: marked([{ verb: "lint", object: "documentation files" }]),
      useCases: marked(["keep project docs consistent"]),
    }),
    makeEntry({
      id: "skill:file-archive",
      name: "File Archive Helper",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      description: "Archive old document folders cleanly.",
      tasks: marked([{ verb: "archive", object: "old files" }]),
      useCases: marked(["clean up workspace folders"]),
    }),
  ]);
  return index;
}

function makeStubBackend(index, capturedSessions) {
  return {
    async search(args) {
      const session = startIndexedSearch(index, args);
      capturedSessions.push(session);
      const { result } = session;
      const lines = result.hits.map((hit) => hit.line);
      if (result.hidden.total > 0) {
        lines.push(`hidden: ${result.hidden.total}`);
      }
      return lines.join("\n") || "no results";
    },
    async load() {
      return { status: "refused", message: "not used in this test" };
    },
    async runTool() {
      return { content: [], isError: true };
    },
    async readSkill() {
      return "";
    },
    async status() {
      return "ok";
    },
  };
}

test("maps query, type, use_case, task, and category accurately", () => {
  const mapped = mapSearchToolArguments({
    query: "  pdf convert  ",
    type: "skill",
    category: "documents-and-files",
    task: "  convert pdf  ",
    use_case: "  release summaries  ",
  });

  assert.deepEqual(mapped, {
    text: "pdf convert",
    filters: {
      kind: "skill",
      category: "documents-and-files",
      task: "convert pdf",
      useCase: "release summaries",
    },
  });
});

test("supports blank query with meaningful filters and accepts every valid category", () => {
  assert.deepEqual(
    mapSearchToolArguments({ query: "   ", category: "documents-and-files" }),
    { filters: { category: "documents-and-files" } },
  );
  assert.deepEqual(mapSearchToolArguments({ query: "", type: "belt" }), {
    filters: { kind: "belt" },
  });
  assert.deepEqual(
    mapSearchToolArguments({ query: "", task: "scan dependencies" }),
    { filters: { task: "scan dependencies" } },
  );
  assert.deepEqual(
    mapSearchToolArguments({ query: "", use_case: "verify links" }),
    { filters: { useCase: "verify links" } },
  );

  for (const category of CATEGORIES) {
    assert.deepEqual(mapSearchToolArguments({ query: "", category }), {
      filters: { category },
    });
  }
});

test("rejects unsupported filters, invalid categories, invalid types, and blank queries without filters", () => {
  assert.throws(() => mapSearchToolArguments(null), TypeError);
  assert.throws(() => mapSearchToolArguments([]), TypeError);
  assert.throws(
    () => mapSearchToolArguments({ query: "pdf", remote: true }),
    /Unsupported search filter: remote\. Allowed arguments: query, category, type, task, use_case\./,
  );
  assert.throws(
    () => mapSearchToolArguments({ query: "pdf", limit: 10, offset: 5 }),
    /Unsupported search filters: limit, offset\./,
  );
  assert.throws(
    () => mapSearchToolArguments({ query: "pdf", category: "made-up" }),
    /Unsupported category "made-up"\. Valid categories: .*software-development.*other/,
  );
  assert.throws(
    () => mapSearchToolArguments({ query: "", category: "   " }),
    /Unsupported category "   "\. Valid categories:/,
  );
  assert.throws(
    () => mapSearchToolArguments({ query: "pdf", type: "plugin" }),
    /Unsupported type filter "plugin"\. Expected one of: skill, tool, belt\./,
  );
  assert.throws(
    () => mapSearchToolArguments({ query: "   " }),
    /Search requires a non-blank query or at least one meaningful filter/,
  );
  assert.throws(
    () => mapSearchToolArguments({ query: "", task: "   ", use_case: "  " }),
    /Search requires a non-blank query or at least one meaningful filter/,
  );
  assert.throws(
    () => mapSearchToolArguments({ query: 123 }),
    /query must be a string/,
  );
  assert.throws(
    () => mapSearchToolArguments({ query: "", task: 42 }),
    /task must be a string/,
  );
  assert.throws(
    () => mapSearchToolArguments({ query: "", use_case: false }),
    /use_case must be a string/,
  );
});

test("bridges injected search backend inside createServer for combined filters, category browsing, inferred mismatches, paging, and repeatable order", async (t) => {
  const rawRoot = await mkdtemp(
    path.join(os.tmpdir(), "ct-toolbelts-search-args-"),
  );
  const root = await realpath(rawRoot);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const index = await createFixtureIndex();
  const capturedSessions = [];
  const server = await createServer({
    backend: makeStubBackend(index, capturedSessions),
    root,
    sessionId: "search-args-test",
  });

  const callSearch = async (id, args) => {
    const response = await server.handle({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "search", arguments: args },
    });
    return response;
  };

  // 1. Combined filters: query + type + category + task + use_case
  const combinedResponse = await callSearch(1, {
    query: "pdf",
    type: "skill",
    category: "documents-and-files",
    task: "convert pdf",
    use_case: "release summaries",
  });
  assert.equal(combinedResponse.result.isError, undefined);
  const combinedSession = capturedSessions.at(-1);
  assert.equal(combinedSession.result.total, 1);
  assert.deepEqual(
    combinedSession.result.hits.map((hit) => hit.id),
    ["skill:pdf-notes"],
  );
  assert.equal(combinedSession.details("skill:pdf-notes")?.kind.value, "skill");

  // 2. Category browsing with a blank query and paging over mixed entry kinds
  const browseResponse = await callSearch(2, {
    query: "",
    category: "documents-and-files",
  });
  assert.equal(browseResponse.result.isError, undefined);
  const browseSession = capturedSessions.at(-1);
  assert.equal(browseSession.result.total, 5);
  assert.equal(browseSession.result.hits.length, 5);
  assert.equal(browseSession.result.nextOffset, undefined);
  assert.deepEqual(
    browseSession.result.hits.map((hit) => hit.id),
    [
      "belt:pdf-suite",
      "skill:doc-lint",
      "skill:file-archive",
      "skill:pdf-notes",
      "tool:pdf-render",
    ],
  );

  // Paging through a local query session with explicit page size
  const pagedBrowse = startIndexedSearch(
    index,
    { query: "", category: "documents-and-files" },
    { limit: 2 },
  );
  const page1 = pagedBrowse.result;
  const page2 = pagedBrowse.nextPage(page1);
  const page3 = pagedBrowse.nextPage(page2);
  const page4 = pagedBrowse.nextPage(page3);
  assert.deepEqual(
    [
      ...page1.hits.map((h) => h.id),
      ...page2.hits.map((h) => h.id),
      ...page3.hits.map((h) => h.id),
    ],
    [
      "belt:pdf-suite",
      "skill:doc-lint",
      "skill:file-archive",
      "skill:pdf-notes",
      "tool:pdf-render",
    ],
  );
  assert.equal(page1.nextOffset, 2);
  assert.equal(page2.nextOffset, 4);
  assert.equal(page3.nextOffset, undefined);
  assert.equal(page4, undefined);

  // 3. Inferred mismatch: wrongly guessed category hides the belt whose category was worked out
  const mismatchResponse = await callSearch(3, {
    query: "pdf convert",
    category: "security",
  });
  assert.equal(mismatchResponse.result.isError, undefined);
  const mismatchSession = capturedSessions.at(-1);
  assert.equal(mismatchSession.result.total, 0);
  assert.equal(mismatchSession.result.hidden.total, 3);
  const hiddenBelt = mismatchSession.result.hidden.best.find(
    (item) => item.id === "belt:pdf-suite",
  );
  assert.ok(hiddenBelt);
  assert.deepEqual(hiddenBelt.hiddenBy, ["category"]);
  assert.match(hiddenBelt.line, /documents-and-files \(worked out\)/);
  assert.equal(
    mismatchSession.details("belt:pdf-suite")?.category?.origin,
    "worked-out",
  );

  // 4. Repeatable order across repeated identical searches
  await callSearch(4, { query: "pdf" });
  const firstRun = capturedSessions.at(-1).result;
  await callSearch(5, { query: "pdf" });
  const secondRun = capturedSessions.at(-1).result;
  assert.deepEqual(secondRun, firstRun);

  // 5. Invalid category rejected via MCP server tool call without mutating index or adding a session
  const sessionsBeforeError = capturedSessions.length;
  const badCategoryResponse = await callSearch(6, {
    query: "pdf",
    category: "not-a-category",
  });
  assert.equal(badCategoryResponse.result.isError, true);
  assert.match(
    badCategoryResponse.result.content[0].text,
    /Unsupported category "not-a-category"/,
  );
  assert.equal(capturedSessions.length, sessionsBeforeError);

  // 6. Optional initial pageOptions parameter works on startIndexedSearch without touching args
  const pagedSession = startIndexedSearch(
    index,
    { query: "", category: "documents-and-files" },
    { limit: 2, offset: 1 },
  );
  assert.equal(pagedSession.result.total, 5);
  assert.deepEqual(
    pagedSession.result.hits.map((hit) => hit.id),
    ["skill:doc-lint", "skill:file-archive"],
  );
  assert.equal(pagedSession.result.nextOffset, 3);
});
