import test from "node:test";
import assert from "node:assert/strict";
import {
  LOCAL_ONLY_LABEL,
  importProviderSummarySection,
  importReviewByProviderView,
  summarizeImportByProvider,
  summarizeImportRowsByProvider,
} from "../packages/picker/src/import-review-by-provider.ts";
import { importReviewView } from "../packages/picker/src/import-review-screen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = `${"a".repeat(12)}${"1".repeat(28)}`;
const COMMIT_B = `${"a".repeat(12)}${"2".repeat(28)}`;
const COMMIT_C = "c".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;

function skill(name, repo, path, commit, provider = "") {
  return {
    kind: "skill",
    name,
    provider: provider || repo.split("/")[1] || "",
    repo,
    path,
    commit,
  };
}

function tool(server, toolName, address, fingerprint = FP_1) {
  return {
    kind: "tool",
    server,
    tool: toolName,
    fingerprint,
    address,
  };
}

function makePreview(rows, name = "sample-belt", version = "1.0.0") {
  return {
    status: "preview",
    belt: {
      format_version: 1,
      name,
      version,
      items: [],
    },
    text: `name: ${name}\nversion: ${version}\n`,
    description: "Synthetic preview for provider summary tests.",
    rows,
  };
}

test("groups mixed owners and preserves distinct repos, folders, revisions, and row references", () => {
  const rows = [
    skill("same-name", "github.com/acme/alpha", "skills/one", COMMIT_A),
    skill("same-name", "github.com/beta/gamma", "skills/two", COMMIT_C),
    skill("other-name", "github.com/Acme/alpha", "skills/one", COMMIT_A),
    skill("third-name", "github.com/acme/beta", "skills/three", COMMIT_A),
  ];

  const summary = summarizeImportRowsByProvider(rows);
  assert.equal(summary.totalRows, 4);
  assert.equal(summary.toolServers.length, 0);
  assert.equal(summary.skillOwners.length, 2);

  assert.deepEqual(summary.skillOwners[0], {
    owner: "acme",
    repositories: [
      "github.com/acme/alpha",
      "github.com/Acme/alpha",
      "github.com/acme/beta",
    ],
    folders: ["skills/one", "skills/three"],
    revisions: [COMMIT_A],
    rows: [
      {
        rowPosition: 1,
        rowRef: "row-1",
        repo: "github.com/acme/alpha",
        folder: "skills/one",
        commit: COMMIT_A,
      },
      {
        rowPosition: 3,
        rowRef: "row-3",
        repo: "github.com/Acme/alpha",
        folder: "skills/one",
        commit: COMMIT_A,
      },
      {
        rowPosition: 4,
        rowRef: "row-4",
        repo: "github.com/acme/beta",
        folder: "skills/three",
        commit: COMMIT_A,
      },
    ],
  });

  assert.deepEqual(summary.skillOwners[1], {
    owner: "beta",
    repositories: ["github.com/beta/gamma"],
    folders: ["skills/two"],
    revisions: [COMMIT_C],
    rows: [
      {
        rowPosition: 2,
        rowRef: "row-2",
        repo: "github.com/beta/gamma",
        folder: "skills/two",
        commit: COMMIT_C,
      },
    ],
  });
});

test("keeps two commits in the same repository distinct with exact row references around tools", () => {
  const rows = [
    skill("first", "github.com/acme/skills", "skills/a", COMMIT_A),
    tool("local-tools", "check", null, FP_1),
    skill("second", "github.com/acme/skills", "skills/b", COMMIT_B),
    skill("third", "github.com/acme/skills", "skills/a", COMMIT_A),
  ];

  const summary = summarizeImportRowsByProvider(rows);
  assert.equal(summary.skillOwners.length, 1);
  assert.deepEqual(summary.skillOwners[0].repositories, [
    "github.com/acme/skills",
  ]);
  assert.deepEqual(summary.skillOwners[0].folders, ["skills/a", "skills/b"]);
  assert.deepEqual(summary.skillOwners[0].revisions, [COMMIT_A, COMMIT_B]);
  assert.deepEqual(
    summary.skillOwners[0].rows.map((row) => [
      row.rowPosition,
      row.rowRef,
      row.commit,
    ]),
    [
      [1, "row-1", COMMIT_A],
      [3, "row-3", COMMIT_B],
      [4, "row-4", COMMIT_A],
    ],
  );
});

test("keeps repeated tool names separate in the tool servers section with supplied address or local-only label", () => {
  const rows = [
    tool("server-a", "search", "https://tools.example.com/mcp", FP_1),
    tool("server-a", "search", null, FP_2),
    tool("server-b", "search", "   ", FP_3),
    skill("helper", "github.com/acme/skills", "skills/helper", COMMIT_A),
  ];

  const summary = summarizeImportRowsByProvider(rows);
  assert.equal(summary.skillOwners.length, 1);
  assert.equal(summary.toolServers.length, 2);

  assert.deepEqual(summary.toolServers[0], {
    server: "server-a",
    addresses: ["https://tools.example.com/mcp", LOCAL_ONLY_LABEL],
    rows: [
      {
        rowPosition: 1,
        rowRef: "row-1",
        server: "server-a",
        tool: "search",
        address: "https://tools.example.com/mcp",
        addressLabel: "https://tools.example.com/mcp",
        fingerprint: FP_1,
      },
      {
        rowPosition: 2,
        rowRef: "row-2",
        server: "server-a",
        tool: "search",
        address: null,
        addressLabel: LOCAL_ONLY_LABEL,
        fingerprint: FP_2,
      },
    ],
  });

  assert.deepEqual(summary.toolServers[1], {
    server: "server-b",
    addresses: [LOCAL_ONLY_LABEL],
    rows: [
      {
        rowPosition: 3,
        rowRef: "row-3",
        server: "server-b",
        tool: "search",
        address: null,
        addressLabel: LOCAL_ONLY_LABEL,
        fingerprint: FP_3,
      },
    ],
  });

  const html = renderNodes([importProviderSummarySection(rows)]);
  assert.match(html, /Tool servers \(2\)/);
  assert.match(html, /Row 1 \(row-1\)/);
  assert.match(html, /Row 2 \(row-2\)/);
  assert.match(html, /Row 3 \(row-3\)/);
  assert.match(html, /https:\/\/tools\.example\.com\/mcp/);
  assert.match(html, /Local only/);
  assert.match(html, /Skill providers \(1\)/);
});

test("handles a failed preview followed by a valid preview without stale state and keeps full review intact", () => {
  const failedResult = {
    status: "failed",
    reason: "timed-out",
    message: "Import timed out.",
  };

  assert.equal(summarizeImportByProvider(failedResult), null);
  const failedView = importReviewByProviderView(failedResult);
  const baseFailedView = importReviewView(failedResult);
  assert.deepEqual(failedView, baseFailedView);
  assert.doesNotMatch(renderNodes(failedView.body), /Summary by provider/);

  const validRows = [
    skill("check", "github.com/acme/checks", "skills/check", COMMIT_A),
    tool("runner", "run_check", null, FP_1),
  ];
  const validPreview = {
    ...makePreview(validRows),
    trusted: true,
    approved: true,
  };

  const summary = summarizeImportByProvider(validPreview);
  assert.equal(summary.totalRows, 2);
  assert.equal(summary.skillOwners.length, 1);
  assert.equal(summary.toolServers.length, 1);

  const combinedView = importReviewByProviderView(validPreview, {
    previewId: "preview-123",
  });
  const baseValidView = importReviewView(validPreview, {
    previewId: "preview-123",
  });

  assert.equal(combinedView.title, baseValidView.title);
  assert.equal(combinedView.announcement, baseValidView.announcement);

  const combinedHtml = renderNodes(combinedView.body);
  assert.match(combinedHtml, /Preview items \(2\)/);
  assert.match(combinedHtml, /Summary by provider/);
  assert.match(combinedHtml, /Skill providers \(1\)/);
  assert.match(combinedHtml, /Tool servers \(1\)/);
  assert.match(combinedHtml, /Row 1 \(row-1\)/);
  assert.match(combinedHtml, /Row 2 \(row-2\)/);
  assert.match(combinedHtml, /Continue to review/);
  assert.match(combinedHtml, /preview-123/);
  assert.match(combinedHtml, /Cancel import/);
  assert.doesNotMatch(combinedHtml, /trusted":true|approved":true/);

  const baseHtml = renderNodes(baseValidView.body);
  assert.ok(combinedHtml.includes("<table>"));
  assert.ok(baseHtml.includes("<table>"));
  const tableSnippet = baseHtml.slice(
    baseHtml.indexOf("<table>"),
    baseHtml.indexOf("</table>") + "</table>".length,
  );
  assert.ok(combinedHtml.includes(tableSnippet));

  // A subsequent failed preview again produces no provider summary.
  assert.equal(summarizeImportByProvider(failedResult), null);
  assert.doesNotMatch(
    renderNodes(importReviewByProviderView(failedResult).body),
    /Summary by provider/,
  );
});

test("returns null summary for invalid and empty previews and escapes untrusted text", () => {
  const invalidResult = {
    status: "invalid",
    problems: [
      { line: 2, field: "name", message: "Missing name", fix: "Add a name" },
    ],
  };
  assert.equal(summarizeImportByProvider(invalidResult), null);
  assert.deepEqual(
    importReviewByProviderView(invalidResult),
    importReviewView(invalidResult),
  );

  const emptyPreview = makePreview([]);
  assert.equal(importProviderSummarySection(emptyPreview.rows), null);
  assert.deepEqual(
    importReviewByProviderView(emptyPreview),
    importReviewView(emptyPreview),
  );

  const dirtyRows = [
    skill(
      "<script>alert(1)</script>",
      "github.com/acme\u202e/skills",
      "skills/<b>x</b>",
      COMMIT_A,
    ),
    tool("srv\u200e", "tool<x>", "https://example.com/\u202e?a=1&b=2", FP_1),
  ];
  const html = renderNodes([importProviderSummarySection(dirtyRows)]);
  assert.doesNotMatch(html, /<script>|\u202e|\u200e|<b>/);
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(html, /a=1&amp;b=2/);
});
