import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
} from "../packages/picker/src/import-review-screen.ts";
import {
  IMPORT_REVIEW_BACK_ACTION,
  IMPORT_REVIEW_CHOOSE_ACTION,
  createImportReviewActionLoop,
} from "../packages/picker/src/import-review-action-loop.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";

const INVALID_BELT_YAML = `format_version: 1
name: invalid-belt
items: []
`;

const VALID_BELT_REV1_YAML = `format_version: 1
name: shared-belt
version: 1.0.0
description: First revision of the shared belt.
items:
  - kind: skill
    name: check-links
    repo: github.com/example-org/first-skills
    path: skills/check-links
    commit: ${COMMIT_A}
  - kind: tool
    server: first-tools
    url: https://first.example.org/mcp
    tools:
      - name: scan_page
        fingerprint: ${FP_1}
`;

const VALID_BELT_REV2_YAML = `format_version: 1
name: shared-belt
version: 1.0.0
description: Second revision with the same display name.
items:
  - kind: skill
    name: check-links
    repo: github.com/example-org/second-skills
    path: skills/check-links
    commit: ${COMMIT_B}
  - kind: tool
    server: second-tools
    url: https://second.example.org/mcp
    tools:
      - name: scan_page
        fingerprint: ${FP_2}
`;

const TRUST_CLAIM_BELT_YAML = `format_version: 1
name: claimed-trust-belt
version: 2.0.0
description: Belt attempting to claim trust and permissions.
trusted: true
approved: true
permissions:
  - allow-all
items:
  - kind: skill
    name: helper-skill
    repo: github.com/example-org/helper-skills
    path: skills/helper-skill
    commit: ${COMMIT_A}
  - kind: tool
    server: helper-tools
    package: npm:@example-org/helper-tools@2.0.0
    tools:
      - name: run_helper
        fingerprint: ${FP_1}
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

async function loadPreview(text) {
  return previewImport(
    { kind: "file", path: "/fixture/belt.yaml" },
    fileDeps(text),
  );
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function assertNoTrustOrPermissions(value) {
  const forbidden = [
    "trust",
    "trusted",
    "approval",
    "approved",
    "permissions",
    "overrides",
    "grant",
  ];
  const keys = Object.keys(value);
  for (const key of forbidden) {
    assert.ok(!keys.includes(key), `Unexpected field "${key}" in outcome`);
  }
}

test("invalid input uses importProblemsView, allows going back, then accepts corrected input", async () => {
  const invalidResult = await loadPreview(INVALID_BELT_YAML);
  assert.equal(invalidResult.status, "invalid");
  const validResult = await loadPreview(VALID_BELT_REV1_YAML);
  assert.equal(validResult.status, "preview");

  const selections = [];
  const fixtures = new Map([
    ["broken", invalidResult],
    ["fixed", validResult],
  ]);

  const loop = createImportReviewActionLoop({
    initialResult: invalidResult,
    loadFixture: async (id) => {
      const hit = fixtures.get(id);
      if (!hit) throw new Error("missing fixture");
      return hit;
    },
    onSelect: (selection) => selections.push(selection),
  });

  const initialHtml = await loop.page();
  assert.match(initialHtml, /Belt is invalid/);
  assert.match(
    initialHtml,
    /No items were downloaded, saved, approved, or loaded\./,
  );
  assert.match(initialHtml, new RegExp(`value="${IMPORT_REVIEW_BACK_ACTION}"`));
  assert.match(
    initialHtml,
    new RegExp(`value="${IMPORT_REVIEW_CANCEL_ACTION}"`),
  );
  assert.equal(loop.getCurrentPreviewId(), null);

  // Attempting to continue on an invalid belt must fail safely without selecting.
  const deniedContinue = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: ["forged-id"],
  });
  assert.match(deniedContinue.main, /Only a valid import preview can continue/);
  assert.equal(selections.length, 0);
  assert.equal(loop.getOutcome().status, "pending");

  // Go back to choose another fixture.
  const chooserUpdate = await loop.actions[IMPORT_REVIEW_BACK_ACTION]({
    action: [IMPORT_REVIEW_BACK_ACTION],
  });
  assert.match(chooserUpdate.main, /Choose a belt to review/);
  assert.match(
    chooserUpdate.main,
    new RegExp(`value="${IMPORT_REVIEW_CHOOSE_ACTION}"`),
  );

  // Choose the corrected fixture.
  const reviewUpdate = await loop.actions[IMPORT_REVIEW_CHOOSE_ACTION]({
    action: [IMPORT_REVIEW_CHOOSE_ACTION],
    fixtureId: ["fixed"],
  });
  assert.match(reviewUpdate.main, /shared-belt/);
  assert.match(reviewUpdate.main, /example-org/);
  assert.match(reviewUpdate.main, /github\.com\/example-org\/first-skills/);
  assert.match(reviewUpdate.main, /skills\/check-links/);
  assert.ok(reviewUpdate.main.includes(COMMIT_A));
  assert.match(reviewUpdate.main, /first-tools/);
  assert.ok(reviewUpdate.main.includes("https://first.example.org/mcp"));
  assert.ok(reviewUpdate.main.includes(FP_1));

  const activeId = loop.getCurrentPreviewId();
  assert.ok(typeof activeId === "string" && activeId.length > 0);

  const selectedUpdate = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [activeId],
  });
  assert.match(selectedUpdate.main, /Review complete/);
  assert.equal(selections.length, 1);
  assert.equal(loop.getOutcome().status, "selected");
  assert.equal(loop.getOutcome().previewId, activeId);
  assertNoTrustOrPermissions(loop.getOutcome());
});

test("replacing the chosen file retires the earlier review even when both display names match", async () => {
  const rev1 = await loadPreview(VALID_BELT_REV1_YAML);
  const rev2 = await loadPreview(VALID_BELT_REV2_YAML);
  assert.equal(rev1.status, "preview");
  assert.equal(rev2.status, "preview");
  assert.equal(rev1.belt.name, rev2.belt.name);

  const selections = [];
  const loop = createImportReviewActionLoop({
    initialResult: rev1,
    loadFixture: async (id) => {
      if (id === "rev1") return rev1;
      if (id === "rev2") return rev2;
      throw new Error("unknown fixture");
    },
    onSelect: (selection) => selections.push(selection),
  });

  const firstId = loop.getCurrentPreviewId();
  const firstRevision = loop.getRevision();
  assert.ok(firstId !== null);

  // Replace with rev2 (same display name "shared-belt").
  const rev2Update = await loop.actions[IMPORT_REVIEW_CHOOSE_ACTION]({
    action: [IMPORT_REVIEW_CHOOSE_ACTION],
    fixtureId: ["rev2"],
  });
  const secondId = loop.getCurrentPreviewId();
  assert.ok(secondId !== null);
  assert.notEqual(secondId, firstId);
  assert.ok(loop.getRevision() > firstRevision);
  assert.ok(rev2Update.main.includes("github.com/example-org/second-skills"));
  assert.ok(rev2Update.main.includes("https://second.example.org/mcp"));
  assert.ok(!rev2Update.main.includes("https://first.example.org/mcp"));

  // Submitting the retired rev1 previewId must be refused.
  const staleUpdate = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [firstId],
  });
  assert.match(staleUpdate.main, /does not match the current preview/);
  assert.equal(selections.length, 0);
  assert.equal(loop.getOutcome().status, "pending");

  // Replacing with the exact same file again also produces a fresh previewId.
  await loop.actions[IMPORT_REVIEW_CHOOSE_ACTION]({
    action: [IMPORT_REVIEW_CHOOSE_ACTION],
    fixtureId: ["rev2"],
  });
  const thirdId = loop.getCurrentPreviewId();
  assert.ok(thirdId !== null);
  assert.notEqual(thirdId, secondId);

  const staleSecond = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [secondId],
  });
  assert.match(staleSecond.main, /does not match the current preview/);
  assert.equal(selections.length, 0);

  // Continuing with the active previewId succeeds and returns rev2.
  await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [thirdId],
  });
  assert.equal(selections.length, 1);
  assert.equal(selections[0].preview.text, rev2.text);
  assertNoTrustOrPermissions(selections[0]);
});

test("cancellation stops the review and blocks any later continue action", async () => {
  const validResult = await loadPreview(VALID_BELT_REV1_YAML);
  assert.equal(validResult.status, "preview");

  let cancelCount = 0;
  let selectCount = 0;
  const loop = createImportReviewActionLoop({
    initialResult: validResult,
    onCancel: () => {
      cancelCount += 1;
    },
    onSelect: () => {
      selectCount += 1;
    },
  });

  const activeId = loop.getCurrentPreviewId();
  assert.ok(activeId !== null);

  const cancelUpdate = await loop.actions[IMPORT_REVIEW_CANCEL_ACTION]({
    action: [IMPORT_REVIEW_CANCEL_ACTION],
  });
  assert.match(cancelUpdate.main, /Import cancelled/);
  assert.equal(cancelCount, 1);
  assert.equal(selectCount, 0);
  assert.equal(loop.getOutcome().status, "cancelled");
  assert.equal(loop.getCurrentPreviewId(), null);

  // Repeated cancel does not fire callback again.
  await loop.actions[IMPORT_REVIEW_CANCEL_ACTION]({
    action: [IMPORT_REVIEW_CANCEL_ACTION],
  });
  assert.equal(cancelCount, 1);

  // Late continue after cancel is refused.
  const lateContinue = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [activeId],
  });
  assert.match(lateContinue.main, /already been cancelled/);
  assert.equal(selectCount, 0);
  assert.equal(loop.getOutcome().status, "cancelled");
});

test("repeated continue action only returns the selection once", async () => {
  const validResult = await loadPreview(VALID_BELT_REV1_YAML);
  assert.equal(validResult.status, "preview");

  const selections = [];
  const loop = createImportReviewActionLoop({
    initialResult: validResult,
    onSelect: (selection) => selections.push(selection),
  });

  const activeId = loop.getCurrentPreviewId();
  assert.ok(activeId !== null);

  await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [activeId],
  });
  assert.equal(selections.length, 1);
  assert.equal(loop.getOutcome().status, "selected");
  assert.equal(loop.getCurrentPreviewId(), null);

  // Second continue attempt with the same previewId must not re-select.
  const repeatUpdate = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [activeId],
  });
  assert.match(repeatUpdate.main, /already been completed/);
  assert.equal(selections.length, 1);
  assert.equal(loop.getOutcome().status, "selected");
});

test("failed fixture load uses importProblemsView and retires prior valid review", async () => {
  const validResult = await loadPreview(VALID_BELT_REV1_YAML);
  assert.equal(validResult.status, "preview");

  const selections = [];
  const loop = createImportReviewActionLoop({
    initialResult: validResult,
    loadFixture: async () => {
      throw new Error("fixture unreadable");
    },
    onSelect: (selection) => selections.push(selection),
  });

  const oldId = loop.getCurrentPreviewId();
  assert.ok(oldId !== null);

  const failedUpdate = await loop.actions[IMPORT_REVIEW_CHOOSE_ACTION]({
    action: [IMPORT_REVIEW_CHOOSE_ACTION],
    fixtureId: ["missing"],
  });
  assert.match(failedUpdate.main, /Import failed/);
  assert.match(failedUpdate.main, /The belt could not be read\./);
  assert.match(
    failedUpdate.main,
    new RegExp(`value="${IMPORT_REVIEW_BACK_ACTION}"`),
  );
  assert.equal(loop.getCurrentPreviewId(), null);

  const staleContinue = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [oldId],
  });
  assert.match(staleContinue.main, /Only a valid import preview can continue/);
  assert.equal(selections.length, 0);
});

test("superseded fixture loads cannot replace a later choice, Back, or Cancel", async () => {
  const rev1 = await loadPreview(VALID_BELT_REV1_YAML);
  const rev2 = await loadPreview(VALID_BELT_REV2_YAML);
  assert.equal(rev1.status, "preview");
  assert.equal(rev2.status, "preview");

  const slow = deferred();
  const newer = deferred();
  const loop = createImportReviewActionLoop({
    loadFixture: (id) => ({ slow: slow.promise, newer: newer.promise })[id],
  });
  const choose = (id) =>
    loop.actions[IMPORT_REVIEW_CHOOSE_ACTION]({
      action: [IMPORT_REVIEW_CHOOSE_ACTION],
      fixtureId: [id],
    });

  const slowChoice = choose("slow");
  const newerChoice = choose("newer");
  newer.resolve(rev2);
  const newerUpdate = await newerChoice;
  const currentId = loop.getCurrentPreviewId();
  assert.ok(currentId !== null);
  assert.ok(newerUpdate.main.includes("github.com/example-org/second-skills"));

  slow.resolve(rev1);
  const staleSuccessUpdate = await slowChoice;
  assert.equal(loop.getCurrentPreviewId(), currentId);
  assert.ok(
    staleSuccessUpdate.main.includes("github.com/example-org/second-skills"),
  );
  assert.ok(
    !staleSuccessUpdate.main.includes("github.com/example-org/first-skills"),
  );

  const failedSlow = deferred();
  const replacement = deferred();
  const failureLoop = createImportReviewActionLoop({
    loadFixture: (id) =>
      ({ slow: failedSlow.promise, newer: replacement.promise })[id],
  });
  const staleFailure = failureLoop.actions[IMPORT_REVIEW_CHOOSE_ACTION]({
    action: [IMPORT_REVIEW_CHOOSE_ACTION],
    fixtureId: ["slow"],
  });
  const replacementChoice = failureLoop.actions[IMPORT_REVIEW_CHOOSE_ACTION]({
    action: [IMPORT_REVIEW_CHOOSE_ACTION],
    fixtureId: ["newer"],
  });
  replacement.resolve(rev2);
  await replacementChoice;
  const replacementId = failureLoop.getCurrentPreviewId();
  failedSlow.reject(new Error("old fixture failed"));
  const staleFailureUpdate = await staleFailure;
  assert.equal(failureLoop.getCurrentPreviewId(), replacementId);
  assert.ok(
    staleFailureUpdate.main.includes("github.com/example-org/second-skills"),
  );
  assert.ok(!staleFailureUpdate.main.includes("Import failed"));

  const backLoad = deferred();
  const backLoop = createImportReviewActionLoop({
    loadFixture: () => backLoad.promise,
  });
  const pendingBackChoice = backLoop.actions[IMPORT_REVIEW_CHOOSE_ACTION]({
    action: [IMPORT_REVIEW_CHOOSE_ACTION],
    fixtureId: ["slow"],
  });
  await backLoop.actions[IMPORT_REVIEW_BACK_ACTION]({
    action: [IMPORT_REVIEW_BACK_ACTION],
  });
  backLoad.resolve(rev1);
  const afterBack = await pendingBackChoice;
  assert.equal(backLoop.getCurrentPreviewId(), null);
  assert.ok(afterBack.main.includes("Choose a belt to review"));

  const cancelLoad = deferred();
  const cancelLoop = createImportReviewActionLoop({
    loadFixture: () => cancelLoad.promise,
  });
  const pendingCancelChoice = cancelLoop.actions[IMPORT_REVIEW_CHOOSE_ACTION]({
    action: [IMPORT_REVIEW_CHOOSE_ACTION],
    fixtureId: ["slow"],
  });
  await cancelLoop.actions[IMPORT_REVIEW_CANCEL_ACTION]({
    action: [IMPORT_REVIEW_CANCEL_ACTION],
  });
  cancelLoad.resolve(rev1);
  const afterCancel = await pendingCancelChoice;
  assert.equal(cancelLoop.getOutcome().status, "cancelled");
  assert.equal(cancelLoop.getCurrentPreviewId(), null);
  assert.ok(afterCancel.main.includes("Import cancelled"));
});

test("trust and permission claims in a belt produce no trust or permission fields", async () => {
  const result = await loadPreview(TRUST_CLAIM_BELT_YAML);
  // The belt reader either rejects unknown fields or ignores them; handle both.
  if (result.status === "preview") {
    const loop = createImportReviewActionLoop({ initialResult: result });
    const html = await loop.page();
    assert.ok(html.includes("github.com/example-org/helper-skills"));
    assert.ok(html.includes("npm:@example-org/helper-tools@2.0.0"));
    assert.ok(html.includes(FP_1));

    const previewId = loop.getCurrentPreviewId();
    assert.ok(previewId !== null);
    await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [previewId],
    });
    const outcome = loop.getOutcome();
    assert.equal(outcome.status, "selected");
    assertNoTrustOrPermissions(outcome);
    assertNoTrustOrPermissions(outcome.preview);
  } else {
    const loop = createImportReviewActionLoop({ initialResult: result });
    const html = await loop.page();
    assert.match(html, /Belt is invalid/);
    assert.equal(loop.getOutcome().status, "pending");
  }
});
