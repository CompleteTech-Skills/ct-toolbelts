import assert from "node:assert/strict";
import test from "node:test";
import { chooseItems } from "../packages/core/src/unavailable-items.ts";
import {
  diffRecipientAvailability,
  recheckRecipientChoiceWithDiff,
} from "../packages/picker/src/recipient-availability-diff.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recipientSurvivorReviewView } from "../packages/picker/src/recipient-survivor-review.ts";

const design = {
  kind: "skill",
  name: "check-layout",
  repo: "github.com/example-org/design",
  path: "skills/check-layout",
  commit: "a".repeat(40),
};
const copy = {
  kind: "skill",
  name: "check-copy",
  repo: "github.com/example-org/editorial",
  path: "skills/check-copy",
  commit: "b".repeat(40),
};
const local = {
  kind: "tool",
  server: "local-preview",
  tools: [
    { name: "preview", fingerprint: `sha256:${"1".repeat(64)}` },
    { name: "inspect", fingerprint: `sha256:${"2".repeat(64)}` },
  ],
};
const docs = {
  kind: "tool",
  server: "docs-preview",
  tools: [{ name: "preview", fingerprint: `sha256:${"3".repeat(64)}` }],
};
const belt = {
  name: "review-site",
  version: "1.0.0",
  items: [design, copy, local, docs],
};

function facts(designAccess, copyAccess, localPresent) {
  return {
    repoAccess: (repo) => (repo === design.repo ? designAccess : copyAccess),
    serverPresent: (server) => server === docs.server || localPresent,
  };
}

const reasons = {
  "repo-no-access": "Repository not accessible",
  "repo-not-checked": "Repository access could not be checked",
  "server-without-address": "Local server not present and has no address",
};

function members(item) {
  return item.kind === "skill"
    ? [[item.name, `Folder: ${item.repo}/${item.path}`]]
    : item.tools.map((tool) => [`${item.server} / ${tool.name}`]);
}

function elements(nodes, tag) {
  return nodes.flatMap((node) => {
    if (typeof node === "string") return [];
    return node.tag === tag ? [node] : elements(node.children, tag);
  });
}

function textLines(node) {
  return typeof node === "string" ? [node] : node.children.flatMap(textLines);
}

function submit(review, choice, currentFacts) {
  return recheckRecipientChoiceWithDiff(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: [choice],
    },
    review,
    belt,
    currentFacts,
  );
}

function checkSnapshot(review, currentFacts, retained, omitted) {
  const { availability } = review;
  assert.deepEqual(availability.choices, ["load-rest", "cancel"]);
  assert.deepEqual(
    availability.unavailable.map(({ item, reason }) => [item, reason]),
    omitted,
  );
  const proposal = chooseItems(availability, "load-rest");
  assert.deepEqual(proposal, { status: "continue", items: retained });
  const confirmed = submit(review, "load-rest", currentFacts);
  assert.equal(confirmed.status, "continue");
  assert.deepEqual(confirmed.items, proposal.items);

  // Expand each proposed server into the individual tools shown in the review.
  const view = recipientSurvivorReviewView(belt, currentFacts);
  const columns = elements(view.body, "td").map((cell) =>
    elements(cell.children, "li").map(textLines),
  );
  const excluded = availability.unavailable.flatMap(
    ({ item, reason, message }) =>
      members(item).map((row) => [
        ...row,
        `Reason: ${reasons[reason]}`,
        message,
      ]),
  );
  assert.deepEqual(columns, [proposal.items.flatMap(members), excluded]);

  const cancelled = submit(review, "cancel", currentFacts);
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
}

function changeIdentity(item) {
  if (item.kind === "skill") return [item.name, "skill", item.repo, item.path];
  const tools = item.tools.map((tool) => tool.name);
  return [item.server, "tool", item.server, ...tools];
}

function refresh(previous, currentFacts) {
  const result = submit(previous, "load-rest", currentFacts);
  assert.equal(result.status, "refreshed");
  assert.equal(result.reason, "availability-changed");
  assert.deepEqual(result.items, []);
  const diff = diffRecipientAvailability(previous, result.review);
  assert.deepEqual(result.diff, diff);
  assert.equal(diff.hasChanges, true);

  // Inspect only the changes section, so the full choice screen below it
  // cannot supply a missing name, affected tool or reason.
  const [changes] = elements(result.view.body, "section");
  const rows = elements(changes.children, "li").map((row) => [
    ...elements(row.children, "strong").flatMap(textLines),
    ...elements(row.children, "dd").flatMap(textLines),
  ]);
  assert.deepEqual(rows, [
    ...diff.newlyUnavailable.map(({ item, reason, message }) => [
      ...changeIdentity(item),
      reasons[reason],
      message,
    ]),
    ...diff.returned.map(({ item, previousReason }) => [
      ...changeIdentity(item),
      reasons[previousReason],
    ]),
    ...diff.changedReasons.map((change) => [
      ...changeIdentity(change.item),
      reasons[change.previousReason],
      change.previousMessage,
      reasons[change.currentReason],
      change.currentMessage,
    ]),
  ]);
  return result;
}

test("each recheck reconciles availability changes with the survivor rows and proposed remainder", () => {
  const original = structuredClone(belt);
  const initialFacts = facts("no-access", "readable", true);
  const initial = reviewRecipientAvailability(belt, initialFacts);
  checkSnapshot(
    initial,
    initialFacts,
    [copy, local, docs],
    [[design, "repo-no-access"]],
  );

  const changedFacts = facts("readable", "unknown", false);
  const changed = refresh(initial, changedFacts);
  const missing = [
    [copy, "repo-not-checked"],
    [local, "server-without-address"],
  ];
  assert.deepEqual(
    changed.diff.newlyUnavailable.map(({ item, reason }) => [item, reason]),
    missing,
  );
  assert.deepEqual(changed.diff.newlyUnavailable[1].tools, [
    "preview",
    "inspect",
  ]);
  assert.deepEqual(
    changed.diff.returned.map(({ item, previousReason }) => [
      item,
      previousReason,
    ]),
    [[design, "repo-no-access"]],
  );
  assert.deepEqual(changed.diff.changedReasons, []);
  checkSnapshot(changed.review, changedFacts, [design, docs], missing);

  const deniedFacts = facts("readable", "no-access", false);
  const denied = refresh(changed.review, deniedFacts);
  assert.deepEqual(denied.diff.returned, []);
  assert.deepEqual(denied.diff.newlyUnavailable, []);
  assert.deepEqual(
    denied.diff.changedReasons.map(
      ({ item, previousReason, currentReason }) => [
        item,
        previousReason,
        currentReason,
      ],
    ),
    [[copy, "repo-not-checked", "repo-no-access"]],
  );
  checkSnapshot(
    denied.review,
    deniedFacts,
    [design, docs],
    [
      [copy, "repo-no-access"],
      [local, "server-without-address"],
    ],
  );

  const restoredFacts = facts("readable", "no-access", true);
  const restored = refresh(denied.review, restoredFacts);
  assert.deepEqual(restored.diff.newlyUnavailable, []);
  assert.deepEqual(restored.diff.changedReasons, []);
  assert.deepEqual(
    restored.diff.returned.map(({ item, tools, previousReason }) => [
      item,
      tools,
      previousReason,
    ]),
    [[local, ["preview", "inspect"], "server-without-address"]],
  );
  checkSnapshot(
    restored.review,
    restoredFacts,
    [design, local, docs],
    [[copy, "repo-no-access"]],
  );
  assert.deepEqual(belt, original);
});
