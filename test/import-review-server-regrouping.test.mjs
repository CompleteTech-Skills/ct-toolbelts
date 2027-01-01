import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import {
  compareImportReviewServerRegrouping,
  formatImportReviewServerRegroupingText,
  importReviewServerRegroupingView,
} from "../packages/picker/src/import-review-server-regrouping.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;
const FP_D = `sha256:${"d".repeat(64)}`;

function belt(name, items) {
  return JSON.stringify({ format_version: 1, name, version: "1.0.0", items });
}

function tool(server, address, tools) {
  return {
    kind: "tool",
    server,
    ...(address.kind === "package"
      ? { package: address.value }
      : address.kind === "url"
        ? { url: address.value }
        : {}),
    tools,
  };
}

function skill(name, path = `skills/${name}`) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path,
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
}

function offlineDeps(text) {
  const bytes = new TextEncoder().encode(text);
  return {
    async openFile() {
      return {
        isFile: true,
        chunks: (async function* () {
          yield bytes.slice(0, 37);
          yield bytes.slice(37);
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

test("two servers exchanging tools are shown as unique possible moves with addresses and fingerprints", async () => {
  const previous = await preview(
    belt("before", [
      tool("alpha-srv", { kind: "package", value: "npm:alpha@1.0.0" }, [
        { name: "fetch_doc", fingerprint: FP_A },
        { name: "shared_keep", fingerprint: FP_C },
      ]),
      tool("beta-srv", { kind: "url", value: "https://beta.example/mcp" }, [
        { name: "send_note", fingerprint: FP_B },
      ]),
    ]),
  );
  const current = await preview(
    belt("after", [
      tool("alpha-srv", { kind: "package", value: "npm:alpha@1.0.0" }, [
        { name: "send_note", fingerprint: FP_B },
        { name: "shared_keep", fingerprint: FP_C },
      ]),
      tool("beta-srv", { kind: "url", value: "https://beta.example/mcp" }, [
        { name: "fetch_doc", fingerprint: FP_A },
      ]),
    ]),
  );

  const comparison = compareImportReviewServerRegrouping(
    { label: "before.yaml", result: previous },
    { label: "after.yaml", result: current },
  );

  assert.equal(comparison.status, "compared");
  assert.equal(comparison.readOnly, true);
  assert.equal(comparison.requiresFullReview, true);
  assert.equal(comparison.exactMatches.length, 1);
  assert.equal(comparison.exactMatches[0].tool, "shared_keep");
  assert.equal(comparison.uniqueMoves.length, 2);
  assert.equal(comparison.ambiguousMoves.length, 0);
  assert.equal(comparison.added.length, 0);
  assert.equal(comparison.removed.length, 0);

  const fetchMove = comparison.uniqueMoves.find((m) => m.tool === "fetch_doc");
  assert.ok(fetchMove);
  assert.equal(fetchMove.previous.server, "alpha-srv");
  assert.equal(fetchMove.previous.address, "npm:alpha@1.0.0");
  assert.equal(fetchMove.previous.fingerprint, FP_A);
  assert.equal(fetchMove.current.server, "beta-srv");
  assert.equal(fetchMove.current.address, "https://beta.example/mcp");
  assert.equal(fetchMove.current.fingerprint, FP_A);
  assert.equal(fetchMove.fingerprintChanged, false);

  const noteMove = comparison.uniqueMoves.find((m) => m.tool === "send_note");
  assert.ok(noteMove);
  assert.equal(noteMove.previous.server, "beta-srv");
  assert.equal(noteMove.current.server, "alpha-srv");
  assert.equal(noteMove.fingerprintChanged, false);

  const text = formatImportReviewServerRegroupingText(comparison);
  assert.match(text, /fetch_doc/);
  assert.match(text, /send_note/);
  assert.match(text, /alpha-srv/);
  assert.match(text, /beta-srv/);
  assert.match(text, /npm:alpha@1\.0\.0/);
  assert.match(text, /https:\/\/beta\.example\/mcp/);
  assert.match(text, new RegExp(FP_A));
  assert.match(text, new RegExp(FP_B));
  assert.match(text, /never.*interchangeable|not interchangeable/i);
});

test("duplicate unmatched tool names are separated into ambiguous repetitions without pairing", async () => {
  const previous = await preview(
    belt("before", [
      tool("old-1", { kind: "url", value: "https://old1.example/mcp" }, [
        { name: "search", fingerprint: FP_A },
      ]),
      tool("old-2", { kind: "url", value: "https://old2.example/mcp" }, [
        { name: "search", fingerprint: FP_B },
      ]),
      tool("old-3", { kind: "package", value: "npm:old3@1.0.0" }, [
        { name: "unique_move", fingerprint: FP_C },
        { name: "retired", fingerprint: FP_D },
      ]),
    ]),
  );
  const current = await preview(
    belt("after", [
      tool("new-1", { kind: "url", value: "https://new1.example/mcp" }, [
        { name: "search", fingerprint: FP_C },
      ]),
      tool("new-2", { kind: "package", value: "npm:new2@2.0.0" }, [
        { name: "search", fingerprint: FP_A },
      ]),
      tool("new-3", { kind: "package", value: "npm:new3@1.0.0" }, [
        { name: "unique_move", fingerprint: FP_C },
        { name: "brand_new", fingerprint: FP_D },
      ]),
    ]),
  );

  const comparison = compareImportReviewServerRegrouping(
    { label: "old.yaml", result: previous },
    { label: "new.yaml", result: current },
  );

  assert.equal(comparison.status, "compared");
  assert.deepEqual(
    comparison.uniqueMoves.map((m) => m.tool),
    ["unique_move"],
  );
  assert.equal(comparison.ambiguousMoves.length, 1);
  assert.equal(comparison.ambiguousMoves[0].tool, "search");
  assert.deepEqual(
    comparison.ambiguousMoves[0].previous.map((r) => r.server),
    ["old-1", "old-2"],
  );
  assert.deepEqual(
    comparison.ambiguousMoves[0].current.map((r) => r.server),
    ["new-1", "new-2"],
  );
  assert.deepEqual(
    comparison.removed.map((r) => r.tool),
    ["retired"],
  );
  assert.deepEqual(
    comparison.added.map((r) => r.tool),
    ["brand_new"],
  );

  const text = formatImportReviewServerRegroupingText(comparison);
  assert.match(text, /Ambiguous repetitions/i);
  assert.match(text, /Uniquely matched possible moves/i);
  assert.match(text, /Ordinary removals/i);
  assert.match(text, /Ordinary additions/i);
  assert.match(text, /retired/);
  assert.match(text, /brand_new/);
  assert.match(text, /old-1/);
  assert.match(text, /old-2/);
  assert.match(text, /new-1/);
  assert.match(text, /new-2/);
});

test("flags a fingerprint change during a move and preserves both old and new fingerprints", async () => {
  const previous = await preview(
    belt("before", [
      tool("srv-a", { kind: "package", value: "npm:tools@1.0.0" }, [
        { name: "deploy", fingerprint: FP_A },
      ]),
    ]),
  );
  const current = await preview(
    belt("after", [
      tool("srv-b", { kind: "package", value: "npm:tools@2.0.0" }, [
        { name: "deploy", fingerprint: FP_B },
      ]),
    ]),
  );

  const comparison = compareImportReviewServerRegrouping(
    { label: "v1.yaml", result: previous },
    { label: "v2.yaml", result: current },
  );

  assert.equal(comparison.status, "compared");
  assert.equal(comparison.uniqueMoves.length, 1);
  const move = comparison.uniqueMoves[0];
  assert.equal(move.tool, "deploy");
  assert.equal(move.fingerprintChanged, true);
  assert.equal(move.addressChanged, true);
  assert.equal(move.previous.fingerprint, FP_A);
  assert.equal(move.current.fingerprint, FP_B);

  const text = formatImportReviewServerRegroupingText(comparison);
  assert.match(text, /fingerprint changed/i);
  assert.match(text, new RegExp(FP_A));
  assert.match(text, new RegExp(FP_B));
});

test("handles one addressless server where allowed without claiming addresses match", async () => {
  const previous = await preview(
    belt("before", [
      tool("local-only", { kind: "none" }, [
        { name: "inspect_state", fingerprint: FP_A },
      ]),
    ]),
  );
  const current = await preview(
    belt("after", [
      tool("remote-host", { kind: "url", value: "https://host.example/mcp" }, [
        { name: "inspect_state", fingerprint: FP_A },
      ]),
    ]),
  );

  const comparison = compareImportReviewServerRegrouping(
    { label: "local.yaml", result: previous },
    { label: "remote.yaml", result: current },
  );

  assert.equal(comparison.status, "compared");
  assert.equal(comparison.uniqueMoves.length, 1);
  const move = comparison.uniqueMoves[0];
  assert.equal(move.previous.address, null);
  assert.equal(move.current.address, "https://host.example/mcp");
  assert.equal(move.addressChanged, true);
  assert.equal(move.fingerprintChanged, false);

  const text = formatImportReviewServerRegroupingText(comparison);
  assert.match(text, /Address not provided/);
  assert.match(text, /https:\/\/host\.example\/mcp/);
  assert.match(text, /local-only/);
  assert.match(text, /remote-host/);
});

test("pure row reordering produces exact matches only and no false moves", async () => {
  const previous = await preview(
    belt("same-belt", [
      skill("alpha-skill"),
      tool("srv-1", { kind: "package", value: "npm:s1@1.0.0" }, [
        { name: "one", fingerprint: FP_A },
        { name: "two", fingerprint: FP_B },
      ]),
      tool("srv-2", { kind: "url", value: "https://s2.example/mcp" }, [
        { name: "three", fingerprint: FP_C },
      ]),
    ]),
  );
  const current = await preview(
    belt("same-belt", [
      tool("srv-2", { kind: "url", value: "https://s2.example/mcp" }, [
        { name: "three", fingerprint: FP_C },
      ]),
      tool("srv-1", { kind: "package", value: "npm:s1@1.0.0" }, [
        { name: "two", fingerprint: FP_B },
        { name: "one", fingerprint: FP_A },
      ]),
      skill("alpha-skill"),
    ]),
  );

  const comparison = compareImportReviewServerRegrouping(
    { label: "before", result: previous },
    { label: "after", result: current },
  );

  assert.equal(comparison.status, "compared");
  assert.equal(comparison.exactMatches.length, 3);
  assert.equal(comparison.reordered, true);
  assert.equal(comparison.uniqueMoves.length, 0);
  assert.equal(comparison.ambiguousMoves.length, 0);
  assert.equal(comparison.added.length, 0);
  assert.equal(comparison.removed.length, 0);
  assert.equal(
    comparison.exactMatches.every(
      (match) => !match.fingerprintChanged && !match.addressChanged,
    ),
    true,
  );

  const text = formatImportReviewServerRegroupingText(comparison);
  assert.match(text, /reordered/i);
  assert.match(text, /No possible moves/i);
});

test("added or removed rows before surviving rows do not count as reordering", async () => {
  const unchanged = [
    skill("kept-skill"),
    tool("srv-1", { kind: "package", value: "npm:s1@1.0.0" }, [
      { name: "one", fingerprint: FP_A },
    ]),
  ];
  const previous = await preview(belt("before", unchanged));
  const withAddedRows = await preview(
    belt("after", [
      skill("new-skill"),
      tool("srv-0", { kind: "package", value: "npm:s0@1.0.0" }, [
        { name: "new-tool", fingerprint: FP_B },
      ]),
      ...unchanged,
    ]),
  );
  const withRemovedRows = await preview(
    belt("after", [
      skill("removed-skill"),
      skill("kept-skill"),
      tool("srv-1", { kind: "package", value: "npm:s1@1.0.0" }, [
        { name: "one", fingerprint: FP_A },
      ]),
    ]),
  );

  for (const current of [withAddedRows, withRemovedRows]) {
    const comparison = compareImportReviewServerRegrouping(
      { label: "before", result: previous },
      { label: "after", result: current },
    );
    assert.equal(comparison.reordered, false);
    assert.doesNotMatch(
      formatImportReviewServerRegroupingText(comparison),
      /rows were reordered/i,
    );
  }
});

test("changed exact matches show old and new addresses and fingerprints", async () => {
  const previous = await preview(
    belt("before", [
      tool("srv", { kind: "url", value: "https://old.example/mcp" }, [
        { name: "run", fingerprint: FP_A },
      ]),
    ]),
  );
  const current = await preview(
    belt("after", [
      tool("srv", { kind: "url", value: "https://new.example/mcp" }, [
        { name: "run", fingerprint: FP_B },
      ]),
    ]),
  );

  const comparison = compareImportReviewServerRegrouping(
    { label: "before", result: previous },
    { label: "after", result: current },
  );
  const text = formatImportReviewServerRegroupingText(comparison);

  assert.equal(comparison.exactMatches.length, 1);
  assert.equal(comparison.exactMatches[0].addressChanged, true);
  assert.equal(comparison.exactMatches[0].fingerprintChanged, true);
  assert.match(text, /Changed exact server and tool matches/);
  assert.match(text, /fingerprint changed, address changed/);
  assert.match(text, /https:\/\/old\.example\/mcp/);
  assert.match(text, /https:\/\/new\.example\/mcp/);
  assert.match(text, new RegExp(FP_A));
  assert.match(text, new RegExp(FP_B));
});

test("renders plain text alongside current review and keeps continue/cancel bound to current preview", async () => {
  const previous = await preview(
    belt("old-belt", [
      tool("srv-old", { kind: "package", value: "npm:old@1.0.0" }, [
        { name: "migrate", fingerprint: FP_A },
      ]),
    ]),
  );
  const current = await preview(
    belt("new-belt", [
      tool("srv-new", { kind: "package", value: "npm:new@1.0.0" }, [
        { name: "migrate", fingerprint: FP_B },
      ]),
    ]),
  );
  assert.equal(previous.status, "preview");
  assert.equal(current.status, "preview");

  const view = importReviewServerRegroupingView(
    { label: "old.yaml", result: previous },
    { label: "new.yaml", result: current },
  );
  const html = renderPage(view);
  assert.match(html, /new-belt/);
  assert.match(html, /Server regrouping comparison/);
  assert.match(html, /srv-old/);
  assert.match(html, /srv-new/);
  assert.match(html, new RegExp(FP_A));
  assert.match(html, new RegExp(FP_B));
  assert.match(html, /Continue to review/);
  assert.match(html, /Cancel import/);

  const previousId = importPreviewBinding(previous);
  const currentId = importPreviewBinding(current);
  assert.notEqual(previousId, currentId);
  assert.ok(html.includes(currentId));
  assert.ok(!html.includes(previousId));

  // Stale previewId from previous is refused
  const refused = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [previousId] },
    current,
  );
  assert.equal(refused.status, "refreshed");
  assert.equal(refused.reason, "invalid-preview-binding");

  // Current previewId is accepted
  const continued = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [currentId] },
    current,
  );
  assert.equal(continued.status, "continue");
  assert.equal(continued.previewId, currentId);
  assert.equal(continued.preview, current);

  // Cancel works without side effects
  const cancelled = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    current,
  );
  assert.equal(cancelled.status, "cancelled");
});

test("invalid replacement is unavailable, never reuses previous rows, and refuses continue", async () => {
  const previous = await preview(
    belt("old-belt", [
      tool("srv-old", { kind: "url", value: "https://old.example/mcp" }, [
        { name: "query", fingerprint: FP_A },
      ]),
    ]),
  );
  const invalid = await preview(
    "format_version: 1\nname: broken\nversion: nope\nitems: []\n",
  );
  assert.equal(invalid.status, "invalid");

  const comparison = compareImportReviewServerRegrouping(
    { label: "old.yaml", result: previous },
    { label: "broken.yaml", result: invalid },
  );
  assert.equal(comparison.status, "unavailable");
  assert.equal(comparison.exactMatches.length, 0);
  assert.equal(comparison.uniqueMoves.length, 0);
  assert.equal(comparison.ambiguousMoves.length, 0);
  assert.equal(comparison.added.length, 0);
  assert.equal(comparison.removed.length, 0);

  const view = importReviewServerRegroupingView(
    { label: "old.yaml", result: previous },
    { label: "broken.yaml", result: invalid },
  );
  const html = renderPage(view);
  assert.match(html, /broken\.yaml/);
  assert.match(html, /no valid preview/i);
  assert.doesNotMatch(html, /srv-old/);
  assert.doesNotMatch(html, /Continue to review/);
  assert.match(html, /Cancel import/);

  const refused = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [importPreviewBinding(previous)],
    },
    invalid,
  );
  assert.equal(refused.status, "refreshed");
  assert.equal(refused.reason, "not-previewable");
});

test("strips unsafe control and bidi characters from labels in plain text output", async () => {
  const previous = await preview(
    belt("before", [
      tool("srv-a", { kind: "package", value: "npm:a@1.0.0" }, [
        { name: "run", fingerprint: FP_A },
      ]),
    ]),
  );
  const current = await preview(
    belt("after", [
      tool("srv-b", { kind: "package", value: "npm:b@1.0.0" }, [
        { name: "run", fingerprint: FP_A },
      ]),
    ]),
  );
  const comparison = compareImportReviewServerRegrouping(
    { label: "old\u202e.yaml\u0007", result: previous },
    { label: "new\u2066.yaml\ufeff", result: current },
  );
  assert.equal(comparison.previousLabel, "old.yaml");
  assert.equal(comparison.currentLabel, "new.yaml");
  const text = formatImportReviewServerRegroupingText(comparison);
  assert.doesNotMatch(text, /[\u202e\u2066\ufeff\u0007]/);
});
