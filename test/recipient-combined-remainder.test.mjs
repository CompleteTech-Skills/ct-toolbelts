import test from "node:test";
import assert from "node:assert/strict";
import { buildServerRefusalRemainder } from "../packages/core/src/server-refusal-remainder.ts";
import { checkAvailability } from "../packages/core/src/unavailable-items.ts";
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

const COMMIT_OPEN = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_PRIV_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const COMMIT_PRIV_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const FP_PRESENT_SHARED =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_PRESENT_STATUS =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_DECLINED_SHARED =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";
const FP_DECLINED_WRITE =
  "sha256:4444444444444444444444444444444444444444444444444444444444444444";

const PRIVATE_REPO = "github.com/example-org/private-skills";
const OPEN_REPO = "github.com/example-org/open-skills";

function deepFreeze(value) {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function offeredChoices(html) {
  return [...html.matchAll(/name="choice" value="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

function makeFixtureBelt() {
  return deepFreeze({
    format_version: 1,
    name: "combined-remainder-belt",
    version: "1.2.0",
    description: "Fixture belt for combined access and server refusal checks.",
    license: "CC-BY-4.0",
    tasks: ["check combined remainder"],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "open-guide",
        repo: OPEN_REPO,
        path: "skills/open-guide",
        commit: COMMIT_OPEN,
        found_on: ["catalog-a"],
      },
      {
        kind: "skill",
        name: "private-alpha",
        repo: PRIVATE_REPO,
        path: "skills/alpha",
        commit: COMMIT_PRIV_A,
      },
      {
        kind: "tool",
        server: "present-docs",
        package: "npm:@example-org/present-docs@1.0.0",
        tools: [
          { name: "search_docs", fingerprint: FP_PRESENT_SHARED },
          { name: "read_status", fingerprint: FP_PRESENT_STATUS },
        ],
      },
      {
        kind: "tool",
        server: "declined-docs",
        package: "npm:@example-org/declined-docs@2.3.4",
        tools: [
          { name: "search_docs", fingerprint: FP_DECLINED_SHARED },
          { name: "write_draft", fingerprint: FP_DECLINED_WRITE },
        ],
      },
      {
        kind: "skill",
        name: "private-beta",
        repo: PRIVATE_REPO,
        path: "skills/beta",
        commit: COMMIT_PRIV_B,
      },
    ],
  });
}

function makeKnownServers() {
  return deepFreeze([
    {
      server: "present-docs",
      package: "npm:@example-org/present-docs@1.0.0",
    },
  ]);
}

function makeRecipientFacts() {
  const seenRepos = [];
  const seenServers = [];
  return {
    seenRepos,
    seenServers,
    facts: {
      repoAccess(repo) {
        seenRepos.push(repo);
        if (repo === OPEN_REPO) return "readable";
        if (repo === PRIVATE_REPO) return "no-access";
        return "unknown";
      },
      serverPresent(server) {
        seenServers.push(server);
        return server === "present-docs";
      },
    },
  };
}

function collectOmissions(refusal, availability) {
  const serverOmissions = refusal.excluded.map((entry) => ({
    kind: "tool",
    name: entry.server,
    reason: entry.reason,
    tools: [...entry.tools],
  }));
  const accessOmissions = availability.unavailable.map((entry) => ({
    kind: entry.item.kind,
    name: entry.label,
    path: entry.item.kind === "skill" ? entry.item.path : null,
    reason: entry.reason,
    tools: [...entry.tools],
  }));
  return [...serverOmissions, ...accessOmissions];
}

test("combined refusal and repo denial preserves exact pins and order, names each omission once, and keeps shared tool on present server", () => {
  const belt = makeFixtureBelt();
  const known = makeKnownServers();
  const beforeBelt = JSON.stringify(belt);
  const beforeKnown = JSON.stringify(known);
  const { facts, seenRepos, seenServers } = makeRecipientFacts();

  const refusal = buildServerRefusalRemainder({
    belt,
    known,
    answers: { "declined-docs": "refuse" },
  });

  assert.equal(refusal.proposedOnly, true);
  assert.equal(refusal.emptyRemainder, false);
  assert.deepEqual(refusal.pendingOffers, []);
  assert.deepEqual(refusal.needsSetup, []);
  assert.deepEqual(refusal.preservedSkills, [
    "open-guide",
    "private-alpha",
    "private-beta",
  ]);
  assert.deepEqual(refusal.presentServers, [
    {
      itemIndex: 2,
      server: "present-docs",
      tools: ["search_docs", "read_status"],
    },
  ]);

  const directAvailability = checkAvailability(refusal.remainder.items, facts);
  const review = reviewRecipientAvailability(refusal.remainder, facts);
  assert.deepEqual(review.availability, directAvailability);

  // Only supplied facts were queried for the surviving skills; addressed
  // servers are already resolved by package pin and need no serverPresent probe.
  assert.deepEqual(seenRepos, [
    OPEN_REPO,
    PRIVATE_REPO,
    PRIVATE_REPO,
    OPEN_REPO,
    PRIVATE_REPO,
    PRIVATE_REPO,
  ]);
  assert.deepEqual(seenServers, []);

  // Original order and exact pins remain intact after both stages.
  const expectedFinalItems = [belt.items[0], belt.items[2]];
  assert.deepEqual(directAvailability.available, expectedFinalItems);
  assert.deepEqual(review.availability.choices, ["load-rest", "cancel"]);

  // Each omission appears exactly once with its exact reason.
  const omissions = collectOmissions(refusal, review.availability);
  assert.deepEqual(omissions, [
    {
      kind: "tool",
      name: "declined-docs",
      reason: "refused",
      tools: ["search_docs", "write_draft"],
    },
    {
      kind: "skill",
      name: "private-alpha",
      path: "skills/alpha",
      reason: "repo-no-access",
      tools: [],
    },
    {
      kind: "skill",
      name: "private-beta",
      path: "skills/beta",
      reason: "repo-no-access",
      tools: [],
    },
  ]);
  assert.equal(new Set(omissions.map((o) => o.name)).size, omissions.length);

  // Shared tool name remains on the present server with its own fingerprint.
  assert.deepEqual(review.availability.available[1], {
    kind: "tool",
    server: "present-docs",
    package: "npm:@example-org/present-docs@1.0.0",
    tools: [
      { name: "search_docs", fingerprint: FP_PRESENT_SHARED },
      { name: "read_status", fingerprint: FP_PRESENT_STATUS },
    ],
  });

  // Render the recipient choice screen and verify its content and choices.
  const view = recipientChoiceView(review);
  const html = renderPage(view);
  const update = renderUpdate(view);

  assert.equal(update.title, "Check item availability");
  assert.deepEqual(offeredChoices(html), ["load-rest", "cancel"]);
  assert.ok(!html.includes("Load all items"));
  assert.ok(html.includes("Load remaining items"));
  assert.ok(html.includes("Cancel import"));

  // Both inaccessible folders in the same repo are shown individually.
  assert.equal(html.match(/private-alpha/g)?.length, 1);
  assert.equal(html.match(/private-beta/g)?.length, 1);
  assert.ok(html.includes("skills/alpha"));
  assert.ok(html.includes("skills/beta"));
  assert.ok(html.includes(COMMIT_PRIV_A));
  assert.ok(html.includes(COMMIT_PRIV_B));
  assert.ok(html.includes("Repository not accessible"));

  // Declined server is absent from the choice screen remainder.
  assert.ok(!html.includes("declined-docs"));
  assert.ok(!html.includes("write_draft"));

  // Present server and readable skill remain visible with shared tool name.
  assert.ok(html.includes("open-guide"));
  assert.ok(html.includes("present-docs"));
  assert.ok(html.includes("search_docs"));
  assert.ok(html.includes("read_status"));

  // Continuing with load-rest returns exact pins in original order.
  const continued = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["load-rest"],
    },
    review,
  );
  assert.equal(continued.status, "continue");
  assert.equal(continued.choice, "load-rest");
  assert.equal(continued.reviewId, review.reviewId);
  assert.deepEqual(continued.items, expectedFinalItems);

  // Unoffered load-all is refused without returning items.
  const refusedLoadAll = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["load-all"],
    },
    review,
  );
  assert.equal(refusedLoadAll.status, "needs-choice");
  assert.equal(refusedLoadAll.reason, "invalid-choice");
  assert.deepEqual(refusedLoadAll.items, []);

  // Mutating returned copies does not mutate the frozen source belt.
  continued.items[0].found_on.push("mutated");
  continued.items[1].tools[0].name = "mutated";
  assert.equal(JSON.stringify(belt), beforeBelt);
  assert.equal(JSON.stringify(known), beforeKnown);
});

test("cannot offer an empty load when all surviving items are inaccessible", () => {
  const belt = makeFixtureBelt();
  const known = makeKnownServers();
  const onlyPrivateAndDeclined = deepFreeze({
    ...belt,
    items: [belt.items[1], belt.items[3], belt.items[4]],
  });
  const before = JSON.stringify(onlyPrivateAndDeclined);
  const { facts } = makeRecipientFacts();

  const refusal = buildServerRefusalRemainder({
    belt: onlyPrivateAndDeclined,
    known,
    answers: { "declined-docs": "refuse" },
  });
  assert.equal(refusal.emptyRemainder, false);
  assert.equal(refusal.excluded.length, 1);
  assert.equal(refusal.excluded[0].server, "declined-docs");
  assert.equal(refusal.excluded[0].reason, "refused");

  const review = reviewRecipientAvailability(refusal.remainder, facts);
  assert.deepEqual(review.availability.available, []);
  assert.equal(review.availability.unavailable.length, 2);
  assert.deepEqual(review.availability.choices, ["cancel"]);

  const html = renderPage(recipientChoiceView(review));
  assert.deepEqual(offeredChoices(html), ["cancel"]);
  assert.ok(html.includes("No items can be loaded from this belt."));
  assert.ok(!html.includes("Load all items"));
  assert.ok(!html.includes("Load remaining items"));

  for (const choice of ["load-all", "load-rest"]) {
    const blocked = readRecipientChoice(
      {
        action: [RECIPIENT_CHOICE_ACTION],
        reviewId: [review.reviewId],
        choice: [choice],
      },
      review,
    );
    assert.equal(blocked.status, "needs-choice");
    assert.equal(blocked.reason, "invalid-choice");
    assert.deepEqual(blocked.items, []);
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
  assert.equal(JSON.stringify(onlyPrivateAndDeclined), before);
});

test("declining the only server marks emptyRemainder true and exposes no loadable items", () => {
  const belt = makeFixtureBelt();
  const declinedOnly = deepFreeze({
    ...belt,
    items: [belt.items[3]],
  });
  const before = JSON.stringify(declinedOnly);
  const { facts } = makeRecipientFacts();

  const refusal = buildServerRefusalRemainder({
    belt: declinedOnly,
    known: [],
    answers: { "declined-docs": "refuse" },
  });

  assert.equal(refusal.proposedOnly, true);
  assert.equal(refusal.emptyRemainder, true);
  assert.deepEqual(refusal.remainder.items, []);
  assert.equal(refusal.excluded.length, 1);
  assert.equal(refusal.excluded[0].server, "declined-docs");
  assert.equal(refusal.excluded[0].reason, "refused");
  assert.deepEqual(refusal.excluded[0].tools, ["search_docs", "write_draft"]);

  const availability = checkAvailability(refusal.remainder.items, facts);
  assert.deepEqual(availability.available, []);
  assert.deepEqual(availability.unavailable, []);
  // Callers must guard on refusal.emptyRemainder before rendering the choice
  // screen, because checkAvailability([], facts) alone still offers "load-all".
  assert.deepEqual(availability.choices, ["load-all", "cancel"]);

  assert.equal(JSON.stringify(declinedOnly), before);
});

test("cancellation and stale review actions return no items and leave source belt unchanged", () => {
  const belt = makeFixtureBelt();
  const known = makeKnownServers();
  const before = JSON.stringify(belt);
  const { facts } = makeRecipientFacts();

  const refusal = buildServerRefusalRemainder({
    belt,
    known,
    answers: { "declined-docs": "refuse" },
  });
  const review = reviewRecipientAvailability(refusal.remainder, facts);
  const alternateReview = reviewRecipientAvailability(refusal.remainder, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });
  assert.notEqual(review.reviewId, alternateReview.reviewId);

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
  assert.match(cancelled.message, /cancelled/i);

  const stale = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [alternateReview.reviewId],
      choice: ["load-all"],
    },
    review,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);

  assert.equal(JSON.stringify(belt), before);
});
