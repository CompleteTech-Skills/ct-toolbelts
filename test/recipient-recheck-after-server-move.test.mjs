import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { buildServerRefusalRemainder } from "../packages/core/src/server-refusal-remainder.ts";
import {
  compareImportReviewServerRegrouping,
  importReviewServerRegroupingView,
} from "../packages/picker/src/import-review-server-regrouping.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const FP_OLD = `sha256:${"a".repeat(64)}`;
const FP_NEW = `sha256:${"b".repeat(64)}`;
const FP_OTHER = `sha256:${"c".repeat(64)}`;
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const REPO = "github.com/example-org/sample-skills";

function belt(name, items) {
  return JSON.stringify({
    format_version: 1,
    name,
    version: "1.0.0",
    items,
  });
}

function tool(server, fingerprint, address) {
  return {
    kind: "tool",
    server,
    ...(address === undefined ? {} : { url: address }),
    tools: [{ name: "inspect", fingerprint }],
  };
}

function skill() {
  return {
    kind: "skill",
    name: "guide",
    repo: REPO,
    path: "skills/guide",
    commit: COMMIT,
  };
}

function offlineDeps(text) {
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

function compare(previous, current) {
  return compareImportReviewServerRegrouping(
    { label: "previous.yaml", result: previous },
    { label: "replacement.yaml", result: current },
  );
}

test("replacement move keeps server omission provenance, new fingerprint, and available unchanged skill", async () => {
  const previous = await preview(
    belt("before", [
      skill(),
      {
        kind: "tool",
        server: "local-old",
        tools: [
          { name: "inspect", fingerprint: FP_OLD },
          { name: "stay-local", fingerprint: FP_OTHER },
        ],
      },
    ]),
  );
  const current = await preview(
    belt("after", [
      skill(),
      {
        kind: "tool",
        server: "local-old",
        tools: [{ name: "stay-local", fingerprint: FP_OTHER }],
      },
      tool("remote-new", FP_NEW, "https://tools.example/mcp"),
    ]),
  );
  assert.equal(previous.status, "preview");
  assert.equal(current.status, "preview");
  const previousSnapshot = JSON.stringify(previous);
  const currentSnapshot = JSON.stringify(current);

  const comparison = compare(previous, current);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.uniqueMoves.length, 1);
  assert.equal(comparison.uniqueMoves[0].tool, "inspect");
  assert.equal(comparison.uniqueMoves[0].previous.server, "local-old");
  assert.equal(comparison.uniqueMoves[0].current.server, "remote-new");
  assert.equal(comparison.uniqueMoves[0].current.fingerprint, FP_NEW);
  assert.equal(comparison.uniqueMoves[0].fingerprintChanged, true);
  assert.match(
    renderPage(
      importReviewServerRegroupingView(
        { label: "previous.yaml", result: previous },
        { label: "replacement.yaml", result: current },
      ),
    ),
    /inspect/,
  );

  const refusal = buildServerRefusalRemainder({
    belt: current.belt,
    known: [{ server: "remote-new", url: "https://tools.example/mcp" }],
  });
  assert.deepEqual(
    refusal.excluded.map(({ server, reason, tools }) => ({
      server,
      reason,
      tools,
    })),
    [{ server: "local-old", reason: "no-address", tools: ["stay-local"] }],
  );

  const review = reviewRecipientAvailability(refusal.remainder, {
    repoAccess: () => "readable",
    serverPresent: () => false,
  });
  assert.deepEqual(review.availability.unavailable, []);
  assert.deepEqual(review.availability.available[0], {
    kind: "skill",
    name: "guide",
    repo: REPO,
    path: "skills/guide",
    commit: COMMIT,
  });
  assert.deepEqual(review.availability.available[1].tools, [
    { name: "inspect", fingerprint: FP_NEW },
  ]);
  assert.deepEqual(review.availability.choices, ["load-all", "cancel"]);

  const cancel = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["cancel"],
    },
    review,
  );
  assert.equal(cancel.status, "cancelled");
  assert.deepEqual(cancel.items, []);
  assert.equal(JSON.stringify(previous), previousSnapshot);
  assert.equal(JSON.stringify(current), currentSnapshot);
});

test("reverse move with namesakes leaves each addressless server identified and cancellable", async () => {
  const previous = await preview(
    belt("before", [
      skill(),
      tool("remote-a", FP_NEW, "https://a.example/mcp"),
      tool("remote-b", FP_OTHER, "https://b.example/mcp"),
    ]),
  );
  const current = await preview(
    belt("after", [
      skill(),
      tool("local-a", FP_NEW),
      tool("local-b", FP_OTHER),
    ]),
  );
  assert.equal(previous.status, "preview");
  assert.equal(current.status, "preview");
  const previousSnapshot = JSON.stringify(previous);
  const currentSnapshot = JSON.stringify(current);

  const comparison = compare(previous, current);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.ambiguousMoves.length, 1);
  assert.equal(comparison.ambiguousMoves[0].tool, "inspect");
  assert.deepEqual(
    comparison.ambiguousMoves[0].previous.map((row) => row.server),
    ["remote-a", "remote-b"],
  );
  assert.deepEqual(
    comparison.ambiguousMoves[0].current.map((row) => row.server),
    ["local-a", "local-b"],
  );

  const refusal = buildServerRefusalRemainder({
    belt: current.belt,
    known: [],
  });
  assert.deepEqual(
    refusal.excluded.map(({ server, reason, tools }) => ({
      server,
      reason,
      tools,
    })),
    [
      { server: "local-a", reason: "no-address", tools: ["inspect"] },
      { server: "local-b", reason: "no-address", tools: ["inspect"] },
    ],
  );
  const review = reviewRecipientAvailability(refusal.remainder, {
    repoAccess: () => "readable",
    serverPresent: () => false,
  });
  assert.deepEqual(
    review.availability.available.map((item) => item.name),
    ["guide"],
  );
  assert.deepEqual(review.availability.unavailable, []);
  assert.deepEqual(review.availability.choices, ["load-all", "cancel"]);

  const cancel = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["cancel"],
    },
    review,
  );
  assert.equal(cancel.status, "cancelled");
  assert.deepEqual(cancel.items, []);
  assert.equal(JSON.stringify(previous), previousSnapshot);
  assert.equal(JSON.stringify(current), currentSnapshot);
});
