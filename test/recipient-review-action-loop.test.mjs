import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
} from "../packages/picker/src/import-review-screen.ts";
import { createImportReviewActionLoop } from "../packages/picker/src/import-review-action-loop.ts";
import { RECIPIENT_CHOICE_ACTION } from "../packages/picker/src/recipient-choice-screen.ts";
import {
  RECIPIENT_REVIEW_BACK_ACTION,
  createRecipientReviewActionLoop,
} from "../packages/picker/src/recipient-review-action-loop.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";

const MIXED_BELT_YAML = `format_version: 1
name: mixed-belt
version: 1.2.0
description: Mixed skills and tools including an addressless local server.
items:
  - kind: skill
    name: public-check
    repo: github.com/example-org/public-skills
    path: skills/public-check
    commit: ${COMMIT_A}
  - kind: skill
    name: private-audit
    repo: github.com/example-org/private-skills
    path: skills/private-audit
    commit: ${COMMIT_B}
  - kind: tool
    server: addressed-tools
    package: npm:@example-org/addressed-tools@1.2.0
    tools:
      - name: read_report
        fingerprint: ${FP_1}
  - kind: tool
    server: local-daemon
    tools:
      - name: local_scan
        fingerprint: ${FP_2}
`;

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
      throw new Error("network fetch must not be called");
    },
  };
}

async function reviewedSelectionFromYaml(text) {
  const preview = await previewImport(
    { kind: "file", path: join("fixture", "belt.yaml") },
    fileDeps(text),
  );
  assert.equal(preview.status, "preview");

  const importLoop = createImportReviewActionLoop({ initialResult: preview });
  const previewId = importLoop.getCurrentPreviewId();
  assert.ok(previewId);

  await importLoop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [previewId],
  });

  const outcome = importLoop.getOutcome();
  assert.equal(outcome.status, "selected");
  return outcome;
}

function assertNoTrustOrPermissions(value) {
  const forbidden = [
    "trust",
    "trusted",
    "approval",
    "approved",
    "permission",
    "permissions",
    "loaded",
    "downloaded",
  ];
  const seen = new Set();
  function walk(node) {
    if (node === null || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    for (const [key, entry] of Object.entries(node)) {
      assert.equal(
        forbidden.includes(key.toLowerCase()),
        false,
        `unexpected field "${key}" in proposed selection`,
      );
      walk(entry);
    }
  }
  walk(value);
}

test("rejects invalid selection inputs without side effects", () => {
  const facts = {
    repoAccess: () => "readable",
    serverPresent: () => true,
  };
  assert.throws(
    () =>
      createRecipientReviewActionLoop({
        selection: { status: "cancelled", message: "no" },
        facts,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      createRecipientReviewActionLoop({
        selection: { status: "selected", previewId: "", preview: null },
        facts,
      }),
    TypeError,
  );
});

test("mixed skills and addressless local server name unavailable items with reasons and keep remainder", async () => {
  const selection = await reviewedSelectionFromYaml(MIXED_BELT_YAML);
  const selectedEvents = [];
  const cancelledEvents = [];

  const facts = {
    repoAccess(repo) {
      if (repo === "github.com/example-org/private-skills") return "no-access";
      return "readable";
    },
    serverPresent(server) {
      if (server === "local-daemon") return false;
      return true;
    },
  };

  const loop = createRecipientReviewActionLoop({
    selection,
    facts,
    onSelect: (s) => selectedEvents.push(s),
    onCancel: (c) => cancelledEvents.push(c),
  });

  assert.equal(loop.getStage(), "choices");
  assert.deepEqual(loop.getOutcome(), { status: "pending" });

  const page = await loop.page();
  assert.match(page, /private-audit/);
  assert.match(page, /Repository not accessible/);
  assert.match(page, /local-daemon/);
  assert.match(page, /Local server not present and has no address/);
  assert.match(page, /local_scan/);
  assert.match(page, /public-check/);
  assert.match(page, /addressed-tools/);
  assert.match(page, /Back to full item review/);
  assert.match(page, /Load remaining items/);
  assert.match(page, /Cancel import/);

  const reviewId = loop.getReview().reviewId;
  const update = await loop.actions[RECIPIENT_CHOICE_ACTION]({
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: ["load-rest"],
  });

  assert.match(update.main, /Proposed 2 remaining items/);
  const outcome = loop.getOutcome();
  assert.equal(outcome.status, "selected");
  assert.equal(outcome.choice, "load-rest");
  assert.equal(outcome.previewId, selection.previewId);
  assert.equal(outcome.reviewId, reviewId);
  assert.deepEqual(
    outcome.items.map((item) =>
      item.kind === "skill" ? item.name : item.server,
    ),
    ["public-check", "addressed-tools"],
  );
  assert.deepEqual(
    outcome.unavailable.map((entry) => [entry.label, entry.reason]),
    [
      ["private-audit", "repo-no-access"],
      ["local-daemon", "server-without-address"],
    ],
  );
  assertNoTrustOrPermissions(outcome);
  assert.equal(selectedEvents.length, 1);
  assert.equal(cancelledEvents.length, 0);
});

test("navigating back shows complete item review and returning rechecks recovered skill", async () => {
  const selection = await reviewedSelectionFromYaml(MIXED_BELT_YAML);
  let privateReadable = false;
  let localPresent = false;

  const facts = {
    repoAccess(repo) {
      if (repo === "github.com/example-org/private-skills") {
        return privateReadable ? "readable" : "no-access";
      }
      return "readable";
    },
    serverPresent(server) {
      if (server === "local-daemon") return localPresent;
      return true;
    },
  };

  const loop = createRecipientReviewActionLoop({ selection, facts });
  const initialReviewId = loop.getReview().reviewId;
  assert.deepEqual(loop.getReview().availability.choices, [
    "load-rest",
    "cancel",
  ]);

  const backUpdate = await loop.actions[RECIPIENT_REVIEW_BACK_ACTION]({
    action: [RECIPIENT_REVIEW_BACK_ACTION],
  });
  assert.equal(loop.getStage(), "item-review");
  assert.match(backUpdate.main, /github\.com\/example-org\/public-skills/);
  assert.match(backUpdate.main, /github\.com\/example-org\/private-skills/);
  assert.match(backUpdate.main, /npm:@example-org\/addressed-tools@1\.2\.0/);
  assert.match(backUpdate.main, /local-daemon/);
  assert.match(backUpdate.main, /Continue to review/);
  assert.match(backUpdate.main, /Cancel import/);

  // A choice submission while on the full item review is refused with no side effects.
  const deniedChoice = await loop.actions[RECIPIENT_CHOICE_ACTION]({
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [initialReviewId],
    choice: ["load-rest"],
  });
  assert.equal(loop.getStage(), "item-review");
  assert.deepEqual(loop.getOutcome(), { status: "pending" });
  assert.match(
    deniedChoice.main,
    /Return to the availability choices before selecting items/,
  );

  // Stale previewId when returning is refused with no side effects.
  const staleReturn = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: ["wrong-preview-id"],
  });
  assert.equal(loop.getStage(), "item-review");
  assert.deepEqual(loop.getOutcome(), { status: "pending" });
  assert.match(staleReturn.main, /does not match the current preview/);

  // Previously unavailable skill recovers while the user is reviewing items.
  privateReadable = true;

  const returnedUpdate = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [selection.previewId],
  });
  assert.equal(loop.getStage(), "choices");
  assert.deepEqual(loop.getOutcome(), { status: "pending" });
  assert.match(returnedUpdate.main, /Changes since the previous review/);
  assert.match(returnedUpdate.main, /Returned \(1\)/);
  assert.match(returnedUpdate.main, /private-audit/);
  assert.match(returnedUpdate.main, /local-daemon/);
  assert.match(returnedUpdate.main, /Back to full item review/);
  assert.notEqual(loop.getReview().reviewId, initialReviewId);
  assert.deepEqual(
    loop.getLastDiff()?.returned.map((entry) => entry.label),
    ["private-audit"],
  );

  // Stale choice from before navigating back is refused.
  await loop.actions[RECIPIENT_CHOICE_ACTION]({
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [initialReviewId],
    choice: ["load-rest"],
  });
  assert.deepEqual(loop.getOutcome(), { status: "pending" });

  // Local server also becomes present before confirming load-rest.
  localPresent = true;
  const recheckUpdate = await loop.actions[RECIPIENT_CHOICE_ACTION]({
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [loop.getReview().reviewId],
    choice: ["load-rest"],
  });
  assert.deepEqual(loop.getOutcome(), { status: "pending" });
  assert.match(recheckUpdate.main, /Returned \(1\)/);
  assert.match(recheckUpdate.main, /local-daemon/);
  assert.match(recheckUpdate.main, /Load all items/);
  assert.deepEqual(loop.getReview().availability.choices, [
    "load-all",
    "cancel",
  ]);

  // Now user confirms load-all on the refreshed review.
  await loop.actions[RECIPIENT_CHOICE_ACTION]({
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [loop.getReview().reviewId],
    choice: ["load-all"],
  });

  const outcome = loop.getOutcome();
  assert.equal(outcome.status, "selected");
  assert.equal(outcome.choice, "load-all");
  assert.equal(outcome.items.length, 4);
  assert.equal(outcome.unavailable.length, 0);
  assertNoTrustOrPermissions(outcome);
});

test("distinguishes cancelling with no usable items from user cancellation with usable items", async () => {
  const selection = await reviewedSelectionFromYaml(MIXED_BELT_YAML);
  const onlyPrivateYaml = `format_version: 1
name: unavailable-only
version: 1.0.0
description: Belt where no items are usable.
items:
  - kind: skill
    name: private-only
    repo: github.com/example-org/private-only
    path: skills/private-only
    commit: ${COMMIT_A}
  - kind: tool
    server: missing-local
    tools:
      - name: local_op
        fingerprint: ${FP_1}
`;
  const noUsableSelection = await reviewedSelectionFromYaml(onlyPrivateYaml);

  // Case 1: no usable items.
  const noUsableCancels = [];
  const noUsableLoop = createRecipientReviewActionLoop({
    selection: noUsableSelection,
    facts: {
      repoAccess: () => "no-access",
      serverPresent: () => false,
    },
    onCancel: (c) => noUsableCancels.push(c),
  });

  assert.deepEqual(noUsableLoop.getReview().availability.choices, ["cancel"]);
  const noUsableReviewId = noUsableLoop.getReview().reviewId;

  // Trying to force load-all or load-rest is refused with no side effects.
  for (const forced of ["load-all", "load-rest"]) {
    await noUsableLoop.actions[RECIPIENT_CHOICE_ACTION]({
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [noUsableReviewId],
      choice: [forced],
    });
    assert.deepEqual(noUsableLoop.getOutcome(), { status: "pending" });
    assert.equal(noUsableCancels.length, 0);
  }

  const noUsableUpdate = await noUsableLoop.actions[RECIPIENT_CHOICE_ACTION]({
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [noUsableReviewId],
    choice: ["cancel"],
  });
  assert.equal(noUsableLoop.getOutcome().status, "cancelled");
  assert.equal(noUsableLoop.getOutcome().reason, "no-usable-items");
  assert.equal(noUsableLoop.getOutcome().noUsableItems, true);
  assert.match(noUsableUpdate.main, /Import cancelled \(no usable items\)/);
  assert.equal(noUsableCancels.length, 1);

  // Case 2: usable items exist, user cancels after navigating back to full review.
  const userCancels = [];
  const userLoop = createRecipientReviewActionLoop({
    selection,
    facts: {
      repoAccess: () => "readable",
      serverPresent: () => true,
    },
    onCancel: (c) => userCancels.push(c),
  });

  await userLoop.actions[RECIPIENT_REVIEW_BACK_ACTION]({
    action: [RECIPIENT_REVIEW_BACK_ACTION],
  });
  assert.equal(userLoop.getStage(), "item-review");

  const userCancelUpdate = await userLoop.actions[IMPORT_REVIEW_CANCEL_ACTION]({
    action: [IMPORT_REVIEW_CANCEL_ACTION],
  });
  assert.equal(userLoop.getOutcome().status, "cancelled");
  assert.equal(userLoop.getOutcome().reason, "user-cancelled");
  assert.equal(userLoop.getOutcome().noUsableItems, false);
  assert.match(userCancelUpdate.main, /<h2>Import cancelled<\/h2>/);
  assert.doesNotMatch(userCancelUpdate.main, /no usable items/i);
  assert.equal(userCancels.length, 1);

  // Actions after cancellation do not re-fire callbacks or change outcome.
  await userLoop.actions[IMPORT_REVIEW_CANCEL_ACTION]({
    action: [IMPORT_REVIEW_CANCEL_ACTION],
  });
  await userLoop.actions[RECIPIENT_REVIEW_BACK_ACTION]({
    action: [RECIPIENT_REVIEW_BACK_ACTION],
  });
  assert.equal(userCancels.length, 1);
  assert.equal(userLoop.getOutcome().status, "cancelled");
});

test("uses getFacts on recheck and treats throwing checks as unavailable without mutating selection", async () => {
  const selection = await reviewedSelectionFromYaml(MIXED_BELT_YAML);
  const originalSnapshot = structuredClone(selection);
  let phase = 0;

  const loop = createRecipientReviewActionLoop({
    selection,
    facts: {
      repoAccess: () => "readable",
      serverPresent: () => true,
    },
    getFacts() {
      if (phase === 0) {
        return {
          repoAccess: () => "readable",
          serverPresent: () => true,
        };
      }
      return {
        repoAccess(repo) {
          if (repo === "github.com/example-org/private-skills") {
            throw new Error("check failed");
          }
          return "readable";
        },
        serverPresent() {
          throw new Error("server check failed");
        },
      };
    },
  });

  assert.deepEqual(loop.getReview().availability.choices, [
    "load-all",
    "cancel",
  ]);

  await loop.actions[RECIPIENT_REVIEW_BACK_ACTION]({
    action: [RECIPIENT_REVIEW_BACK_ACTION],
  });
  phase = 1;
  const returned = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [selection.previewId],
  });

  assert.equal(loop.getStage(), "choices");
  assert.match(returned.main, /Newly unavailable \(2\)/);
  assert.match(returned.main, /Repository access could not be checked/);
  assert.match(returned.main, /Local server presence could not be checked/);
  assert.deepEqual(loop.getReview().availability.choices, [
    "load-rest",
    "cancel",
  ]);
  assert.deepEqual(selection, originalSnapshot);
});

test("returning with no availability changes clears prior diff banner and keeps choices", async () => {
  const selection = await reviewedSelectionFromYaml(MIXED_BELT_YAML);
  let readable = false;
  const facts = {
    repoAccess(repo) {
      if (repo === "github.com/example-org/private-skills") {
        return readable ? "readable" : "no-access";
      }
      return "readable";
    },
    serverPresent: () => true,
  };

  const loop = createRecipientReviewActionLoop({ selection, facts });
  await loop.actions[RECIPIENT_REVIEW_BACK_ACTION]({
    action: [RECIPIENT_REVIEW_BACK_ACTION],
  });
  readable = true;
  const firstReturn = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [selection.previewId],
  });
  assert.match(firstReturn.main, /Changes since the previous review/);
  assert.ok(loop.getLastDiff());

  await loop.actions[RECIPIENT_REVIEW_BACK_ACTION]({
    action: [RECIPIENT_REVIEW_BACK_ACTION],
  });
  const secondReturn = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [selection.previewId],
  });
  assert.doesNotMatch(secondReturn.main, /Changes since the previous review/);
  assert.equal(loop.getLastDiff(), null);
  assert.deepEqual(loop.getReview().availability.choices, [
    "load-all",
    "cancel",
  ]);
});

test("cancellation uses the shown review when fresh availability facts throw", async () => {
  const selection = await reviewedSelectionFromYaml(MIXED_BELT_YAML);
  let calls = 0;
  const loop = createRecipientReviewActionLoop({
    selection,
    facts: {
      repoAccess: () => "readable",
      serverPresent: () => true,
    },
    getFacts() {
      calls += 1;
      if (calls > 1) throw new Error("fresh facts unavailable");
      return {
        repoAccess: () => "readable",
        serverPresent: () => true,
      };
    },
  });
  const reviewId = loop.getReview().reviewId;

  const update = await loop.actions[RECIPIENT_CHOICE_ACTION]({
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: ["cancel"],
  });

  assert.equal(calls, 1);
  assert.equal(loop.getOutcome().status, "cancelled");
  assert.equal(loop.getOutcome().reason, "user-cancelled");
  assert.match(update.main, /Import cancelled/);
});
