import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";
const FP_4 =
  "sha256:4444444444444444444444444444444444444444444444444444444444444444";

function fileDeps(text) {
  const bytes = new TextEncoder().encode(text);
  return {
    async openFile() {
      return {
        isFile: true,
        chunks: (async function* () {
          yield bytes;
        })(),
      };
    },
    async fetch() {
      throw new Error("fetch must not be called for file previews");
    },
  };
}

function linkDeps(text, status = 200) {
  const bytes = new TextEncoder().encode(text);
  return {
    async openFile() {
      throw new Error("openFile must not be called for link previews");
    },
    async fetch() {
      return new Response(bytes, { status });
    },
  };
}

function extractSummaryCounts(html) {
  const sectionMatch =
    /<section aria-label="Preview summary">([\s\S]*?)<\/section>/.exec(html);
  assert.ok(sectionMatch, "expected Preview summary section");
  const section = sectionMatch[1];
  const skillsMatch = /<dt>Skills<\/dt><dd>(\d+)<\/dd>/.exec(section);
  const serversMatch = /<dt>Servers<\/dt><dd>(\d+)<\/dd>/.exec(section);
  const toolsMatch = /<dt>Named tools<\/dt><dd>(\d+)<\/dd>/.exec(section);
  assert.ok(skillsMatch, "expected Skills count in summary");
  assert.ok(serversMatch, "expected Servers count in summary");
  assert.ok(toolsMatch, "expected Named tools count in summary");
  return {
    skills: Number(skillsMatch[1]),
    servers: Number(serversMatch[1]),
    tools: Number(toolsMatch[1]),
    section,
  };
}

function extractListedTableInventory(html) {
  const tbodyMatch = /<tbody>([\s\S]*?)<\/tbody>/.exec(html);
  assert.ok(tbodyMatch, "expected preview items tbody");
  const rows = [
    ...tbodyMatch[1].matchAll(
      /<tr><td>(skill|tool)<\/td><td>([^<]+)<\/td><td>([\s\S]*?)<\/td><\/tr>/g,
    ),
  ];
  const skills = [];
  const tools = [];
  const servers = new Set();
  for (const [, kind, name, details] of rows) {
    if (kind === "skill") {
      skills.push(name);
    } else {
      tools.push(name);
      const serverMatch = /<dt>Server<\/dt><dd>([^<]+)<\/dd>/.exec(details);
      assert.ok(serverMatch, "expected Server detail on tool row");
      servers.add(serverMatch[1]);
    }
  }
  return { skills, tools, servers };
}

test("tool-only belt with multiple tools on one server reports separate counts", async () => {
  const yaml = `format_version: 1
name: tool-only-belt
version: 1.0.0
description: Tool server with three named tools.
items:
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.0.0
    tools:
      - name: check_links
        fingerprint: ${FP_1}
      - name: check_headers
        fingerprint: ${FP_2}
      - name: check_images
        fingerprint: ${FP_3}
`;
  const result = await previewImport(
    { kind: "file", path: "/fixture/tool-only.yaml" },
    fileDeps(yaml),
  );
  assert.equal(result.status, "preview");

  const view = importReviewView(result);
  const html = renderPage(view);
  const summary = extractSummaryCounts(html);
  const listed = extractListedTableInventory(html);

  assert.equal(summary.skills, 0);
  assert.equal(summary.servers, 1);
  assert.equal(summary.tools, 3);
  assert.match(
    summary.section,
    /You are reviewing 0 skills, 1 server, and 3 named tools\./,
  );
  assert.equal(
    view.announcement,
    "Preview ready for tool-only-belt 1.0.0: 3 items (0 skills, 1 server, and 3 named tools).",
  );

  // Rendered totals agree with the listed names
  assert.equal(listed.skills.length, summary.skills);
  assert.equal(listed.servers.size, summary.servers);
  assert.equal(listed.tools.length, summary.tools);
  assert.deepEqual(listed.tools, [
    "check_links",
    "check_headers",
    "check_images",
  ]);
  assert.deepEqual([...listed.servers], ["site-tools"]);

  // Full per-item details and form binding remain intact
  assert.ok(html.includes("npm:@example-org/site-tools@1.0.0"));
  assert.ok(html.includes(FP_1));
  assert.ok(html.includes(FP_2));
  assert.ok(html.includes(FP_3));
  const binding = importPreviewBinding(result);
  assert.ok(html.includes(`name="previewId" value="${binding}"`));

  // Continue succeeds with valid binding, rejects invalid binding, and cancel still works
  const allowed = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [binding] },
    result,
  );
  assert.equal(allowed.status, "continue");
  assert.equal(allowed.previewId, binding);

  const denied = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: ["stale-id"] },
    result,
  );
  assert.equal(denied.status, "refreshed");
  assert.equal(denied.reason, "invalid-preview-binding");

  const cancelled = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    result,
  );
  assert.equal(cancelled.status, "cancelled");
});

test("mixed belt shows accurate counts for skills, servers, and named tools", async () => {
  const yaml = `format_version: 1
name: mixed-belt
version: 2.1.0
description: Skills and tool servers together.
items:
  - kind: skill
    name: lint-docs
    repo: github.com/example-org/docs-skills
    path: skills/lint-docs
    commit: ${COMMIT_A}
  - kind: skill
    name: format-docs
    repo: github.com/example-org/docs-skills
    path: skills/format-docs
    commit: ${COMMIT_B}
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@2.1.0
    tools:
      - name: check_links
        fingerprint: ${FP_1}
      - name: check_headers
        fingerprint: ${FP_2}
      - name: check_alt_text
        fingerprint: ${FP_3}
  - kind: tool
    server: search-tools
    url: https://search.example.org/mcp
    tools:
      - name: query_index
        fingerprint: ${FP_4}
`;
  const result = await previewImport(
    { kind: "file", path: "/fixture/mixed.yaml" },
    fileDeps(yaml),
  );
  assert.equal(result.status, "preview");

  const view = importReviewView(result);
  const update = renderUpdate(view);
  const summary = extractSummaryCounts(update.main);
  const listed = extractListedTableInventory(update.main);

  assert.equal(summary.skills, 2);
  assert.equal(summary.servers, 2);
  assert.equal(summary.tools, 4);
  assert.match(
    summary.section,
    /You are reviewing 2 skills, 2 servers, and 4 named tools\./,
  );
  assert.equal(
    update.announcement,
    "Preview ready for mixed-belt 2.1.0: 6 items (2 skills, 2 servers, and 4 named tools).",
  );

  // Totals agree with listed names
  assert.equal(listed.skills.length, summary.skills);
  assert.equal(listed.servers.size, summary.servers);
  assert.equal(listed.tools.length, summary.tools);
  assert.deepEqual(listed.skills, ["lint-docs", "format-docs"]);
  assert.deepEqual(listed.tools, [
    "check_links",
    "check_headers",
    "check_alt_text",
    "query_index",
  ]);
  assert.deepEqual([...listed.servers], ["site-tools", "search-tools"]);

  // Full per-item details remain present
  assert.ok(update.main.includes("github.com/example-org/docs-skills"));
  assert.ok(update.main.includes(COMMIT_A));
  assert.ok(update.main.includes(COMMIT_B));
  assert.ok(update.main.includes("npm:@example-org/site-tools@2.1.0"));
  assert.ok(update.main.includes("https://search.example.org/mcp"));
  assert.ok(update.main.includes("Preview items (6)"));
  assert.ok(
    update.main.includes(
      `name="previewId" value="${importPreviewBinding(result)}"`,
    ),
  );

  const cancelled = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    result,
  );
  assert.equal(cancelled.status, "cancelled");
});

test("same tool name on two different servers is counted separately", async () => {
  const yaml = `format_version: 1
name: shared-tool-name
version: 1.0.0
items:
  - kind: tool
    server: server-alpha
    url: https://alpha.example.org/mcp
    tools:
      - name: search
        fingerprint: ${FP_1}
      - name: fetch_page
        fingerprint: ${FP_2}
  - kind: tool
    server: server-beta
    url: https://beta.example.org/mcp
    tools:
      - name: search
        fingerprint: ${FP_3}
`;
  const result = await previewImport(
    { kind: "link", url: "https://example.org/belts/shared-tool-name.yaml" },
    linkDeps(yaml),
  );
  assert.equal(result.status, "preview");

  const view = importReviewView(result);
  const html = renderPage(view);
  const summary = extractSummaryCounts(html);
  const listed = extractListedTableInventory(html);

  assert.equal(summary.skills, 0);
  assert.equal(summary.servers, 2);
  assert.equal(summary.tools, 3);
  assert.match(
    summary.section,
    /You are reviewing 0 skills, 2 servers, and 3 named tools\./,
  );
  assert.equal(
    view.announcement,
    "Preview ready for shared-tool-name 1.0.0: 3 items (0 skills, 2 servers, and 3 named tools).",
  );

  assert.equal(listed.skills.length, summary.skills);
  assert.equal(listed.servers.size, summary.servers);
  assert.equal(listed.tools.length, summary.tools);
  assert.deepEqual(listed.tools, ["search", "fetch_page", "search"]);
  assert.deepEqual([...listed.servers], ["server-alpha", "server-beta"]);

  const cancelled = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    result,
  );
  assert.equal(cancelled.status, "cancelled");
});

test("invalid preview omits inventory summary and continue action, and cancel still works", async () => {
  const duplicateToolYaml = `format_version: 1
name: duplicate-tool-belt
version: 1.0.0
items:
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.0.0
    tools:
      - name: check_links
        fingerprint: ${FP_1}
      - name: check_links
        fingerprint: ${FP_2}
`;
  const result = await previewImport(
    { kind: "file", path: "/fixture/invalid.yaml" },
    fileDeps(duplicateToolYaml),
  );
  assert.equal(result.status, "invalid");
  assert.ok(result.problems.length > 0);

  const view = importReviewView(result);
  const html = renderPage(view);

  assert.match(html, /Belt is invalid/);
  assert.ok(!html.includes('aria-label="Preview summary"'));
  assert.ok(!html.includes("named tool"));
  assert.ok(!html.includes(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.ok(html.includes(IMPORT_REVIEW_CANCEL_ACTION));
  assert.match(view.announcement ?? "", /^Belt is invalid:/);

  const denied = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: ["any-id"] },
    result,
  );
  assert.equal(denied.status, "refreshed");
  assert.equal(denied.reason, "not-previewable");

  const cancelled = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    result,
  );
  assert.equal(cancelled.status, "cancelled");
});

test("counts are derived from the reviewed belt even if rows differ", () => {
  const result = {
    status: "preview",
    belt: {
      format_version: 1,
      name: "belt-source-check",
      version: "0.1.0",
      items: [
        {
          kind: "tool",
          server: "only-server",
          url: "https://only.example.org/mcp",
          tools: [
            { name: "alpha", fingerprint: FP_1 },
            { name: "beta", fingerprint: FP_2 },
          ],
        },
      ],
    },
    text: "format_version: 1\nname: belt-source-check\nversion: 0.1.0\n",
    description: null,
    rows: [],
  };

  const view = importReviewView(result);
  const html = renderPage(view);
  const summary = extractSummaryCounts(html);

  assert.equal(summary.skills, 0);
  assert.equal(summary.servers, 1);
  assert.equal(summary.tools, 2);
  assert.match(
    view.announcement ?? "",
    /\(0 skills, 1 server, and 2 named tools\)\.$/,
  );
});
