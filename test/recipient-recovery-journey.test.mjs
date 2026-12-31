import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recheckRecipientChoice } from "../packages/picker/src/recipient-recheck.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";

const BELT_YAML = `format_version: 1
name: recovery-belt
version: 1.0.0
items:
  - kind: skill
    name: open-guide
    repo: github.com/example-org/open-skills
    path: skills/open-guide
    commit: ${COMMIT_A}
  - kind: skill
    name: private-helper
    repo: github.com/example-org/private-skills
    path: skills/private-helper
    commit: ${COMMIT_B}
  - kind: tool
    server: local-missing
    tools:
      - name: read_local
        fingerprint: ${FP_1}
      - name: write_local
        fingerprint: ${FP_2}
  - kind: tool
    server: remote-tools
    package: npm:@example-org/remote-tools@1.0.0
    tools:
      - name: check_remote
        fingerprint: ${FP_3}
`;

function offeredChoices(html) {
  return [...html.matchAll(/name="choice" value="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

function formValues(reviewId, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: [choice],
  };
}

async function createReviewedImport() {
  const bytes = new TextEncoder().encode(BELT_YAML);
  let openCalls = 0;
  let fetchCalls = 0;
  const preview = await previewImport(
    { kind: "file", path: "memory://recovery-belt.yaml" },
    {
      async openFile() {
        openCalls += 1;
        return {
          isFile: true,
          chunks: (async function* () {
            yield bytes;
          })(),
        };
      },
      async fetch() {
        fetchCalls += 1;
        throw new Error("fetch must not be called offline");
      },
    },
  );
  assert.equal(preview.status, "preview");
  assert.equal(openCalls, 1);
  assert.equal(fetchCalls, 0);
  return preview;
}

function initialFacts() {
  return {
    repoAccess(repo) {
      if (repo.endsWith("/private-skills")) return "no-access";
      return "readable";
    },
    serverPresent() {
      return false;
    },
  };
}

function recoveredFacts() {
  return {
    repoAccess() {
      return "readable";
    },
    serverPresent(server) {
      return server === "local-missing";
    },
  };
}

test("recovered skill and local server refresh the choice screen and require an explicit load-all for full order", async () => {
  const preview = await createReviewedImport();
  const belt = preview.belt;
  const before = JSON.stringify(belt);
  const expectedOrder = belt.items.map((item) =>
    item.kind === "skill" ? item.name : item.server,
  );
  assert.deepEqual(expectedOrder, [
    "open-guide",
    "private-helper",
    "local-missing",
    "remote-tools",
  ]);

  // 1. Initial review with one inaccessible skill and one missing local server.
  const initialReview = reviewRecipientAvailability(belt, initialFacts());
  assert.deepEqual(initialReview.availability.choices, ["load-rest", "cancel"]);
  assert.equal(initialReview.availability.unavailable.length, 2);
  assert.equal(initialReview.availability.available.length, 2);

  const obsoleteMessages = initialReview.availability.unavailable.map(
    (entry) => entry.message,
  );
  const initialView = recipientChoiceView(initialReview);
  const initialHtml = renderPage(initialView);
  const initialUpdate = renderUpdate(initialView);

  assert.ok(initialHtml.includes("private-helper"));
  assert.ok(initialHtml.includes("Repository not accessible"));
  assert.ok(initialHtml.includes("local-missing"));
  assert.ok(
    initialHtml.includes("Local server not present and has no address"),
  );
  assert.ok(initialHtml.includes("read_local"));
  assert.ok(initialHtml.includes("write_local"));
  for (const message of obsoleteMessages) {
    assert.ok(initialHtml.includes(message));
  }
  assert.ok(initialHtml.includes("open-guide"));
  assert.ok(initialHtml.includes("remote-tools"));
  assert.deepEqual(offeredChoices(initialHtml), ["load-rest", "cancel"]);
  assert.ok(!initialHtml.includes("Load all items"));
  assert.match(
    initialUpdate.announcement ?? "",
    /Unavailable: 1 skill and 2 tools in 1 server group; remaining: 1 skill and 1 tool in 1 server group for recovery-belt\./,
  );

  // 2. Both items recover in a new in-memory availability snapshot.
  //    Submitting the original partial choice must not silently select them.
  const rechecked = recheckRecipientChoice(
    formValues(initialReview.reviewId, "load-rest"),
    initialReview,
    belt,
    recoveredFacts(),
  );
  assert.equal(rechecked.status, "refreshed");
  assert.equal(rechecked.reason, "availability-changed");
  assert.deepEqual(rechecked.items, []);
  assert.notEqual(rechecked.review.reviewId, initialReview.reviewId);
  assert.deepEqual(rechecked.review.availability.choices, [
    "load-all",
    "cancel",
  ]);
  assert.equal(rechecked.review.availability.unavailable.length, 0);
  assert.equal(rechecked.review.availability.available.length, 4);

  // 3. Refreshed screen drops obsolete explanations and shows the full set.
  const refreshedHtml = renderPage(rechecked.view);
  const refreshedUpdate = renderUpdate(rechecked.view);

  assert.ok(refreshedHtml.includes("Item availability changed"));
  assert.ok(refreshedHtml.includes("Unavailable items (0)"));
  assert.ok(
    refreshedHtml.includes("All items are available to check and load."),
  );
  for (const message of obsoleteMessages) {
    assert.ok(
      !refreshedHtml.includes(message),
      `obsolete explanation must be dropped: ${message}`,
    );
  }
  assert.ok(!refreshedHtml.includes("Repository not accessible"));
  assert.ok(
    !refreshedHtml.includes("Local server not present and has no address"),
  );
  assert.ok(!refreshedHtml.includes("Load remaining items"));
  assert.deepEqual(offeredChoices(refreshedHtml), ["load-all", "cancel"]);
  for (const label of expectedOrder) {
    assert.ok(refreshedHtml.includes(label));
  }
  assert.ok(refreshedHtml.includes("read_local"));
  assert.ok(refreshedHtml.includes("write_local"));
  assert.match(
    refreshedUpdate.announcement ?? "",
    /All items are available for recovery-belt: 2 skills and 3 tools in 2 server groups\./,
  );

  // 4. Old partial choice is refused against the refreshed review by both
  //    the normal choice reader and recheck.
  const stalePartialFromReader = readRecipientChoice(
    formValues(initialReview.reviewId, "load-rest"),
    rechecked.review,
  );
  assert.equal(stalePartialFromReader.status, "refreshed");
  assert.equal(stalePartialFromReader.reason, "stale-review");
  assert.deepEqual(stalePartialFromReader.items, []);

  const stalePartialFromRecheck = recheckRecipientChoice(
    formValues(initialReview.reviewId, "load-rest"),
    rechecked.review,
    belt,
    recoveredFacts(),
  );
  assert.equal(stalePartialFromRecheck.status, "refreshed");
  assert.equal(stalePartialFromRecheck.reason, "stale-review");
  assert.deepEqual(stalePartialFromRecheck.items, []);

  // Even with the new reviewId, load-rest is no longer an offered choice.
  const newPartialFromReader = readRecipientChoice(
    formValues(rechecked.review.reviewId, "load-rest"),
    rechecked.review,
  );
  assert.equal(newPartialFromReader.status, "needs-choice");
  assert.equal(newPartialFromReader.reason, "invalid-choice");
  assert.deepEqual(newPartialFromReader.items, []);

  const newPartialFromRecheck = recheckRecipientChoice(
    formValues(rechecked.review.reviewId, "load-rest"),
    rechecked.review,
    belt,
    recoveredFacts(),
  );
  assert.equal(newPartialFromRecheck.status, "needs-choice");
  assert.equal(newPartialFromRecheck.reason, "invalid-choice");
  assert.deepEqual(newPartialFromRecheck.items, []);

  // Stale load-all from the initial reviewId cannot bypass the refreshed screen.
  const staleLoadAll = readRecipientChoice(
    formValues(initialReview.reviewId, "load-all"),
    rechecked.review,
  );
  assert.equal(staleLoadAll.status, "refreshed");
  assert.equal(staleLoadAll.reason, "stale-review");
  assert.deepEqual(staleLoadAll.items, []);

  // 5. Explicit new load-all choice on the refreshed review returns all items
  //    in the full original order via both reader and recheck.
  const explicitFromReader = readRecipientChoice(
    formValues(rechecked.review.reviewId, "load-all"),
    rechecked.review,
  );
  assert.equal(explicitFromReader.status, "continue");
  assert.equal(explicitFromReader.choice, "load-all");
  assert.equal(explicitFromReader.reviewId, rechecked.review.reviewId);
  assert.deepEqual(explicitFromReader.items, belt.items);

  const explicitFromRecheck = recheckRecipientChoice(
    formValues(rechecked.review.reviewId, "load-all"),
    rechecked.review,
    belt,
    recoveredFacts(),
  );
  assert.equal(explicitFromRecheck.status, "continue");
  assert.equal(explicitFromRecheck.choice, "load-all");
  assert.equal(explicitFromRecheck.reviewId, rechecked.review.reviewId);
  assert.deepEqual(explicitFromRecheck.items, belt.items);
  assert.deepEqual(
    explicitFromRecheck.items.map((item) =>
      item.kind === "skill" ? item.name : item.server,
    ),
    expectedOrder,
  );

  assert.equal(JSON.stringify(belt), before);
});

test("cancelling on the refreshed screen returns no items and skips extra availability checks", async () => {
  const preview = await createReviewedImport();
  const belt = preview.belt;
  const before = JSON.stringify(belt);

  const initialReview = reviewRecipientAvailability(belt, initialFacts());
  const rechecked = recheckRecipientChoice(
    formValues(initialReview.reviewId, "load-rest"),
    initialReview,
    belt,
    recoveredFacts(),
  );
  assert.equal(rechecked.status, "refreshed");
  assert.equal(rechecked.reason, "availability-changed");

  // Stale cancel bound to the initial review cannot cancel the refreshed screen.
  let checkCalls = 0;
  const spyFacts = {
    repoAccess() {
      checkCalls += 1;
      return "readable";
    },
    serverPresent() {
      checkCalls += 1;
      return true;
    },
  };
  const staleCancel = recheckRecipientChoice(
    formValues(initialReview.reviewId, "cancel"),
    rechecked.review,
    belt,
    spyFacts,
  );
  assert.equal(staleCancel.status, "refreshed");
  assert.equal(staleCancel.reason, "stale-review");
  assert.deepEqual(staleCancel.items, []);

  // Explicit cancel on the refreshed screen succeeds via reader and recheck.
  const cancelledByReader = readRecipientChoice(
    formValues(rechecked.review.reviewId, "cancel"),
    rechecked.review,
  );
  assert.equal(cancelledByReader.status, "cancelled");
  assert.deepEqual(cancelledByReader.items, []);
  assert.ok(
    renderPage(cancelledByReader.view).includes(
      "Import cancelled. No items were loaded.",
    ),
  );

  const cancelledByRecheck = recheckRecipientChoice(
    formValues(rechecked.review.reviewId, "cancel"),
    rechecked.review,
    belt,
    spyFacts,
  );
  assert.equal(cancelledByRecheck.status, "cancelled");
  assert.deepEqual(cancelledByRecheck.items, []);
  assert.ok(
    renderPage(cancelledByRecheck.view).includes(
      "Import cancelled. No items were loaded.",
    ),
  );
  assert.equal(checkCalls, 0);
  assert.equal(JSON.stringify(belt), before);
});
