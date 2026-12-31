import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recheckRecipientChoice } from "../packages/picker/src/recipient-recheck.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const FP_4 = `sha256:${"4".repeat(64)}`;
const FP_5 = `sha256:${"5".repeat(64)}`;

function formValues(review, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [review.reviewId],
    choice: [choice],
  };
}

function facts(presentServers) {
  return {
    repoAccess: () => "readable",
    serverPresent(server) {
      if (server === "unknown-local") return undefined;
      return presentServers.has(server);
    },
  };
}

function itemNames(items) {
  return items.map((item) => (item.kind === "skill" ? item.name : item.server));
}

test("recipient recheck refreshes swapped local server facts at the correct rows", () => {
  const belt = Object.freeze({
    name: "local-inventory-belt",
    version: "1.0.0",
    items: Object.freeze([
      Object.freeze({
        kind: "skill",
        name: "readable-skill",
        repo: "github.com/example-org/readable-skills",
        path: "skills/readable",
        commit: COMMIT,
      }),
      Object.freeze({
        kind: "tool",
        server: "first-local",
        tools: Object.freeze([
          Object.freeze({ name: "first_lookup", fingerprint: FP_1 }),
          Object.freeze({ name: "first_update", fingerprint: FP_2 }),
        ]),
      }),
      Object.freeze({
        kind: "tool",
        server: "second-local",
        tools: Object.freeze([
          Object.freeze({ name: "second_read", fingerprint: FP_3 }),
        ]),
      }),
      Object.freeze({
        kind: "tool",
        server: "unknown-local",
        tools: Object.freeze([
          Object.freeze({ name: "unknown_check", fingerprint: FP_4 }),
        ]),
      }),
      Object.freeze({
        kind: "tool",
        server: "addressed-server",
        package: "npm:@example-org/addressed-server@1.0.0",
        tools: Object.freeze([
          Object.freeze({ name: "remote_status", fingerprint: FP_5 }),
        ]),
      }),
    ]),
  });
  const before = JSON.stringify(belt);

  const initiallyPresent = facts(new Set(["first-local"]));
  const shownReview = reviewRecipientAvailability(belt, initiallyPresent);
  assert.equal(shownReview.availability.available.length, 3);
  assert.deepEqual(itemNames(shownReview.availability.available), [
    "readable-skill",
    "first-local",
    "addressed-server",
  ]);
  assert.deepEqual(
    shownReview.availability.unavailable.map((entry) => [
      entry.label,
      entry.tools,
      entry.reason,
    ]),
    [
      ["second-local", ["second_read"], "server-without-address"],
      ["unknown-local", ["unknown_check"], "server-presence-not-checked"],
    ],
  );
  assert.equal(shownReview.availability.available.length, 3);

  const swappedFacts = facts(new Set(["second-local"]));
  const oldSubmission = recheckRecipientChoice(
    formValues(shownReview, "load-rest"),
    shownReview,
    belt,
    swappedFacts,
  );
  assert.equal(oldSubmission.status, "refreshed");
  assert.equal(oldSubmission.reason, "availability-changed");
  assert.deepEqual(oldSubmission.items, []);
  assert.notEqual(oldSubmission.review.reviewId, shownReview.reviewId);
  assert.equal(oldSubmission.review.availability.available.length, 3);
  assert.deepEqual(itemNames(oldSubmission.review.availability.available), [
    "readable-skill",
    "second-local",
    "addressed-server",
  ]);
  assert.deepEqual(
    oldSubmission.review.availability.unavailable.map((entry) => [
      entry.label,
      entry.tools,
      entry.reason,
    ]),
    [
      [
        "first-local",
        ["first_lookup", "first_update"],
        "server-without-address",
      ],
      ["unknown-local", ["unknown_check"], "server-presence-not-checked"],
    ],
  );

  const refreshedHtml = renderPage(oldSubmission.view);
  assert.match(refreshedHtml, /first-local/);
  assert.match(refreshedHtml, /first_lookup/);
  assert.match(refreshedHtml, /first_update/);
  assert.match(refreshedHtml, /Local server not present and has no address/);
  assert.match(refreshedHtml, /second-local/);
  assert.match(refreshedHtml, /second_read/);
  assert.match(refreshedHtml, /unknown-local/);
  assert.match(refreshedHtml, /unknown_check/);
  assert.match(refreshedHtml, /Local server presence could not be checked/);
  assert.match(refreshedHtml, /readable-skill/);
  assert.match(refreshedHtml, /addressed-server/);
  assert.match(refreshedHtml, /remote_status/);

  const accepted = recheckRecipientChoice(
    formValues(oldSubmission.review, "load-rest"),
    oldSubmission.review,
    belt,
    swappedFacts,
  );
  assert.equal(accepted.status, "continue");
  assert.equal(accepted.reviewId, oldSubmission.review.reviewId);
  assert.deepEqual(itemNames(accepted.items), [
    "readable-skill",
    "second-local",
    "addressed-server",
  ]);
  assert.equal(JSON.stringify(belt), before);
});
