import test from "node:test";
import assert from "node:assert/strict";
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
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

const belt = {
  name: "empty-remainder-review",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "private-reference",
      repo: "github.com/example-org/private-reference",
      path: "skills/private-reference",
      commit: COMMIT_A,
    },
    {
      kind: "skill",
      name: "unchecked-helper",
      repo: "github.com/example-org/unchecked-helper",
      path: "skills/unchecked-helper",
      commit: COMMIT_B,
    },
    {
      kind: "tool",
      server: "recipient-local",
      tools: [
        { name: "read_workspace", fingerprint: FP_A },
        { name: "write_workspace", fingerprint: FP_B },
      ],
    },
  ],
};

const initialFacts = {
  repoAccess(repo) {
    return repo.endsWith("private-reference") ? "no-access" : "unknown";
  },
  serverPresent() {
    return false;
  },
};

const oneSkillRecoveredFacts = {
  repoAccess(repo) {
    return repo.endsWith("private-reference") ? "readable" : "unknown";
  },
  serverPresent() {
    return false;
  },
};

const allRecoveredFacts = {
  repoAccess() {
    return "readable";
  },
  serverPresent(server) {
    return server === "recipient-local";
  },
};

function form(review, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [review.reviewId],
    choice: [choice],
  };
}

function labels(items) {
  return items.map((item) => (item.kind === "skill" ? item.name : item.server));
}

function offeredChoices(html) {
  return [...html.matchAll(/name="choice" value="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

function assertSnapshot(review, expected) {
  const availability = review.availability;
  assert.deepEqual(labels(availability.available), expected.available);
  assert.deepEqual(
    availability.unavailable.map((entry) => [entry.label, entry.reason]),
    expected.unavailable,
  );
  assert.deepEqual(availability.choices, expected.choices);

  const view = recipientChoiceView(review);
  const html = renderPage(view);
  const update = renderUpdate(view);
  assert.deepEqual(offeredChoices(html), expected.choices);
  assert.match(update.announcement ?? "", new RegExp(expected.summary));

  for (const [label, reason] of expected.unavailable) {
    assert.ok(html.includes(label), `picker should name ${label}`);
    const reasonText = {
      "repo-no-access": "Repository not accessible",
      "repo-not-checked": "Repository access could not be checked",
      "server-without-address": "Local server not present and has no address",
    }[reason];
    assert.ok(html.includes(reasonText), `picker should explain ${reason}`);
  }
  if (expected.unavailable.some(([label]) => label === "recipient-local")) {
    assert.ok(html.includes("read_workspace"));
    assert.ok(html.includes("write_workspace"));
  }

  const cancelled = readRecipientChoice(form(review, "cancel"), review);
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  assert.ok(
    renderPage(cancelled.view).includes(
      "Import cancelled. No items were loaded.",
    ),
  );
  return html;
}

test("recipient review tracks an empty remainder through partial and full recovery", () => {
  const initial = reviewRecipientAvailability(belt, initialFacts);
  const initialHtml = assertSnapshot(initial, {
    available: [],
    unavailable: [
      ["private-reference", "repo-no-access"],
      ["unchecked-helper", "repo-not-checked"],
      ["recipient-local", "server-without-address"],
    ],
    choices: ["cancel"],
    summary:
      "No items are available for empty-remainder-review; 3 items unavailable\\.",
  });

  const forgedContinue = readRecipientChoice(
    form(initial, "load-rest"),
    initial,
  );
  assert.equal(forgedContinue.status, "needs-choice");
  assert.deepEqual(forgedContinue.items, []);
  assert.ok(!initialHtml.includes("Load remaining items"));

  const partialReview = reviewRecipientAvailability(
    belt,
    oneSkillRecoveredFacts,
  );
  const partialHtml = assertSnapshot(partialReview, {
    available: ["private-reference"],
    unavailable: [
      ["unchecked-helper", "repo-not-checked"],
      ["recipient-local", "server-without-address"],
    ],
    choices: ["load-rest", "cancel"],
    summary:
      "2 unavailable items and 1 remaining item for empty-remainder-review\\.",
  });
  const partial = readRecipientChoice(
    form(partialReview, "load-rest"),
    partialReview,
  );
  assert.equal(partial.status, "continue");
  assert.deepEqual(labels(partial.items), ["private-reference"]);
  assert.ok(!partialHtml.includes("Load all items"));

  const recovered = recheckRecipientChoice(
    form(partialReview, "load-rest"),
    partialReview,
    belt,
    allRecoveredFacts,
  );
  assert.equal(recovered.status, "refreshed");
  assert.deepEqual(recovered.items, []);
  const fullReview = recovered.review;
  const fullHtml = assertSnapshot(fullReview, {
    available: ["private-reference", "unchecked-helper", "recipient-local"],
    unavailable: [],
    choices: ["load-all", "cancel"],
    summary: "All 3 items are available for empty-remainder-review\\.",
  });
  const full = readRecipientChoice(form(fullReview, "load-all"), fullReview);
  assert.equal(full.status, "continue");
  assert.deepEqual(labels(full.items), labels(belt.items));
  assert.ok(!fullHtml.includes("Load remaining items"));
});
