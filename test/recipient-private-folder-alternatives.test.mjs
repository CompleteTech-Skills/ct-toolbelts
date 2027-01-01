import test from "node:test";
import assert from "node:assert/strict";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import {
  explainRecipientPrivateFolderAlternatives,
  readRecipientPrivateFolderAlternativeAction,
  recipientPrivateFolderAlternativesView,
} from "../packages/picker/src/recipient-private-folder-alternatives.ts";

const COMMIT_A = "1111111111111111111111111111111111111111";
const COMMIT_B = "2222222222222222222222222222222222222222";
const COMMIT_C = "3333333333333333333333333333333333333333";
const COMMIT_D = "4444444444444444444444444444444444444444";
const COMMIT_E = "5555555555555555555555555555555555555555";
const FP_1 =
  "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const FP_2 =
  "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const FP_3 =
  "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";

const SHARED_REPO = "github.com/example-org/shared-private";
const OTHER_REPO = "github.com/example-org/other-skills";

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  for (const nested of Object.values(value)) {
    deepFreeze(nested);
  }
  return Object.freeze(value);
}

/**
 * Construct a RecipientChoiceReview directly from pre-classified availability
 * results so tests can model per-folder availability within the same exact
 * repository without calling checkAvailability or testing access.
 */
function makeReview(beltName, beltVersion, reviewId, available, unavailable) {
  const choices =
    unavailable.length === 0
      ? ["load-all", "cancel"]
      : available.length > 0
        ? ["load-rest", "cancel"]
        : ["cancel"];
  return deepFreeze({
    beltName,
    beltVersion,
    reviewId,
    availability: {
      available,
      unavailable,
      choices,
    },
  });
}

function unavailableSkill(item, reason = "repo-no-access", message) {
  return {
    item,
    label: item.name,
    tools: [],
    reason,
    message:
      message ??
      (reason === "repo-no-access"
        ? `Repository access is unavailable; the repo may be private, deleted or renamed: ${item.repo}.`
        : `Repository access could not be checked: ${item.repo}.`),
  };
}

function unavailableServer(item, reason = "server-without-address", message) {
  return {
    item,
    label: item.server,
    tools: item.tools.map((tool) => tool.name),
    reason,
    message:
      message ??
      `The local server "${item.server}" is not present and has no package or URL address.`,
  };
}

function formValues(reviewId, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: [choice],
  };
}

function offeredChoices(html) {
  return [...html.matchAll(/name="choice" value="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

function skillItem(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function serverItem(server, tools, extras = {}) {
  return { kind: "tool", server, tools, ...extras };
}

test("partial recovery groups by exact repo, preserves distinct folders and commits, warns siblings are not implied, and keeps missing server visible", () => {
  const alpha = skillItem("alpha", SHARED_REPO, "skills/alpha", COMMIT_A);
  const beta = skillItem("beta", SHARED_REPO, "skills/beta", COMMIT_B);
  const gamma = skillItem("gamma", SHARED_REPO, "skills/gamma", COMMIT_C);
  const alphaV2 = skillItem("alpha", SHARED_REPO, "skills/alpha", COMMIT_D);
  const helper = skillItem("helper", OTHER_REPO, "skills/helper", COMMIT_E);
  const missingServer = serverItem("local-runner", [
    { name: "run_unit", fingerprint: FP_1 },
    { name: "run_lint", fingerprint: FP_2 },
  ]);
  const remoteServer = serverItem(
    "remote-docs",
    [{ name: "fetch_docs", fingerprint: FP_3 }],
    { package: "npm:@example-org/remote-docs@1.0.0" },
  );

  // Initially all 4 shared-repo skills and local-runner are unavailable.
  const initial = makeReview(
    "mixed-partial-belt",
    "1.0.0",
    "review-initial",
    [helper, remoteServer],
    [
      unavailableSkill(alpha),
      unavailableSkill(beta),
      unavailableSkill(gamma),
      unavailableSkill(alphaV2),
      unavailableServer(missingServer),
    ],
  );

  // On recheck, only alpha (COMMIT_A) became available; beta, gamma, alphaV2
  // in the same exact repo stayed unavailable, and local-runner is still missing.
  const latest = makeReview(
    "mixed-partial-belt",
    "1.0.0",
    "review-latest",
    [alpha, helper, remoteServer],
    [
      unavailableSkill(beta),
      unavailableSkill(gamma),
      unavailableSkill(alphaV2),
      unavailableServer(missingServer),
    ],
  );

  const initialSnapshot = JSON.stringify(initial);
  const latestSnapshot = JSON.stringify(latest);

  const explanation = explainRecipientPrivateFolderAlternatives(
    initial,
    latest,
  );

  // Inputs are never mutated.
  assert.equal(JSON.stringify(initial), initialSnapshot);
  assert.equal(JSON.stringify(latest), latestSnapshot);

  assert.equal(explanation.beltName, "mixed-partial-belt");
  assert.equal(explanation.beltVersion, "1.0.0");
  assert.equal(explanation.initialReviewId, "review-initial");
  assert.equal(explanation.latestReviewId, "review-latest");
  assert.equal(explanation.initialRemainderCount, 2);
  assert.equal(explanation.latestRemainderCount, 3);
  assert.equal(explanation.netRemainderChange, 1);
  assert.equal(explanation.exchangedAtConstantCount, false);
  assert.equal(explanation.emptyRemainder, false);
  assert.deepEqual(explanation.latestChoices, ["load-rest", "cancel"]);

  // Returning vs left-out rows.
  assert.equal(explanation.returningRows.length, 1);
  assert.equal(explanation.returningRows[0].kind, "skill");
  assert.equal(explanation.returningRows[0].path, "skills/alpha");
  assert.equal(explanation.returningRows[0].commit, COMMIT_A);
  assert.equal(explanation.leftOutRows.length, 0);

  // Grouped by exact repo, preserving distinct folders AND distinct commits.
  assert.equal(explanation.repositoryGroups.length, 2);
  const sharedGroup = explanation.repositoryGroups.find(
    (g) => g.repo === SHARED_REPO,
  );
  assert.ok(sharedGroup);
  assert.equal(sharedGroup.folders.length, 4);
  assert.equal(sharedGroup.partialRecovery, true);
  assert.equal(sharedGroup.siblingAccessNotImplied, true);
  assert.deepEqual(
    sharedGroup.returning.map((f) => [f.path, f.commit]),
    [["skills/alpha", COMMIT_A]],
  );
  assert.deepEqual(
    sharedGroup.remainedUnavailable.map((f) => [f.path, f.commit]),
    [
      ["skills/beta", COMMIT_B],
      ["skills/gamma", COMMIT_C],
      ["skills/alpha", COMMIT_D],
    ],
  );
  assert.match(sharedGroup.note, /does not imply access to sibling/i);

  const otherGroup = explanation.repositoryGroups.find(
    (g) => g.repo === OTHER_REPO,
  );
  assert.ok(otherGroup);
  assert.equal(otherGroup.partialRecovery, false);
  assert.equal(otherGroup.siblingAccessNotImplied, false);

  // Unrelated missing server remains visible and separate from repos.
  assert.equal(explanation.missingServers.length, 1);
  assert.equal(explanation.missingServers[0].server, "local-runner");
  assert.deepEqual(
    explanation.missingServers[0].tools.map((t) => t.name),
    ["run_unit", "run_lint"],
  );
  assert.equal(
    explanation.missingServers[0].transition,
    "remained-unavailable",
  );
  assert.equal(
    explanation.missingServers[0].latestReason,
    "server-without-address",
  );

  // Rendered view shows returning row, distinct commits, sibling warning,
  // missing server, and only latest offered choices.
  const view = recipientPrivateFolderAlternativesView(initial, latest);
  const html = renderPage(view);
  const update = renderUpdate(view);

  assert.equal(update.title, "Check item availability");
  assert.ok(html.includes(SHARED_REPO));
  assert.ok(html.includes("skills/alpha"));
  assert.ok(html.includes("skills/beta"));
  assert.ok(html.includes("skills/gamma"));
  assert.ok(html.includes(COMMIT_A));
  assert.ok(html.includes(COMMIT_B));
  assert.ok(html.includes(COMMIT_C));
  assert.ok(html.includes(COMMIT_D));
  assert.match(html, /does not imply access to sibling/i);
  assert.ok(html.includes("local-runner"));
  assert.ok(html.includes("run_unit"));
  assert.ok(html.includes("run_lint"));
  assert.ok(html.includes("Unrelated missing servers"));
  assert.deepEqual(offeredChoices(html), ["load-rest", "cancel"]);
  assert.ok(html.includes('value="review-latest"'));
  assert.ok(!html.includes('value="review-initial"'));
});

test("exchanged availability at a constant count states returning and left-out rows explicitly", () => {
  const folderOne = skillItem("one", SHARED_REPO, "skills/one", COMMIT_A);
  const folderTwo = skillItem("two", SHARED_REPO, "skills/two", COMMIT_B);
  const missingServer = serverItem("local-runner", [
    { name: "run_unit", fingerprint: FP_1 },
  ]);

  const initial = makeReview(
    "exchange-belt",
    "1.0.0",
    "review-1",
    [folderOne],
    [unavailableSkill(folderTwo), unavailableServer(missingServer)],
  );

  // Constant remainder count (1 -> 1), but folderOne is left out and folderTwo returns.
  const latest = makeReview(
    "exchange-belt",
    "1.0.0",
    "review-2",
    [folderTwo],
    [unavailableSkill(folderOne), unavailableServer(missingServer)],
  );

  const explanation = explainRecipientPrivateFolderAlternatives(
    initial,
    latest,
  );

  assert.equal(explanation.initialRemainderCount, 1);
  assert.equal(explanation.latestRemainderCount, 1);
  assert.equal(explanation.netRemainderChange, 0);
  assert.equal(explanation.exchangedAtConstantCount, true);
  assert.equal(explanation.emptyRemainder, false);
  assert.deepEqual(
    explanation.returningRows.map((row) => [row.path, row.commit]),
    [["skills/two", COMMIT_B]],
  );
  assert.deepEqual(
    explanation.leftOutRows.map((row) => [row.path, row.commit]),
    [["skills/one", COMMIT_A]],
  );
  assert.equal(explanation.missingServers.length, 1);
  assert.equal(explanation.missingServers[0].server, "local-runner");

  const sharedGroup = explanation.repositoryGroups[0];
  assert.equal(sharedGroup.repo, SHARED_REPO);
  assert.equal(sharedGroup.siblingAccessNotImplied, true);
  assert.equal(sharedGroup.partialRecovery, true);

  const html = renderPage(
    recipientPrivateFolderAlternativesView(initial, latest),
  );
  assert.match(html, /constant remainder count/i);
  assert.ok(html.includes("Previously omitted rows that would now return"));
  assert.ok(html.includes("Previously available rows that would be left out"));
  assert.ok(html.includes("skills/two"));
  assert.ok(html.includes("skills/one"));
  assert.ok(html.includes("local-runner"));
  assert.deepEqual(offeredChoices(html), ["load-rest", "cancel"]);

  // Submitting stale review-1 choice is refused with no items.
  const stale = readRecipientPrivateFolderAlternativeAction(
    formValues("review-1", "load-rest"),
    initial,
    latest,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);

  // Explicit continue on latest review-2 returns only the latest remainder.
  const continued = readRecipientPrivateFolderAlternativeAction(
    formValues("review-2", "load-rest"),
    initial,
    latest,
  );
  assert.equal(continued.status, "continue");
  assert.equal(continued.choice, "load-rest");
  assert.equal(continued.reviewId, "review-2");
  assert.deepEqual(continued.items, [folderTwo]);
});

test("empty remainder leaves only cancel offered and refuses load-rest or load-all", () => {
  const folderOne = skillItem("one", SHARED_REPO, "skills/one", COMMIT_A);
  const folderTwo = skillItem("two", SHARED_REPO, "skills/two", COMMIT_B);
  const missingServer = serverItem("local-runner", [
    { name: "run_unit", fingerprint: FP_1 },
  ]);

  const initial = makeReview(
    "emptying-belt",
    "1.0.0",
    "review-before",
    [folderOne],
    [unavailableSkill(folderTwo), unavailableServer(missingServer)],
  );

  const latest = makeReview(
    "emptying-belt",
    "1.0.0",
    "review-empty",
    [],
    [
      unavailableSkill(folderOne),
      unavailableSkill(folderTwo),
      unavailableServer(missingServer),
    ],
  );

  const explanation = explainRecipientPrivateFolderAlternatives(
    initial,
    latest,
  );
  assert.equal(explanation.emptyRemainder, true);
  assert.equal(explanation.initialRemainderCount, 1);
  assert.equal(explanation.latestRemainderCount, 0);
  assert.equal(explanation.netRemainderChange, -1);
  assert.deepEqual(explanation.returningRows, []);
  assert.deepEqual(
    explanation.leftOutRows.map((r) => r.path),
    ["skills/one"],
  );
  assert.deepEqual(explanation.latestChoices, ["cancel"]);
  assert.equal(explanation.missingServers.length, 1);
  assert.equal(explanation.missingServers[0].server, "local-runner");

  const view = recipientPrivateFolderAlternativesView(initial, latest);
  const html = renderPage(view);
  assert.deepEqual(offeredChoices(html), ["cancel"]);
  assert.match(html, /empty/i);

  const refusedLoadRest = readRecipientPrivateFolderAlternativeAction(
    formValues("review-empty", "load-rest"),
    initial,
    latest,
  );
  assert.equal(refusedLoadRest.status, "needs-choice");
  assert.equal(refusedLoadRest.reason, "invalid-choice");
  assert.deepEqual(refusedLoadRest.items, []);

  const refusedLoadAll = readRecipientPrivateFolderAlternativeAction(
    formValues("review-empty", "load-all"),
    initial,
    latest,
  );
  assert.equal(refusedLoadAll.status, "needs-choice");
  assert.equal(refusedLoadAll.reason, "invalid-choice");
  assert.deepEqual(refusedLoadAll.items, []);
});

test("explicit cancellation returns no items and keeps the alternatives explanation visible", () => {
  const folderOne = skillItem("one", SHARED_REPO, "skills/one", COMMIT_A);
  const folderTwo = skillItem("two", SHARED_REPO, "skills/two", COMMIT_B);

  const initial = makeReview(
    "cancel-belt",
    "1.0.0",
    "review-a",
    [],
    [unavailableSkill(folderOne), unavailableSkill(folderTwo)],
  );
  const latest = makeReview(
    "cancel-belt",
    "1.0.0",
    "review-b",
    [folderOne],
    [unavailableSkill(folderTwo)],
  );

  const cancelled = readRecipientPrivateFolderAlternativeAction(
    formValues("review-b", "cancel"),
    initial,
    latest,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);

  const html = renderPage(cancelled.view);
  assert.ok(html.includes("Import cancelled. No items were loaded."));
  assert.ok(html.includes(SHARED_REPO));
  assert.ok(html.includes("skills/one"));
  assert.ok(html.includes("skills/two"));
  assert.match(html, /does not imply access to sibling/i);
  assert.deepEqual(offeredChoices(html), ["load-rest", "cancel"]);
});

test("groups by exact repo string without normalizing case and rejects mismatched belts or duplicate rows", () => {
  const lower = skillItem(
    "lower",
    "github.com/example-org/private",
    "skills/a",
    COMMIT_A,
  );
  const upper = skillItem(
    "upper",
    "github.com/Example-Org/Private",
    "skills/a",
    COMMIT_A,
  );

  const initial = makeReview(
    "case-belt",
    "1.0.0",
    "r1",
    [],
    [unavailableSkill(lower), unavailableSkill(upper)],
  );
  const latest = makeReview(
    "case-belt",
    "1.0.0",
    "r2",
    [lower],
    [unavailableSkill(upper)],
  );

  const explanation = explainRecipientPrivateFolderAlternatives(
    initial,
    latest,
  );
  assert.equal(explanation.repositoryGroups.length, 2);
  assert.equal(
    explanation.repositoryGroups[0].repo,
    "github.com/example-org/private",
  );
  assert.equal(
    explanation.repositoryGroups[1].repo,
    "github.com/Example-Org/Private",
  );
  assert.equal(explanation.repositoryGroups[0].siblingAccessNotImplied, false);

  const otherBelt = makeReview("other-belt", "1.0.0", "r3", [], []);
  assert.throws(
    () => explainRecipientPrivateFolderAlternatives(initial, otherBelt),
    RangeError,
  );

  const dup = makeReview(
    "case-belt",
    "1.0.0",
    "r4",
    [],
    [unavailableSkill(lower), unavailableSkill(lower)],
  );
  assert.throws(
    () => explainRecipientPrivateFolderAlternatives(initial, dup),
    RangeError,
  );
});

test("works directly with reviews produced by reviewRecipientAvailability without testing access again", () => {
  const belt = {
    name: "existing-review-belt",
    version: "1.0.0",
    items: [
      skillItem("s1", SHARED_REPO, "skills/s1", COMMIT_A),
      skillItem("s2", OTHER_REPO, "skills/s2", COMMIT_B),
      serverItem("local-tool", [{ name: "do_thing", fingerprint: FP_1 }]),
    ],
  };

  let calls = 0;
  const initial = reviewRecipientAvailability(belt, {
    repoAccess: (repo) => {
      calls += 1;
      return repo === SHARED_REPO ? "no-access" : "readable";
    },
    serverPresent: () => {
      calls += 1;
      return false;
    },
  });
  const latest = reviewRecipientAvailability(belt, {
    repoAccess: (repo) => {
      calls += 1;
      return repo === SHARED_REPO ? "readable" : "no-access";
    },
    serverPresent: () => {
      calls += 1;
      return false;
    },
  });
  const callsAfterSetup = calls;

  const explanation = explainRecipientPrivateFolderAlternatives(
    initial,
    latest,
  );
  const view = recipientPrivateFolderAlternativesView(initial, latest);
  const html = renderPage(view);

  assert.equal(calls, callsAfterSetup);
  assert.equal(explanation.exchangedAtConstantCount, true);
  assert.equal(explanation.returningRows.length, 1);
  assert.equal(explanation.leftOutRows.length, 1);
  assert.equal(explanation.missingServers.length, 1);
  assert.ok(html.includes("local-tool"));
});

test("escapes and strips unsafe text in rendered repo, path, commit, and server fields", () => {
  const unsafeSkill = skillItem(
    "bad\u202e<script>alert(1)</script>",
    "github.com/org/repo\u200e<b>x</b>",
    "skills/a&b/<folder>",
    `${COMMIT_A}\u202e<img src=x>`,
  );
  const initial = makeReview(
    "unsafe-belt",
    "1.0.0",
    "u1",
    [],
    [unavailableSkill(unsafeSkill)],
  );
  const latest = makeReview("unsafe-belt", "1.0.0", "u2", [unsafeSkill], []);

  const html = renderPage(
    recipientPrivateFolderAlternativesView(initial, latest),
  );
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<b>x</b>"));
  assert.ok(!html.includes("<img src=x>"));
  assert.ok(!html.includes("\u202e"));
  assert.ok(!html.includes("\u200e"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
});
