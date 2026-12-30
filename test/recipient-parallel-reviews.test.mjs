import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recheckRecipientChoice } from "../packages/picker/src/recipient-recheck.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const FP_4 = `sha256:${"4".repeat(64)}`;

function formValues(review, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [review.reviewId],
    choice: [choice],
  };
}

function recipientFacts(readableRepo, presentServers) {
  return {
    repoAccess: (repo) => (repo === readableRepo ? "readable" : "no-access"),
    serverPresent: (server) => presentServers.has(server),
  };
}

function itemNames(items) {
  return items.map((item) => (item.kind === "skill" ? item.name : item.server));
}

test("parallel recipient reviews keep availability, reasons, and choices isolated", () => {
  const belt = Object.freeze({
    name: "parallel-recipient-belt",
    version: "1.0.0",
    items: Object.freeze([
      Object.freeze({
        kind: "skill",
        name: "alpha-skill",
        repo: "github.com/example-org/alpha-skills",
        path: "skills/alpha",
        commit: COMMIT_A,
      }),
      Object.freeze({
        kind: "skill",
        name: "beta-skill",
        repo: "github.com/example-org/beta-skills",
        path: "skills/beta",
        commit: COMMIT_B,
      }),
      Object.freeze({
        kind: "tool",
        server: "red-local",
        tools: Object.freeze([
          Object.freeze({ name: "red_read", fingerprint: FP_1 }),
          Object.freeze({ name: "red_write", fingerprint: FP_2 }),
        ]),
      }),
      Object.freeze({
        kind: "tool",
        server: "blue-local",
        tools: Object.freeze([
          Object.freeze({ name: "blue_search", fingerprint: FP_3 }),
          Object.freeze({ name: "blue_update", fingerprint: FP_4 }),
        ]),
      }),
    ]),
  });
  const commonInputBefore = JSON.stringify(belt);

  const alphaRecipientFacts = recipientFacts(
    "github.com/example-org/alpha-skills",
    new Set(["red-local"]),
  );
  const betaRecipientFacts = recipientFacts(
    "github.com/example-org/beta-skills",
    new Set(["blue-local"]),
  );

  const alphaReview = reviewRecipientAvailability(belt, alphaRecipientFacts);
  const betaReview = reviewRecipientAvailability(belt, betaRecipientFacts);
  assert.notEqual(alphaReview.reviewId, betaReview.reviewId);

  const alphaHtml = renderPage(recipientChoiceView(alphaReview));
  const betaHtml = renderPage(recipientChoiceView(betaReview));

  assert.match(alphaHtml, /beta-skill/);
  assert.match(alphaHtml, /Repository not accessible/);
  assert.match(alphaHtml, /blue-local/);
  assert.match(alphaHtml, /Local server not present and has no address/);
  assert.deepEqual(alphaReview.availability.unavailable[1].tools, [
    "blue_search",
    "blue_update",
  ]);
  assert.match(alphaHtml, /blue_search/);
  assert.match(alphaHtml, /blue_update/);
  assert.deepEqual(itemNames(alphaReview.availability.available), [
    "alpha-skill",
    "red-local",
  ]);
  assert.deepEqual(
    itemNames(alphaReview.availability.unavailable.map((e) => e.item)),
    ["beta-skill", "blue-local"],
  );

  assert.match(betaHtml, /alpha-skill/);
  assert.match(betaHtml, /Repository not accessible/);
  assert.match(betaHtml, /red-local/);
  assert.match(betaHtml, /Local server not present and has no address/);
  assert.deepEqual(betaReview.availability.unavailable[1].tools, [
    "red_read",
    "red_write",
  ]);
  assert.match(betaHtml, /red_read/);
  assert.match(betaHtml, /red_write/);
  assert.deepEqual(itemNames(betaReview.availability.available), [
    "beta-skill",
    "blue-local",
  ]);
  assert.deepEqual(
    itemNames(betaReview.availability.unavailable.map((e) => e.item)),
    ["alpha-skill", "red-local"],
  );

  // Alpha's facts change while Beta's original review remains independently usable.
  const changedAlphaFacts = recipientFacts(
    "github.com/example-org/beta-skills",
    new Set(["blue-local"]),
  );
  const alphaRefresh = recheckRecipientChoice(
    formValues(alphaReview, "load-rest"),
    alphaReview,
    belt,
    changedAlphaFacts,
  );
  assert.equal(alphaRefresh.status, "refreshed");
  assert.equal(alphaRefresh.reason, "availability-changed");
  assert.deepEqual(itemNames(alphaRefresh.review.availability.available), [
    "beta-skill",
    "blue-local",
  ]);
  const refreshedAlphaHtml = renderPage(alphaRefresh.view);
  assert.match(refreshedAlphaHtml, /alpha-skill/);
  assert.match(refreshedAlphaHtml, /red-local/);
  assert.match(refreshedAlphaHtml, /red_read/);
  assert.match(refreshedAlphaHtml, /red_write/);
  assert.deepEqual(alphaRefresh.review.availability.unavailable[1].tools, [
    "red_read",
    "red_write",
  ]);

  // Beta cancels its own pending choice. Rechecking cancellation must not consult Alpha's facts.
  let betaFactsCalled = false;
  const betaCancelled = recheckRecipientChoice(
    formValues(betaReview, "cancel"),
    betaReview,
    belt,
    {
      repoAccess() {
        betaFactsCalled = true;
        throw new Error("cancel must not recheck recipient facts");
      },
      serverPresent() {
        betaFactsCalled = true;
        throw new Error("cancel must not recheck recipient facts");
      },
    },
  );
  assert.equal(betaCancelled.status, "cancelled");
  assert.deepEqual(betaCancelled.items, []);
  assert.equal(betaFactsCalled, false);

  // Alpha accepts only its refreshed remainder; Beta's former available items do not leak in.
  const alphaAccepted = recheckRecipientChoice(
    formValues(alphaRefresh.review, "load-rest"),
    alphaRefresh.review,
    belt,
    changedAlphaFacts,
  );
  assert.equal(alphaAccepted.status, "continue");
  assert.deepEqual(itemNames(alphaAccepted.items), [
    "beta-skill",
    "blue-local",
  ]);

  // A later review for Beta is derived only from Beta's new facts.
  const freshBetaFacts = recipientFacts(
    "github.com/example-org/alpha-skills",
    new Set(["red-local"]),
  );
  const freshBetaReview = reviewRecipientAvailability(belt, freshBetaFacts);
  assert.deepEqual(itemNames(freshBetaReview.availability.available), [
    "alpha-skill",
    "red-local",
  ]);
  const freshBetaHtml = renderPage(recipientChoiceView(freshBetaReview));
  assert.match(freshBetaHtml, /beta-skill/);
  assert.match(freshBetaHtml, /blue-local/);
  assert.deepEqual(freshBetaReview.availability.unavailable[1].tools, [
    "blue_search",
    "blue_update",
  ]);
  assert.match(freshBetaHtml, /blue_search/);
  assert.match(freshBetaHtml, /blue_update/);
  const freshBetaAccepted = recheckRecipientChoice(
    formValues(freshBetaReview, "load-rest"),
    freshBetaReview,
    belt,
    freshBetaFacts,
  );
  assert.equal(freshBetaAccepted.status, "continue");
  assert.deepEqual(itemNames(freshBetaAccepted.items), [
    "alpha-skill",
    "red-local",
  ]);

  assert.equal(JSON.stringify(belt), commonInputBefore);
});
