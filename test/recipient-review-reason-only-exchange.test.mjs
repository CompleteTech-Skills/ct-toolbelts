import assert from "node:assert/strict";
import test from "node:test";
import { checkAvailability } from "../packages/core/src/unavailable-items.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";

function skill(name, repo, path, commit) {
  return {
    kind: "skill",
    name,
    repo: `github.com/example-org/${repo}`,
    path,
    commit,
  };
}

const copy = skill("check-copy", "editorial", "skills/copy", "a".repeat(40));
const layout = skill("check-layout", "design", "skills/layout", "b".repeat(40));
const guide = skill("read-guide", "shared", "skills/guide", "c".repeat(40));
const preview = {
  kind: "tool",
  server: "local-preview",
  tools: [
    { name: "open_page", fingerprint: `sha256:${"1".repeat(64)}` },
    { name: "list_links", fingerprint: `sha256:${"2".repeat(64)}` },
  ],
};
const belt = {
  name: "site-review",
  version: "1.0.0",
  items: [copy, guide, layout, preview],
};

const reasons = {
  "repo-not-checked": [
    "Repository access could not be checked",
    /access could not be checked/,
  ],
  "repo-no-access": ["Repository not accessible", /access is unavailable/],
  "server-presence-not-checked": [
    "Local server presence could not be checked",
    /presence of local server .* could not be checked/,
  ],
  "server-without-address": [
    "Local server not present and has no address",
    /not present and has no package or URL address/,
  ],
};

function rowValues(node) {
  if (typeof node === "string") return [node];
  if (node.tag === "dt") return [];
  return node.children.flatMap(rowValues);
}

function formValues(form) {
  const values = {};
  for (const { tag, attrs } of form.children) {
    if (tag === "input" && !attrs.disabled) {
      (values[attrs.name] ??= []).push(attrs.value);
    }
  }
  return values;
}

function checkReview(facts, expectedReasons, previousLoadRest) {
  const availability = checkAvailability(belt.items, facts);
  const review = reviewRecipientAvailability(belt, facts);
  assert.deepEqual(review.availability, availability);
  assert.deepEqual(availability.available, [guide]);
  assert.deepEqual(availability.choices, ["load-rest", "cancel"]);
  assert.deepEqual(
    availability.unavailable.map(({ item }) => item),
    [copy, layout, preview],
  );
  assert.deepEqual(
    availability.unavailable.map(({ reason }) => reason),
    expectedReasons,
  );

  let view;
  if (previousLoadRest) {
    assert.notEqual(review.reviewId, previousLoadRest.reviewId[0]);
    const stale = readRecipientChoice(previousLoadRest, review);
    assert.equal(stale.status, "refreshed");
    assert.equal(stale.reason, "stale-review");
    assert.deepEqual(stale.items, []);
    view = stale.view;
  } else {
    view = recipientChoiceView(review);
  }

  // Both repository reasons occur on every screen. Check each explanation in its own row.
  const [blocked, remaining] = view.body.filter(
    (node) => node.tag === "section",
  );
  const rows = blocked.children.find((node) => node.tag === "ul").children;
  assert.equal(rows.length, 3);
  for (const [index, entry] of availability.unavailable.entries()) {
    const { item, reason, message } = entry;
    const [heading, explanation] = reasons[reason];
    assert.match(message, explanation);
    assert.ok(message.includes(item.repo ?? item.server));
    const details =
      item.kind === "skill"
        ? [item.repo, item.path, item.commit]
        : ["open_page", "list_links"];
    assert.deepEqual(rowValues(rows[index]), [
      item.name ?? item.server,
      heading,
      message,
      ...details,
    ]);
  }
  assert.ok(rowValues(remaining).includes(guide.name));

  const forms = view.body.filter((node) => node.tag === "form").map(formValues);
  assert.deepEqual(
    forms,
    ["load-rest", "cancel"].map((choice) => ({
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: [choice],
    })),
  );
  return { review, loadRest: forms[0], cancel: forms[1] };
}

test("changing only the reasons for the same unavailable folders and tools requires a fresh choice", () => {
  const original = structuredClone(belt);
  const access = new Map([
    [copy.repo, "unknown"],
    [layout.repo, "no-access"],
    [guide.repo, "readable"],
  ]);
  const facts = {
    repoAccess: (repo) => access.get(repo),
    serverPresent() {
      throw new Error("Local inventory check failed");
    },
  };
  const initial = checkReview(facts, [
    "repo-not-checked",
    "repo-no-access",
    "server-presence-not-checked",
  ]);

  access.set(copy.repo, "no-access");
  access.set(layout.repo, "unknown");
  const swapped = checkReview(
    facts,
    ["repo-no-access", "repo-not-checked", "server-presence-not-checked"],
    initial.loadRest,
  );

  const absent = { ...facts, serverPresent: () => false };
  const latest = checkReview(
    absent,
    ["repo-no-access", "repo-not-checked", "server-without-address"],
    swapped.loadRest,
  );
  assert.equal(
    reviewRecipientAvailability(belt, absent).reviewId,
    latest.review.reviewId,
  );

  assert.deepEqual(readRecipientChoice(latest.loadRest, latest.review), {
    status: "continue",
    reviewId: latest.review.reviewId,
    choice: "load-rest",
    items: [guide],
  });
  const cancelled = readRecipientChoice(latest.cancel, latest.review);
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  assert.deepEqual(belt, original);
});
