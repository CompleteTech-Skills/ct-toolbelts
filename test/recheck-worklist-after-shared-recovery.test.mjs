import assert from "node:assert/strict";
import test from "node:test";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import {
  buildRecipientRecheckWorklist,
  recipientRecheckWorklistView,
  refreshRecipientRecheckWorklist,
} from "../packages/picker/src/recipient-recheck-worklist.ts";
import {
  recipientSharedBlockerRecoveryView,
  refreshRecipientSharedBlockerRecovery,
} from "../packages/picker/src/recipient-shared-blocker-recovery.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FP = `sha256:${"a".repeat(64)}`;
const SHARED_REPO = "github.com/example/shared-repo";
const UNRELATED_REPO = "github.com/example/unrelated-repo";
const MISSING_SERVER = "missing-local";
const ADDRESSED_SERVER = "addressed-tools";

const belt = {
  name: "shared-recovery-check",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "docs-guide",
      repo: SHARED_REPO,
      path: "skills/docs-guide",
      commit: COMMIT,
    },
    {
      kind: "skill",
      name: "api-guide",
      repo: SHARED_REPO,
      path: "skills/api-guide",
      commit: COMMIT,
    },
    {
      kind: "skill",
      name: "release-notes",
      repo: UNRELATED_REPO,
      path: "skills/release-notes",
      commit: COMMIT,
    },
    {
      kind: "tool",
      server: MISSING_SERVER,
      tools: [
        { name: "fetch_page", fingerprint: FP },
        { name: "list_pages", fingerprint: FP },
        { name: "export_pdf", fingerprint: FP },
      ],
    },
    {
      kind: "tool",
      server: ADDRESSED_SERVER,
      package: "npm:@example/addressed-tools@1.0.0",
      tools: [{ name: "check_links", fingerprint: FP }],
    },
  ],
};

function makeFacts({
  shared = "unknown",
  unrelated = "unknown",
  missingServer = false,
  calls = null,
} = {}) {
  return {
    repoAccess(repo) {
      if (calls !== null) calls.repo.push(repo);
      const state = repo === SHARED_REPO ? shared : unrelated;
      if (state === "throw") throw new Error("lookup failed");
      return state;
    },
    serverPresent(server) {
      if (calls !== null) calls.server.push(server);
      if (server === MISSING_SERVER) {
        if (missingServer === "throw") throw new Error("inventory unavailable");
        return missingServer;
      }
      return false;
    },
  };
}

function itemKey(item) {
  if (item.kind === "skill") {
    return `skill:${item.repo}:${item.path}:${item.name}`;
  }
  return `tool:${item.server}:${item.tools.map((tool) => tool.name).join(",")}`;
}

function submittedChoices(view) {
  return view.body
    .filter((node) => node.tag === "form")
    .map((form) => {
      const values = Object.fromEntries(
        form.children
          .filter((node) => node.tag === "input")
          .map(({ attrs }) => [attrs.name, [attrs.value]]),
      );
      assert.deepEqual(values.action, [RECIPIENT_CHOICE_ACTION]);
      return values;
    });
}

function assertExactPartition(sourceBelt, availability, offered) {
  const unavailableKeys = availability.unavailable.map((entry) =>
    itemKey(entry.item),
  );
  const offeredKeys = offered.map(itemKey);
  const expectedKeys = sourceBelt.items.map(itemKey);

  // No duplicates inside offered or unavailable sets.
  assert.equal(new Set(offeredKeys).size, offeredKeys.length);
  assert.equal(new Set(unavailableKeys).size, unavailableKeys.length);

  // Offered remainder excludes every unavailable item.
  for (const key of unavailableKeys) {
    assert.equal(offeredKeys.includes(key), false);
  }

  // Together they cover the exact belt item set once each.
  assert.deepEqual(
    [...offeredKeys, ...unavailableKeys].sort(),
    [...expectedKeys].sort(),
  );
}

test("clearing one shared repo blocker preserves remaining worklist positions, reasons, and exact remainder across recovery and fresh review", () => {
  const initialFacts = makeFacts({
    shared: "no-access",
    unrelated: "unknown",
    missingServer: false,
  });
  const initialReview = reviewRecipientAvailability(belt, initialFacts);
  const initialRecovery = recipientSharedBlockerRecoveryView(initialReview);
  const initialWorklist = recipientRecheckWorklistView(initialReview);

  assert.deepEqual(
    initialRecovery.groups.map(({ key, reason, potentialCount }) => [
      key,
      reason,
      potentialCount,
    ]),
    [
      [SHARED_REPO, "repo-no-access", 2],
      [UNRELATED_REPO, "repo-not-checked", 1],
      [MISSING_SERVER, "server-without-address", 3],
    ],
  );
  assert.deepEqual(initialWorklist.worklist.repositories, [
    {
      repo: UNRELATED_REPO,
      skills: [{ name: "release-notes", path: "skills/release-notes" }],
    },
  ]);
  assert.deepEqual(initialWorklist.worklist.servers, []);
  assert.deepEqual(initialWorklist.worklist.confirmedUnavailable, [
    {
      reason: "repo-no-access",
      repo: SHARED_REPO,
      name: "docs-guide",
      path: "skills/docs-guide",
    },
    {
      reason: "repo-no-access",
      repo: SHARED_REPO,
      name: "api-guide",
      path: "skills/api-guide",
    },
    {
      reason: "server-without-address",
      server: MISSING_SERVER,
      tools: ["fetch_page", "list_pages", "export_pdf"],
    },
  ]);

  // Step 1: shared repo clears for both folders; unrelated skill and missing server remain.
  const factsAfterShared = makeFacts({
    shared: "readable",
    unrelated: "unknown",
    missingServer: false,
  });
  const sharedClearedReview = reviewRecipientAvailability(
    belt,
    factsAfterShared,
  );
  const recoveryAfterShared = refreshRecipientSharedBlockerRecovery(
    initialRecovery,
    sharedClearedReview,
  );
  const worklistAfterShared = refreshRecipientRecheckWorklist(
    belt,
    factsAfterShared,
  );
  const freshAfterShared = reviewRecipientAvailability(belt, factsAfterShared);
  const freshWorklistAfterShared = buildRecipientRecheckWorklist(
    freshAfterShared.availability,
  );

  assert.equal(worklistAfterShared.review.reviewId, freshAfterShared.reviewId);
  assert.equal(recoveryAfterShared.review.reviewId, freshAfterShared.reviewId);
  assert.deepEqual(
    recoveryAfterShared.diff.returned.map(({ label }) => label),
    ["docs-guide", "api-guide"],
  );
  assert.deepEqual(
    recoveryAfterShared.groups.map(({ key, reason, potentialCount }) => [
      key,
      reason,
      potentialCount,
    ]),
    [
      [UNRELATED_REPO, "repo-not-checked", 1],
      [MISSING_SERVER, "server-without-address", 3],
    ],
  );
  assert.deepEqual(worklistAfterShared.worklist, freshWorklistAfterShared);
  assert.deepEqual(worklistAfterShared.worklist.repositories, [
    {
      repo: UNRELATED_REPO,
      skills: [{ name: "release-notes", path: "skills/release-notes" }],
    },
  ]);
  assert.deepEqual(worklistAfterShared.worklist.servers, []);
  assert.deepEqual(worklistAfterShared.worklist.confirmedUnavailable, [
    {
      reason: "server-without-address",
      server: MISSING_SERVER,
      tools: ["fetch_page", "list_pages", "export_pdf"],
    },
  ]);
  assert.equal(
    worklistAfterShared.view.announcement,
    `1 check remains. Check access to ${UNRELATED_REPO}.`,
  );

  const recoveryHtml = renderPage(recoveryAfterShared.view);
  const worklistHtml = renderPage(worklistAfterShared.view);
  for (const text of [
    "release-notes",
    MISSING_SERVER,
    "fetch_page",
    "list_pages",
    "export_pdf",
  ]) {
    assert.ok(recoveryHtml.includes(text), `recovery missing ${text}`);
    assert.ok(worklistHtml.includes(text), `worklist missing ${text}`);
  }
  const [loadRestAfterShared] = submittedChoices(worklistAfterShared.view);
  const restResult = readRecipientChoice(
    loadRestAfterShared,
    worklistAfterShared.review,
  );
  assert.equal(restResult.status, "continue");
  assert.equal(restResult.choice, "load-rest");
  assertExactPartition(belt, freshAfterShared.availability, restResult.items);
  assert.deepEqual(restResult.items.map(itemKey), [
    itemKey(belt.items[0]),
    itemKey(belt.items[1]),
    itemKey(belt.items[4]),
  ]);

  // A choice bound to the initial review must be rejected as stale after recovery.
  const [staleLoadRest] = submittedChoices(initialWorklist.view);
  const staleResult = readRecipientChoice(
    staleLoadRest,
    worklistAfterShared.review,
  );
  assert.equal(staleResult.status, "refreshed");
  assert.equal(staleResult.reason, "stale-review");
  assert.deepEqual(staleResult.items, []);

  // Step 2: missing server becomes present; only the unrelated skill check remains.
  const factsAfterServer = makeFacts({
    shared: "readable",
    unrelated: "unknown",
    missingServer: true,
  });
  const serverClearedReview = reviewRecipientAvailability(
    belt,
    factsAfterServer,
  );
  const recoveryAfterServer = refreshRecipientSharedBlockerRecovery(
    recoveryAfterShared,
    serverClearedReview,
  );
  const worklistAfterServer = refreshRecipientRecheckWorklist(
    belt,
    factsAfterServer,
  );
  assert.deepEqual(
    recoveryAfterServer.diff.returned.map(({ label, tools }) => ({
      label,
      tools,
    })),
    [
      {
        label: MISSING_SERVER,
        tools: ["fetch_page", "list_pages", "export_pdf"],
      },
    ],
  );
  assert.deepEqual(
    recoveryAfterServer.groups.map(({ key, reason, potentialCount }) => [
      key,
      reason,
      potentialCount,
    ]),
    [[UNRELATED_REPO, "repo-not-checked", 1]],
  );
  assert.deepEqual(worklistAfterServer.worklist.confirmedUnavailable, []);
  assert.deepEqual(worklistAfterServer.worklist.repositories, [
    {
      repo: UNRELATED_REPO,
      skills: [{ name: "release-notes", path: "skills/release-notes" }],
    },
  ]);
  const [loadRestAfterServer] = submittedChoices(worklistAfterServer.view);
  const restAfterServer = readRecipientChoice(
    loadRestAfterServer,
    worklistAfterServer.review,
  );
  assert.equal(restAfterServer.status, "continue");
  assertExactPartition(
    belt,
    serverClearedReview.availability,
    restAfterServer.items,
  );
});

test("formerly known checks turning unknown are reclassified and ordered like a fresh review", () => {
  const initialFacts = makeFacts({
    shared: "no-access",
    unrelated: "readable",
    missingServer: false,
  });
  const initialReview = reviewRecipientAvailability(belt, initialFacts);
  const initialRecovery = recipientSharedBlockerRecoveryView(initialReview);

  // Step 1: shared repo recovers while the formerly readable unrelated repo becomes unknown.
  const step1Facts = makeFacts({
    shared: "readable",
    unrelated: "unknown",
    missingServer: false,
  });
  const step1Review = reviewRecipientAvailability(belt, step1Facts);
  const step1Recovery = refreshRecipientSharedBlockerRecovery(
    initialRecovery,
    step1Review,
  );
  const step1Worklist = refreshRecipientRecheckWorklist(belt, step1Facts);

  assert.deepEqual(
    step1Recovery.diff.returned.map(({ label }) => label),
    ["docs-guide", "api-guide"],
  );
  assert.deepEqual(
    step1Recovery.diff.newlyUnavailable.map(({ label, reason }) => [
      label,
      reason,
    ]),
    [["release-notes", "repo-not-checked"]],
  );
  assert.deepEqual(
    step1Worklist.worklist,
    buildRecipientRecheckWorklist(step1Review.availability),
  );
  assert.deepEqual(step1Worklist.worklist.repositories, [
    {
      repo: UNRELATED_REPO,
      skills: [{ name: "release-notes", path: "skills/release-notes" }],
    },
  ]);
  assert.deepEqual(step1Worklist.worklist.servers, []);
  assert.deepEqual(step1Worklist.worklist.confirmedUnavailable, [
    {
      reason: "server-without-address",
      server: MISSING_SERVER,
      tools: ["fetch_page", "list_pages", "export_pdf"],
    },
  ]);

  // Step 2: the formerly confirmed missing server check now fails and becomes unknown.
  const step2Facts = makeFacts({
    shared: "readable",
    unrelated: "unknown",
    missingServer: "throw",
  });
  const step2Review = reviewRecipientAvailability(belt, step2Facts);
  const step2Recovery = refreshRecipientSharedBlockerRecovery(
    step1Recovery,
    step2Review,
  );
  const step2Worklist = refreshRecipientRecheckWorklist(belt, step2Facts);
  const freshStep2 = reviewRecipientAvailability(belt, step2Facts);

  assert.deepEqual(
    step2Recovery.diff.changedReasons.map(
      ({ label, previousReason, currentReason, tools }) => ({
        label,
        previousReason,
        currentReason,
        tools,
      }),
    ),
    [
      {
        label: MISSING_SERVER,
        previousReason: "server-without-address",
        currentReason: "server-presence-not-checked",
        tools: ["fetch_page", "list_pages", "export_pdf"],
      },
    ],
  );
  assert.deepEqual(
    step2Recovery.groups.map(({ key, reason, certainty, potentialCount }) => [
      key,
      reason,
      certainty,
      potentialCount,
    ]),
    [
      [UNRELATED_REPO, "repo-not-checked", "incomplete", 1],
      [MISSING_SERVER, "server-presence-not-checked", "incomplete", 3],
    ],
  );
  assert.deepEqual(
    step2Worklist.worklist,
    buildRecipientRecheckWorklist(freshStep2.availability),
  );
  assert.deepEqual(step2Worklist.worklist.confirmedUnavailable, []);
  assert.deepEqual(step2Worklist.worklist.servers, [
    {
      server: MISSING_SERVER,
      tools: ["fetch_page", "list_pages", "export_pdf"],
    },
  ]);
  assert.equal(
    step2Worklist.view.announcement,
    `2 checks remain. Check access to ${UNRELATED_REPO}. Check for local server ${MISSING_SERVER}.`,
  );

  const [loadRest] = submittedChoices(step2Worklist.view);
  const rest = readRecipientChoice(loadRest, step2Worklist.review);
  assert.equal(rest.status, "continue");
  assertExactPartition(belt, freshStep2.availability, rest.items);
});

test("cancellation after partial recovery returns no items and makes no provider calls", () => {
  const calls = { repo: [], server: [] };
  const initialReview = reviewRecipientAvailability(
    belt,
    makeFacts({
      shared: "no-access",
      unrelated: "unknown",
      missingServer: false,
      calls,
    }),
  );
  const initialRecovery = recipientSharedBlockerRecoveryView(initialReview);

  const recoveredFacts = makeFacts({
    shared: "readable",
    unrelated: "unknown",
    missingServer: false,
    calls,
  });
  const recoveredReview = reviewRecipientAvailability(belt, recoveredFacts);
  const recovery = refreshRecipientSharedBlockerRecovery(
    initialRecovery,
    recoveredReview,
  );
  const worklist = refreshRecipientRecheckWorklist(belt, recoveredFacts);

  // Reset call logs before handling the user's cancel submission.
  calls.repo.length = 0;
  calls.server.length = 0;

  const [, worklistCancel] = submittedChoices(worklist.view);
  const worklistCancelled = readRecipientChoice(
    worklistCancel,
    worklist.review,
  );
  assert.equal(worklistCancelled.status, "cancelled");
  assert.deepEqual(worklistCancelled.items, []);
  assert.deepEqual(calls, { repo: [], server: [] });

  const [, recoveryCancel] = submittedChoices(recovery.view);
  const recoveryCancelled = readRecipientChoice(
    recoveryCancel,
    recovery.review,
  );
  assert.equal(recoveryCancelled.status, "cancelled");
  assert.deepEqual(recoveryCancelled.items, []);
  assert.deepEqual(calls, { repo: [], server: [] });

  // When no item is available, only cancel is offered and load-rest is rejected.
  const noAddressedBelt = { ...belt, items: belt.items.slice(0, 4) };
  const noneReview = reviewRecipientAvailability(
    noAddressedBelt,
    makeFacts({
      shared: "no-access",
      unrelated: "unknown",
      missingServer: false,
      calls,
    }),
  );
  const noneWorklist = recipientRecheckWorklistView(noneReview);
  assert.deepEqual(noneWorklist.worklist.choices, ["cancel"]);

  calls.repo.length = 0;
  calls.server.length = 0;

  const [onlyCancel] = submittedChoices(noneWorklist.view);
  const rejectedLoadRest = readRecipientChoice(
    { ...onlyCancel, choice: ["load-rest"] },
    noneWorklist.review,
  );
  assert.equal(rejectedLoadRest.status, "needs-choice");
  assert.equal(rejectedLoadRest.reason, "invalid-choice");
  assert.deepEqual(rejectedLoadRest.items, []);
  assert.deepEqual(calls, { repo: [], server: [] });

  const cancelledNone = readRecipientChoice(onlyCancel, noneWorklist.review);
  assert.equal(cancelledNone.status, "cancelled");
  assert.deepEqual(cancelledNone.items, []);
  assert.deepEqual(calls, { repo: [], server: [] });
});
