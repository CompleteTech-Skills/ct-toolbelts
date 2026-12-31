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

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_C = "1111111111111111111111111111111111111111";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";

function mixedBelt() {
  return {
    name: "mixed-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "open-guide",
        repo: "github.com/example-org/open-skills",
        path: "skills/open-guide",
        commit: COMMIT_A,
      },
      {
        kind: "skill",
        name: "private-helper",
        repo: "github.com/example-org/private-skills",
        path: "skills/private-helper",
        commit: COMMIT_B,
      },
      {
        kind: "skill",
        name: "unknown-helper",
        repo: "github.com/example-org/unknown-skills",
        path: "skills/unknown-helper",
        commit: COMMIT_C,
      },
      {
        kind: "tool",
        server: "local-missing",
        tools: [
          { name: "read_local", fingerprint: FP_1 },
          { name: "write_local", fingerprint: FP_2 },
        ],
      },
      {
        kind: "tool",
        server: "remote-tools",
        package: "npm:@example-org/remote-tools@1.0.0",
        tools: [{ name: "check_remote", fingerprint: FP_3 }],
      },
    ],
  };
}

function mixedFacts() {
  return {
    repoAccess(repo) {
      if (repo.endsWith("/open-skills")) return "readable";
      if (repo.endsWith("/private-skills")) return "no-access";
      return "unknown";
    },
    serverPresent() {
      return false;
    },
  };
}

function offeredChoices(html) {
  return [...html.matchAll(/name="choice" value="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

test("mixed belt shows every unavailable label, affected tool, explanation, remainder, and offered choices only", () => {
  const belt = mixedBelt();
  const review = reviewRecipientAvailability(belt, mixedFacts());

  assert.deepEqual(review.availability.choices, ["load-rest", "cancel"]);
  assert.equal(review.availability.unavailable.length, 3);
  assert.equal(review.availability.available.length, 2);

  const view = recipientChoiceView(review);
  const html = renderPage(view);
  const update = renderUpdate(view);

  // Unavailable labels
  assert.ok(html.includes("private-helper"));
  assert.ok(html.includes("unknown-helper"));
  assert.ok(html.includes("local-missing"));

  // Affected tools for the absent local server
  assert.ok(html.includes("read_local"));
  assert.ok(html.includes("write_local"));

  // Explanations from checkAvailability
  for (const entry of review.availability.unavailable) {
    assert.ok(html.includes(entry.message));
  }

  // Remaining items
  assert.ok(html.includes("open-guide"));
  assert.ok(html.includes("remote-tools"));
  assert.ok(html.includes("check_remote"));
  assert.ok(html.includes("npm:@example-org/remote-tools@1.0.0"));

  // Only offered choices are rendered (load-rest and cancel, never load-all)
  assert.deepEqual(offeredChoices(html), ["load-rest", "cancel"]);
  assert.ok(!html.includes("Load all items"));
  assert.ok(html.includes("Load remaining items"));
  assert.ok(html.includes("Cancel import"));
  assert.equal(update.title, "Check item availability");
  assert.match(
    update.announcement ?? "",
    /Unavailable: 2 skills and 2 tools in 1 server group; remaining: 1 skill and 1 tool in 1 server group for mixed-belt\./,
  );

  // Resolving load-rest returns only the selected remainder
  const result = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["load-rest"],
    },
    review,
  );
  assert.equal(result.status, "continue");
  assert.equal(result.choice, "load-rest");
  assert.equal(result.reviewId, review.reviewId);
  assert.deepEqual(result.items, [belt.items[0], belt.items[4]]);

  // Unoffered load-all is refused
  const refused = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["load-all"],
    },
    review,
  );
  assert.equal(refused.status, "needs-choice");
  assert.equal(refused.reason, "invalid-choice");
  assert.deepEqual(refused.items, []);
});

test("all available belt offers load-all and cancel and returns all items on load-all", () => {
  const belt = mixedBelt();
  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });

  assert.deepEqual(review.availability.choices, ["load-all", "cancel"]);
  const html = renderPage(recipientChoiceView(review));

  assert.deepEqual(offeredChoices(html), ["load-all", "cancel"]);
  assert.ok(html.includes("All items are available to check and load."));
  assert.ok(!html.includes("Load remaining items"));

  const ok = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["load-all"],
    },
    review,
  );
  assert.equal(ok.status, "continue");
  assert.equal(ok.choice, "load-all");
  assert.deepEqual(ok.items, belt.items);

  const refused = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["load-rest"],
    },
    review,
  );
  assert.equal(refused.status, "needs-choice");
  assert.equal(refused.reason, "invalid-choice");
  assert.deepEqual(refused.items, []);
});

test("none available belt offers only cancel and refuses load-all and load-rest", () => {
  const belt = {
    name: "empty-availability-belt",
    version: "1.0.0",
    items: [mixedBelt().items[1], mixedBelt().items[3]],
  };
  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });

  assert.deepEqual(review.availability.choices, ["cancel"]);
  const html = renderPage(recipientChoiceView(review));

  assert.deepEqual(offeredChoices(html), ["cancel"]);
  assert.ok(html.includes("No items can be loaded from this belt."));
  assert.ok(!html.includes("Load all items"));
  assert.ok(!html.includes("Load remaining items"));

  for (const choice of ["load-all", "load-rest"]) {
    const refused = readRecipientChoice(
      {
        action: [RECIPIENT_CHOICE_ACTION],
        reviewId: [review.reviewId],
        choice: [choice],
      },
      review,
    );
    assert.equal(refused.status, "needs-choice");
    assert.equal(refused.reason, "invalid-choice");
    assert.deepEqual(refused.items, []);
  }

  const cancelled = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["cancel"],
    },
    review,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
});

test("cancellation, missing choice, invalid action, and stale choice cannot continue", () => {
  const belt = mixedBelt();
  const review = reviewRecipientAvailability(belt, mixedFacts());
  const differentReview = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });
  assert.notEqual(review.reviewId, differentReview.reviewId);

  // Cancellation
  const cancelled = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["cancel"],
    },
    review,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);

  // Missing, blank, and duplicate choice
  for (const values of [
    { action: [RECIPIENT_CHOICE_ACTION], reviewId: [review.reviewId] },
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["   "],
    },
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["load-rest", "cancel"],
    },
  ]) {
    const missing = readRecipientChoice(values, review);
    assert.equal(missing.status, "needs-choice");
    assert.equal(missing.reason, "missing-choice");
    assert.deepEqual(missing.items, []);
  }

  // Invalid action
  const badAction = readRecipientChoice(
    {
      action: ["load-now"],
      reviewId: [review.reviewId],
      choice: ["load-rest"],
    },
    review,
  );
  assert.equal(badAction.status, "refreshed");
  assert.equal(badAction.reason, "invalid-action");
  assert.deepEqual(badAction.items, []);

  // Stale reviewId from another availability outcome
  const stale = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [differentReview.reviewId],
      choice: ["load-all"],
    },
    review,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);

  // Missing reviewId
  const missingReviewId = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      choice: ["load-rest"],
    },
    review,
  );
  assert.equal(missingReviewId.status, "refreshed");
  assert.equal(missingReviewId.reason, "stale-review");
  assert.deepEqual(missingReviewId.items, []);

  // Explicit reviewId option
  const explicitOk = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: ["custom-review"],
      choice: ["load-rest"],
    },
    review,
    { reviewId: "custom-review" },
  );
  assert.equal(explicitOk.status, "continue");
  assert.equal(explicitOk.reviewId, "custom-review");
  assert.deepEqual(explicitOk.items, [belt.items[0], belt.items[4]]);
});

test("escapes literal markup and leaves reviewed items unchanged", () => {
  const item = Object.freeze({
    kind: "tool",
    server: "srv<script>x</script>",
    tools: Object.freeze([
      Object.freeze({ name: "tool<b>1</b>", fingerprint: FP_1 }),
    ]),
  });
  const belt = Object.freeze({
    name: "belt&name",
    version: "1.0.0",
    items: Object.freeze([item]),
  });
  const before = JSON.stringify(belt);

  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => false,
  });
  const html = renderPage(
    recipientChoiceView(review, { notice: "Watch <i>this</i> & review" }),
  );

  assert.equal(JSON.stringify(belt), before);
  assert.ok(html.includes("belt&amp;name"));
  assert.ok(html.includes("srv&lt;script&gt;x&lt;/script&gt;"));
  assert.ok(html.includes("tool&lt;b&gt;1&lt;/b&gt;"));
  assert.ok(html.includes("Watch &lt;i&gt;this&lt;/i&gt; &amp; review"));
  assert.ok(!html.includes("<script>x</script>"));
});

test("follows offline import preview directly without loading items", async () => {
  const yaml = `format_version: 1
name: imported-belt
version: 2.0.0
items:
  - kind: skill
    name: open-skill
    repo: github.com/example-org/open
    path: skills/open-skill
    commit: ${COMMIT_A}
  - kind: skill
    name: private-skill
    repo: github.com/example-org/private
    path: skills/private-skill
    commit: ${COMMIT_B}
`;
  const bytes = new TextEncoder().encode(yaml);
  const preview = await previewImport(
    { kind: "file", path: "/fixture/imported-belt.yaml" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield bytes;
          })(),
        };
      },
      async fetch() {
        throw new Error("fetch must not be called offline");
      },
    },
  );
  assert.equal(preview.status, "preview");

  const review = reviewRecipientAvailability(preview.belt, {
    repoAccess: (repo) => (repo.endsWith("/open") ? "readable" : "no-access"),
    serverPresent: () => false,
  });
  const resolved = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["load-rest"],
    },
    review,
  );
  assert.equal(resolved.status, "continue");
  assert.equal(resolved.items.length, 1);
  assert.equal(resolved.items[0].name, "open-skill");
});
