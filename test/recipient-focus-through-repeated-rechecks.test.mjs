import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import {
  createRecipientRecheckHistory,
  recipientRecheckHistoryView,
  recordRecipientRecheck,
  submitRecipientRecheckHistoryChoice,
} from "../packages/picker/src/recipient-recheck-history.ts";
import { recipientRecheckProblemFocus } from "../packages/picker/src/recipient-recheck-problem-focus.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_C = "1111111111111111111111111111111111111111";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";

const alphaSkill = Object.freeze({
  kind: "skill",
  name: "audit",
  repo: "github.com/example-org/alpha-skills",
  path: "skills/alpha",
  commit: COMMIT_A,
});

const betaSkill = Object.freeze({
  kind: "skill",
  name: "audit",
  repo: "github.com/example-org/beta-skills",
  path: "skills/beta",
  commit: COMMIT_B,
});

const steadySkill = Object.freeze({
  kind: "skill",
  name: "steady",
  repo: "github.com/example-org/steady-skills",
  path: "skills/steady",
  commit: COMMIT_C,
});

const localServer = Object.freeze({
  kind: "tool",
  server: "local-index",
  tools: Object.freeze([
    Object.freeze({ name: "search_docs", fingerprint: FP_1 }),
    Object.freeze({ name: "list_entries", fingerprint: FP_2 }),
  ]),
});

function createBelt() {
  return Object.freeze({
    name: "focus-history-belt",
    version: "1.0.0",
    items: Object.freeze([alphaSkill, betaSkill, steadySkill, localServer]),
  });
}

function reviewWithFacts(belt, access = {}, serverState = false) {
  return reviewRecipientAvailability(belt, {
    repoAccess: (repo) => access[repo] ?? "no-access",
    serverPresent: () => {
      if (serverState === "unknown") {
        throw new Error("Local server presence check unavailable");
      }
      return serverState;
    },
  });
}

function forms(view) {
  return view.body
    .filter((node) => node.tag === "form")
    .map((form) =>
      Object.fromEntries(
        form.children
          .filter((node) => node.tag === "input")
          .map(({ attrs }) => [attrs.name, [attrs.value]]),
      ),
    );
}

function offeredChoices(view) {
  return forms(view).map((form) => form.choice[0]);
}

function formValues(reviewId, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: [choice],
  };
}

function itemKey(item) {
  return item.kind === "skill" ? `${item.repo}/${item.path}` : item.server;
}

function checkFocus(previous, current, selection) {
  const snapshot = structuredClone([previous, current, selection]);
  const result = recipientRecheckProblemFocus(previous, current, selection);
  assert.deepEqual([previous, current, selection], snapshot);

  const latestChoice = recipientChoiceView(current);
  assert.equal(result.view.title, latestChoice.title);
  assert.deepEqual(result.view.body.slice(1), latestChoice.body);
  assert.ok(result.view.announcement.endsWith(latestChoice.announcement));

  const detail = renderNodes([result.view.body[0]]);
  assert.doesNotMatch(detail, /<(form|button|input)\b/);
  return { ...result, detail };
}

test("focus tracks the immediate previous review while history tracks the initial review through recovery", () => {
  const belt = createBelt();
  const beltSnapshot = JSON.stringify(belt);

  // Check 1 (initial): two same-name skills in different folders and an
  // addressless server are unavailable; steadySkill is available.
  const r1 = reviewWithFacts(belt, { [steadySkill.repo]: "readable" }, false);
  const history1 = createRecipientRecheckHistory(r1);
  assert.deepEqual(offeredChoices(recipientRecheckHistoryView(history1)), [
    "load-rest",
    "cancel",
  ]);
  assert.deepEqual(
    r1.availability.unavailable.map((entry) => entry.item).map(itemKey),
    [itemKey(alphaSkill), itemKey(betaSkill), itemKey(localServer)],
  );
  assert.deepEqual(r1.availability.available.map(itemKey), [
    itemKey(steadySkill),
  ]);

  // Check 2: clear alphaSkill while steadySkill becomes unavailable.
  const r2 = reviewWithFacts(
    belt,
    {
      [alphaSkill.repo]: "readable",
      [betaSkill.repo]: "no-access",
      [steadySkill.repo]: "unknown",
    },
    false,
  );
  const step2 = recordRecipientRecheck(history1, r2);
  assert.equal(step2.reset, false);
  assert.equal(step2.summary.reviewCount, 2);

  const focus2Alpha = checkFocus(r1, r2, alphaSkill);
  assert.equal(focus2Alpha.status, "cleared");
  assert.equal(focus2Alpha.position, null);
  assert.equal(focus2Alpha.previousReason, "repo-no-access");
  assert.equal(focus2Alpha.currentReason, null);
  assert.ok(focus2Alpha.detail.includes(alphaSkill.repo));
  assert.ok(focus2Alpha.detail.includes(alphaSkill.path));
  assert.match(focus2Alpha.detail, /available again/i);
  assert.doesNotMatch(focus2Alpha.detail, /beta-skills|local-index/);
  assert.deepEqual(offeredChoices(focus2Alpha.view), ["load-rest", "cancel"]);

  const focus2Beta = checkFocus(r1, r2, betaSkill);
  assert.equal(focus2Beta.status, "still-unavailable");
  assert.equal(focus2Beta.position, 1);
  assert.equal(focus2Beta.currentReason, "repo-no-access");
  assert.match(focus2Beta.detail, /Problem 1 of 3/);

  const focus2Server = checkFocus(r1, r2, localServer);
  assert.equal(focus2Server.status, "still-unavailable");
  assert.equal(focus2Server.position, 3);
  assert.equal(focus2Server.currentReason, "server-without-address");
  assert.match(focus2Server.detail, /local-index.*search_docs.*list_entries/s);

  assert.deepEqual(
    step2.summary.recovered.map((entry) => entry.item).map(itemKey),
    [itemKey(alphaSkill)],
  );
  assert.deepEqual(
    step2.summary.newlyUnavailable.map((entry) => entry.item).map(itemKey),
    [itemKey(steadySkill)],
  );
  assert.equal(
    step2.summary.newlyUnavailable[0].currentReason,
    "repo-not-checked",
  );
  assert.deepEqual(
    step2.summary.stayedUnavailable.map((entry) => entry.item).map(itemKey),
    [itemKey(betaSkill), itemKey(localServer)],
  );
  assert.deepEqual(step2.summary.recoveredAndFailedAgain, []);

  // Verify the remaining item offered for continuation at check 2 is only alphaSkill.
  const [rest2] = forms(focus2Alpha.view);
  assert.deepEqual(rest2.choice, ["load-rest"]);
  assert.deepEqual(readRecipientChoice(rest2, r2).items.map(itemKey), [
    itemKey(alphaSkill),
  ]);
  const staleAtR2 = submitRecipientRecheckHistoryChoice(
    formValues(r1.reviewId, "load-rest"),
    step2.history,
  );
  assert.equal(staleAtR2.status, "refreshed");
  assert.equal(staleAtR2.reason, "stale-review");
  assert.deepEqual(staleAtR2.items, []);

  // Check 3: bring alphaSkill back with a different reason (repo-not-checked).
  const r3 = reviewWithFacts(
    belt,
    {
      [alphaSkill.repo]: "unknown",
      [betaSkill.repo]: "no-access",
      [steadySkill.repo]: "unknown",
    },
    false,
  );
  const step3 = recordRecipientRecheck(step2.history, r3);
  assert.equal(step3.reset, false);
  assert.equal(step3.summary.reviewCount, 3);
  assert.equal(step3.summary.initialReviewId, r1.reviewId);
  assert.equal(step3.summary.latestReviewId, r3.reviewId);
  assert.equal(step3.summary.allUnavailable, true);

  // Focus is tracked against the immediate previous review (r2), where
  // alphaSkill was available, so it cannot be focused as a prior problem.
  assert.throws(
    () => recipientRecheckProblemFocus(r2, r3, alphaSkill),
    RangeError,
  );

  // By contrast, comparing r1 directly to r3 reports alphaSkill as reason-changed.
  const directAlpha = checkFocus(r1, r3, alphaSkill);
  assert.equal(directAlpha.status, "reason-changed");
  assert.equal(directAlpha.previousReason, "repo-no-access");
  assert.equal(directAlpha.currentReason, "repo-not-checked");
  assert.equal(directAlpha.position, 1);
  assert.match(directAlpha.detail, /not accessible.*could not be checked/is);

  // Unresolved items from r2 shift position when alphaSkill returns ahead of them.
  const focus3Beta = checkFocus(r2, r3, betaSkill);
  assert.equal(focus3Beta.status, "still-unavailable");
  assert.equal(focus3Beta.position, 2);
  assert.match(focus3Beta.detail, /Problem 2 of 4/);

  const focus3Steady = checkFocus(r2, r3, steadySkill);
  assert.equal(focus3Steady.status, "still-unavailable");
  assert.equal(focus3Steady.position, 3);
  assert.equal(focus3Steady.currentReason, "repo-not-checked");

  const focus3Server = checkFocus(r2, r3, localServer);
  assert.equal(focus3Server.status, "still-unavailable");
  assert.equal(focus3Server.position, 4);
  assert.equal(focus3Server.currentReason, "server-without-address");
  assert.match(focus3Server.detail, /local-index.*search_docs.*list_entries/s);

  // History is anchored at the initial review (r1).
  assert.equal(step3.summary.recoveredAndFailedAgain.length, 1);
  const flapped = step3.summary.recoveredAndFailedAgain[0];
  assert.equal(itemKey(flapped.item), itemKey(alphaSkill));
  assert.equal(flapped.initialReason, "repo-no-access");
  assert.equal(flapped.currentReason, "repo-not-checked");
  assert.equal(flapped.reasonChanged, true);
  assert.deepEqual(flapped.returnedAtReviews, [2]);
  assert.deepEqual(flapped.failedAtReviews, [3]);

  assert.deepEqual(
    step3.summary.stayedUnavailable.map((entry) => entry.item).map(itemKey),
    [itemKey(betaSkill), itemKey(localServer)],
  );
  assert.deepEqual(step3.summary.stayedUnavailable[1].tools, [
    "search_docs",
    "list_entries",
  ]);
  assert.deepEqual(
    step3.summary.newlyUnavailable.map((entry) => entry.item).map(itemKey),
    [itemKey(steadySkill)],
  );
  assert.deepEqual(step3.summary.recovered, []);

  const view3 = recipientRecheckHistoryView(step3.history);
  const html3 = renderPage(view3);
  assert.ok(html3.includes("Came back and failed again (1)"));
  assert.ok(html3.includes("Stayed unavailable throughout (2)"));
  assert.ok(html3.includes("Newly unavailable since initial review (1)"));
  assert.ok(html3.includes("returned at check 2; failed again at check 3"));
  assert.ok(html3.includes("Repository access could not be checked"));
  assert.ok(html3.includes("Repository not accessible"));
  assert.ok(html3.includes("Local server not present and has no address"));
  assert.ok(html3.includes(alphaSkill.repo));
  assert.ok(html3.includes(alphaSkill.path));
  assert.ok(html3.includes(betaSkill.repo));
  assert.ok(html3.includes(betaSkill.path));
  assert.ok(html3.includes("local-index"));
  assert.ok(html3.includes("search_docs"));
  assert.ok(html3.includes("list_entries"));
  assert.deepEqual(offeredChoices(view3), ["cancel"]);

  // Old load-rest from r2 and fresh load-rest on r3 are both refused.
  const staleAtR3 = submitRecipientRecheckHistoryChoice(
    formValues(r2.reviewId, "load-rest"),
    step3.history,
  );
  assert.equal(staleAtR3.status, "refreshed");
  assert.equal(staleAtR3.reason, "stale-review");
  assert.deepEqual(staleAtR3.items, []);

  const refusedLoadRest = submitRecipientRecheckHistoryChoice(
    formValues(r3.reviewId, "load-rest"),
    step3.history,
  );
  assert.equal(refusedLoadRest.status, "needs-choice");
  assert.equal(refusedLoadRest.reason, "invalid-choice");
  assert.deepEqual(refusedLoadRest.items, []);

  // Check 4: every item becomes available.
  const r4 = reviewWithFacts(
    belt,
    {
      [alphaSkill.repo]: "readable",
      [betaSkill.repo]: "readable",
      [steadySkill.repo]: "readable",
    },
    true,
  );
  const step4 = recordRecipientRecheck(step3.history, r4);
  assert.equal(step4.reset, false);
  assert.equal(step4.summary.reviewCount, 4);
  assert.equal(step4.summary.allUnavailable, false);

  const focus4Alpha = checkFocus(r3, r4, alphaSkill);
  assert.equal(focus4Alpha.status, "cleared");
  assert.equal(focus4Alpha.previousReason, "repo-not-checked");
  assert.equal(focus4Alpha.currentReason, null);
  assert.equal(focus4Alpha.position, null);

  const focus4Beta = checkFocus(r3, r4, betaSkill);
  assert.equal(focus4Beta.status, "cleared");
  assert.equal(focus4Beta.previousReason, "repo-no-access");

  const focus4Steady = checkFocus(r3, r4, steadySkill);
  assert.equal(focus4Steady.status, "cleared");
  assert.equal(focus4Steady.previousReason, "repo-not-checked");

  const focus4Server = checkFocus(r3, r4, localServer);
  assert.equal(focus4Server.status, "cleared");
  assert.equal(focus4Server.previousReason, "server-without-address");
  assert.match(focus4Server.detail, /local-index.*search_docs.*list_entries/s);

  // History compares r1 to r4: only items originally unavailable appear in recovered.
  assert.deepEqual(
    step4.summary.recovered.map((entry) => entry.item).map(itemKey),
    [itemKey(alphaSkill), itemKey(betaSkill), itemKey(localServer)],
  );
  assert.deepEqual(step4.summary.recovered[2].tools, [
    "search_docs",
    "list_entries",
  ]);
  assert.deepEqual(step4.summary.recoveredAndFailedAgain, []);
  assert.deepEqual(step4.summary.stayedUnavailable, []);
  assert.deepEqual(step4.summary.newlyUnavailable, []);

  const view4 = recipientRecheckHistoryView(step4.history);
  assert.deepEqual(offeredChoices(view4), ["load-all", "cancel"]);
  assert.deepEqual(offeredChoices(focus4Alpha.view), ["load-all", "cancel"]);

  const staleAtR4 = submitRecipientRecheckHistoryChoice(
    formValues(r2.reviewId, "load-rest"),
    step4.history,
  );
  assert.equal(staleAtR4.status, "refreshed");
  assert.equal(staleAtR4.reason, "stale-review");
  assert.deepEqual(staleAtR4.items, []);

  const invalidLoadRestAtR4 = submitRecipientRecheckHistoryChoice(
    formValues(r4.reviewId, "load-rest"),
    step4.history,
  );
  assert.equal(invalidLoadRestAtR4.status, "needs-choice");
  assert.equal(invalidLoadRestAtR4.reason, "invalid-choice");
  assert.deepEqual(invalidLoadRestAtR4.items, []);

  const accepted = submitRecipientRecheckHistoryChoice(
    formValues(r4.reviewId, "load-all"),
    step4.history,
  );
  assert.equal(accepted.status, "continue");
  assert.equal(accepted.choice, "load-all");
  assert.equal(accepted.reviewId, r4.reviewId);
  assert.deepEqual(accepted.items.map(itemKey), [
    itemKey(alphaSkill),
    itemKey(betaSkill),
    itemKey(steadySkill),
    itemKey(localServer),
  ]);

  // Supplied belt was never mutated.
  assert.equal(JSON.stringify(belt), beltSnapshot);
});

test("selecting the addressless server across clear and return keeps tools and labels consistent", () => {
  const belt = createBelt();

  const r1 = reviewWithFacts(belt, { [steadySkill.repo]: "readable" }, false);
  const r2 = reviewWithFacts(belt, { [alphaSkill.repo]: "readable" }, true);
  const r3 = reviewWithFacts(
    belt,
    { [alphaSkill.repo]: "readable" },
    "unknown",
  );
  const r4 = reviewWithFacts(
    belt,
    {
      [alphaSkill.repo]: "readable",
      [betaSkill.repo]: "readable",
      [steadySkill.repo]: "readable",
    },
    true,
  );

  const history1 = createRecipientRecheckHistory(r1);
  const step2 = recordRecipientRecheck(history1, r2);
  const step3 = recordRecipientRecheck(step2.history, r3);
  const step4 = recordRecipientRecheck(step3.history, r4);

  const clearedServer = checkFocus(r1, r2, localServer);
  assert.equal(clearedServer.status, "cleared");
  assert.equal(clearedServer.previousReason, "server-without-address");
  assert.match(clearedServer.detail, /local-index.*search_docs.*list_entries/s);

  // At r3 the server was available in r2, so focus rejects r2 -> r3 selection.
  assert.throws(
    () => recipientRecheckProblemFocus(r2, r3, localServer),
    RangeError,
  );

  // Direct r1 -> r3 focus shows the reason changed from addressless to unchecked.
  const directServer = checkFocus(r1, r3, localServer);
  assert.equal(directServer.status, "reason-changed");
  assert.equal(directServer.previousReason, "server-without-address");
  assert.equal(directServer.currentReason, "server-presence-not-checked");
  assert.match(
    directServer.detail,
    /not present and has no address.*presence could not be checked/is,
  );

  assert.equal(step3.summary.recoveredAndFailedAgain.length, 1);
  assert.equal(
    step3.summary.recoveredAndFailedAgain[0].label,
    localServer.server,
  );
  assert.deepEqual(step3.summary.recoveredAndFailedAgain[0].tools, [
    "search_docs",
    "list_entries",
  ]);
  assert.equal(
    step3.summary.recoveredAndFailedAgain[0].initialReason,
    "server-without-address",
  );
  assert.equal(
    step3.summary.recoveredAndFailedAgain[0].currentReason,
    "server-presence-not-checked",
  );

  const finalServerFocus = checkFocus(r3, r4, localServer);
  assert.equal(finalServerFocus.status, "cleared");
  assert.equal(finalServerFocus.previousReason, "server-presence-not-checked");
  assert.deepEqual(offeredChoices(finalServerFocus.view), [
    "load-all",
    "cancel",
  ]);
  assert.deepEqual(
    step4.summary.recovered.map((entry) => entry.item).map(itemKey),
    [itemKey(alphaSkill), itemKey(betaSkill), itemKey(localServer)],
  );
});

test("cancellation refuses stale review IDs and succeeds with the latest review without loading items", () => {
  const belt = createBelt();

  const r1 = reviewWithFacts(belt, { [steadySkill.repo]: "readable" }, false);
  const r2 = reviewWithFacts(
    belt,
    {
      [alphaSkill.repo]: "readable",
      [betaSkill.repo]: "no-access",
      [steadySkill.repo]: "unknown",
    },
    false,
  );
  const r3 = reviewWithFacts(
    belt,
    {
      [alphaSkill.repo]: "unknown",
      [betaSkill.repo]: "no-access",
      [steadySkill.repo]: "unknown",
    },
    false,
  );

  const step2 = recordRecipientRecheck(createRecipientRecheckHistory(r1), r2);
  const step3 = recordRecipientRecheck(step2.history, r3);

  // Stale cancel using r1 or r2 reviewId is refused.
  for (const staleId of [r1.reviewId, r2.reviewId]) {
    const staleCancel = submitRecipientRecheckHistoryChoice(
      formValues(staleId, "cancel"),
      step3.history,
    );
    assert.equal(staleCancel.status, "refreshed");
    assert.equal(staleCancel.reason, "stale-review");
    assert.deepEqual(staleCancel.items, []);
  }

  // Latest cancel succeeds and keeps the cumulative history visible.
  const cancelled = submitRecipientRecheckHistoryChoice(
    formValues(r3.reviewId, "cancel"),
    step3.history,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  const html = renderPage(cancelled.view);
  assert.ok(html.includes("Import cancelled. No items were loaded."));
  assert.ok(html.includes("Availability history (initial to latest)"));
  assert.ok(html.includes("Came back and failed again (1)"));

  // Cancelling from the focus view also checks reviewId freshness.
  const focus = checkFocus(r2, r3, betaSkill);
  const [cancelForm] = forms(focus.view);
  assert.deepEqual(cancelForm.choice, ["cancel"]);
  assert.equal(readRecipientChoice(cancelForm, r3).status, "cancelled");
  assert.deepEqual(readRecipientChoice(cancelForm, r3).items, []);

  const staleFocusCancel = readRecipientChoice(
    formValues(r2.reviewId, "cancel"),
    r3,
  );
  assert.equal(staleFocusCancel.status, "refreshed");
  assert.equal(staleFocusCancel.reason, "stale-review");
  assert.deepEqual(staleFocusCancel.items, []);
});
