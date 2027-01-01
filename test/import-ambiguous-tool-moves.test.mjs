import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import {
  compareImportReviewServerRegrouping,
  formatImportReviewServerRegroupingText,
} from "../packages/picker/src/import-review-server-regrouping.ts";
import {
  compareImportReviewToolRenames,
  importReviewToolRenamesView,
} from "../packages/picker/src/import-review-tool-renames.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;
const FP_D = `sha256:${"d".repeat(64)}`;
const SHARED_ADDRESS = "https://shared.example/mcp";

function belt(name, items) {
  return JSON.stringify({ format_version: 1, name, version: "1.0.0", items });
}

function tool(server, address, tools) {
  return {
    kind: "tool",
    server,
    ...(address.startsWith("npm:") ? { package: address } : { url: address }),
    tools,
  };
}

function offlineDeps(text) {
  const bytes = new TextEncoder().encode(text);
  return {
    async openFile() {
      return {
        isFile: true,
        chunks: (async function* () {
          yield bytes.slice(0, 41);
          yield bytes.slice(41);
        })(),
      };
    },
    async fetch() {
      throw new Error("fetch must not be called");
    },
  };
}

async function preview(text) {
  return previewImport(
    { kind: "file", path: "synthetic.yaml" },
    offlineDeps(text),
  );
}

test("keeps every ambiguous tool position visible across regrouping and rename comparisons", async () => {
  const previousText = belt("previous", [
    tool("stable-server", SHARED_ADDRESS, [
      { name: "keep_exact", fingerprint: FP_A },
    ]),
    tool("old-move-server", "npm:old-tools@1.0.0", [
      { name: "move_me", fingerprint: FP_C },
    ]),
    tool("old-repeat-a", SHARED_ADDRESS, [
      { name: "repeat_name", fingerprint: FP_B },
    ]),
    tool("old-repeat-b", SHARED_ADDRESS, [
      { name: "repeat_name", fingerprint: FP_D },
    ]),
  ]);
  const currentText = belt("current", [
    tool("stable-server", SHARED_ADDRESS, [
      { name: "keep_exact", fingerprint: FP_A },
    ]),
    tool("new-move-server", "npm:new-tools@2.0.0", [
      { name: "move_me", fingerprint: FP_C },
    ]),
    tool("new-repeat-a", SHARED_ADDRESS, [
      { name: "repeat_name", fingerprint: FP_A },
    ]),
    tool("new-repeat-b", SHARED_ADDRESS, [
      { name: "repeat_name", fingerprint: FP_C },
    ]),
  ]);
  const previous = await preview(previousText);
  const current = await preview(currentText);
  assert.equal(previous.status, "preview");
  assert.equal(current.status, "preview");

  const previousBefore = structuredClone(previous);
  const currentBefore = structuredClone(current);
  const pair = (oldResult, newResult) => ({
    regrouping: compareImportReviewServerRegrouping(
      { label: "previous.yaml", result: oldResult },
      { label: "current.yaml", result: newResult },
    ),
    renames: compareImportReviewToolRenames(
      { label: "previous.yaml", result: oldResult },
      { label: "current.yaml", result: newResult },
    ),
  });

  const forward = pair(previous, current);
  assert.equal(forward.regrouping.status, "compared");
  assert.equal(forward.regrouping.readOnly, true);
  assert.equal(forward.regrouping.requiresFullReview, true);
  assert.deepEqual(
    forward.regrouping.exactMatches.map(({ server, tool: name }) => [
      server,
      name,
    ]),
    [["stable-server", "keep_exact"]],
  );
  assert.deepEqual(
    forward.regrouping.uniqueMoves.map(
      ({ tool: name, previous: old, current: next }) => [
        name,
        old.server,
        next.server,
      ],
    ),
    [["move_me", "old-move-server", "new-move-server"]],
  );
  assert.equal(forward.regrouping.ambiguousMoves.length, 1);
  assert.deepEqual(
    forward.regrouping.ambiguousMoves[0].previous.map((row) => row.server),
    ["old-repeat-a", "old-repeat-b"],
  );
  assert.deepEqual(
    forward.regrouping.ambiguousMoves[0].current.map((row) => row.server),
    ["new-repeat-a", "new-repeat-b"],
  );

  const regroupingText = formatImportReviewServerRegroupingText(
    forward.regrouping,
  );
  assert.match(regroupingText, /Exact server and tool matches: 1/);
  assert.match(regroupingText, /Uniquely matched possible moves:/);
  assert.match(regroupingText, /Ambiguous repetitions \(not paired\):/);
  for (const name of ["move_me", "repeat_name"]) {
    assert.ok(
      regroupingText.includes(name),
      `missing ${name} in regrouping text`,
    );
  }
  for (const server of [
    "old-move-server",
    "new-move-server",
    "old-repeat-a",
    "old-repeat-b",
    "new-repeat-a",
    "new-repeat-b",
  ]) {
    assert.ok(
      regroupingText.includes(server),
      `missing ${server} in regrouping text`,
    );
  }

  const renameHtml = renderPage(importReviewToolRenamesView(forward.renames));
  assert.equal(forward.renames.status, "compared");
  assert.equal(forward.renames.readOnly, true);
  assert.equal(forward.renames.requiresFullReview, true);
  assert.equal(forward.renames.candidates.length, 5);
  assert.deepEqual(
    forward.renames.candidates
      .filter(({ previous: old }) => old.tool === "repeat_name")
      .map(({ previous: old, current: next }) => [old.server, next.server]),
    [
      ["old-repeat-a", "new-repeat-a"],
      ["old-repeat-a", "new-repeat-b"],
      ["old-repeat-b", "new-repeat-a"],
      ["old-repeat-b", "new-repeat-b"],
    ],
  );
  for (const server of [
    "stable-server",
    "old-move-server",
    "new-move-server",
    "old-repeat-a",
    "old-repeat-b",
    "new-repeat-a",
    "new-repeat-b",
  ]) {
    assert.ok(
      renameHtml.includes(server),
      `missing ${server} in rename comparison`,
    );
  }
  for (const phrase of [
    "Possible counterparts",
    "Previous tools without a candidate",
    "Replacement tools without a candidate",
    "no prior choice carries forward",
  ]) {
    assert.ok(
      renameHtml.includes(phrase),
      `missing ${phrase} in rename comparison`,
    );
  }

  const reversed = pair(current, previous);
  assert.deepEqual(
    reversed.regrouping.exactMatches.map(({ server, tool: name }) => [
      server,
      name,
    ]),
    [["stable-server", "keep_exact"]],
  );
  assert.deepEqual(
    reversed.regrouping.uniqueMoves.map(
      ({ tool: name, previous: old, current: next }) => [
        name,
        old.server,
        next.server,
      ],
    ),
    [["move_me", "new-move-server", "old-move-server"]],
  );
  assert.deepEqual(
    reversed.regrouping.ambiguousMoves[0].previous.map((row) => row.server),
    ["new-repeat-a", "new-repeat-b"],
  );
  assert.deepEqual(
    reversed.regrouping.ambiguousMoves[0].current.map((row) => row.server),
    ["old-repeat-a", "old-repeat-b"],
  );
  assert.equal(reversed.renames.candidates.length, 5);
  assert.equal(
    formatImportReviewServerRegroupingText(reversed.regrouping).includes(
      "new-repeat-b",
    ),
    true,
  );
  assert.ok(
    renderPage(importReviewToolRenamesView(reversed.renames)).includes(
      "old-repeat-b",
    ),
  );

  const reorderedPrevious = await preview(
    belt("previous", [
      tool("old-repeat-b", SHARED_ADDRESS, [
        { name: "repeat_name", fingerprint: FP_D },
      ]),
      tool("old-move-server", "npm:old-tools@1.0.0", [
        { name: "move_me", fingerprint: FP_C },
      ]),
      tool("stable-server", SHARED_ADDRESS, [
        { name: "keep_exact", fingerprint: FP_A },
      ]),
      tool("old-repeat-a", SHARED_ADDRESS, [
        { name: "repeat_name", fingerprint: FP_B },
      ]),
    ]),
  );
  const reorderedCurrent = await preview(
    belt("current", [
      tool("new-repeat-b", SHARED_ADDRESS, [
        { name: "repeat_name", fingerprint: FP_C },
      ]),
      tool("new-repeat-a", SHARED_ADDRESS, [
        { name: "repeat_name", fingerprint: FP_A },
      ]),
      tool("new-move-server", "npm:new-tools@2.0.0", [
        { name: "move_me", fingerprint: FP_C },
      ]),
      tool("stable-server", SHARED_ADDRESS, [
        { name: "keep_exact", fingerprint: FP_A },
      ]),
    ]),
  );
  const reordered = pair(reorderedPrevious, reorderedCurrent);
  assert.deepEqual(
    reordered.regrouping.exactMatches.map(({ server, tool: name }) => [
      server,
      name,
    ]),
    [["stable-server", "keep_exact"]],
  );
  assert.deepEqual(
    reordered.regrouping.uniqueMoves.map(
      ({ tool: name, previous: old, current: next }) => [
        name,
        old.server,
        next.server,
      ],
    ),
    [["move_me", "old-move-server", "new-move-server"]],
  );
  assert.deepEqual(
    reordered.regrouping.ambiguousMoves[0].previous
      .map((row) => row.server)
      .sort(),
    ["old-repeat-a", "old-repeat-b"],
  );
  assert.deepEqual(
    reordered.regrouping.ambiguousMoves[0].current
      .map((row) => row.server)
      .sort(),
    ["new-repeat-a", "new-repeat-b"],
  );
  assert.equal(reordered.renames.candidates.length, 5);
  assert.equal(
    reordered.renames.candidates.filter(
      ({ previous: old }) => old.tool === "repeat_name",
    ).length,
    4,
  );

  const previousBinding = importPreviewBinding(previous);
  const currentBinding = importPreviewBinding(current);
  assert.notEqual(previousBinding, currentBinding);
  const staleDecision = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [previousBinding],
    },
    current,
  );
  assert.equal(staleDecision.status, "refreshed");
  assert.equal(staleDecision.reason, "invalid-preview-binding");
  const currentDecision = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [currentBinding],
    },
    current,
  );
  assert.equal(currentDecision.status, "continue");
  assert.equal(currentDecision.preview, current);
  assert.deepEqual(previous, previousBefore);
  assert.deepEqual(current, currentBefore);
});
