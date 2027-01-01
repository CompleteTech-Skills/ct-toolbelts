import test from "node:test";
import assert from "node:assert/strict";
import { reviewRecipientRemainderProvenance } from "../packages/core/src/recipient-remainder-provenance.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recheckRecipientChoice } from "../packages/picker/src/recipient-recheck.ts";
import { groupRecipientUnavailableReasons } from "../packages/picker/src/recipient-grouped-reasons.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;

const REPO = "github.com/example-org/team-skills";

const belt = {
  name: "recipient-exchange",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "review-notes",
      repo: REPO,
      path: "skills/team-a/review-notes",
      commit: COMMIT_A,
    },
    {
      kind: "skill",
      name: "release-check",
      repo: REPO,
      path: "skills/team-b/release-check",
      commit: COMMIT_B,
    },
    {
      kind: "tool",
      server: "local-review",
      tools: [
        { name: "check_links", fingerprint: FP_1 },
        { name: "check_spelling", fingerprint: FP_2 },
      ],
    },
    {
      kind: "tool",
      server: "local-notes",
      tools: [{ name: "read_notes", fingerprint: FP_3 }],
    },
  ],
};

function facts(repoAccess, presentServers) {
  return {
    repoAccess: (repo) => (repo === REPO ? repoAccess : "no-access"),
    serverPresent: (server) => presentServers.has(server),
  };
}

function values(review, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [review.reviewId],
    choice: [choice],
  };
}

function itemIds(items) {
  return items.map((item) =>
    item.kind === "skill"
      ? `skill:${item.repo}:${item.path}@${item.commit}`
      : `server:${item.server}[${item.tools.map((tool) => tool.name).join(",")}]`,
  );
}

function offeredChoices(html) {
  return [...html.matchAll(/name="choice" value="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

test("rechecks exchange repository access and local servers when unavailable counts stay equal", () => {
  const original = JSON.stringify(belt);
  const firstFacts = facts(
    "no-access",
    new Set(["local-review", "local-notes"]),
  );
  const initial = reviewRecipientAvailability(belt, firstFacts);

  assert.equal(initial.availability.unavailable.length, 2);
  assert.deepEqual(
    initial.availability.unavailable.map((entry) => entry.reason),
    ["repo-no-access", "repo-no-access"],
  );
  assert.deepEqual(initial.availability.choices, ["load-rest", "cancel"]);
  assert.deepEqual(itemIds(initial.availability.available), [
    "server:local-review[check_links,check_spelling]",
    "server:local-notes[read_notes]",
  ]);
  assert.deepEqual(groupRecipientUnavailableReasons(initial.availability), {
    unavailable: [
      {
        reason: "repo-no-access",
        kind: "repository",
        repositories: [
          {
            repo: REPO,
            folders: [
              { name: "review-notes", path: "skills/team-a/review-notes" },
              { name: "release-check", path: "skills/team-b/release-check" },
            ],
          },
        ],
      },
    ],
    availableCount: 2,
    unavailableCount: 2,
    choices: ["load-rest", "cancel"],
    summary:
      "2 items: Repository access unavailable. 2 items remain available; choices: load remaining items, cancel import.",
  });

  // Repository access returns while both formerly present addressless servers disappear.
  const serversMissingFacts = facts("readable", new Set());
  const firstRefresh = recheckRecipientChoice(
    values(initial, "load-rest"),
    initial,
    belt,
    serversMissingFacts,
  );
  assert.equal(firstRefresh.status, "refreshed");
  assert.equal(firstRefresh.reason, "availability-changed");
  const afterServersDisappear = firstRefresh.review;
  assert.equal(afterServersDisappear.availability.unavailable.length, 2);
  assert.deepEqual(
    afterServersDisappear.availability.unavailable.map((entry) => entry.reason),
    ["server-without-address", "server-without-address"],
  );
  assert.deepEqual(afterServersDisappear.availability.choices, [
    "load-rest",
    "cancel",
  ]);
  assert.deepEqual(itemIds(afterServersDisappear.availability.available), [
    `skill:${REPO}:skills/team-a/review-notes@${COMMIT_A}`,
    `skill:${REPO}:skills/team-b/release-check@${COMMIT_B}`,
  ]);
  assert.deepEqual(
    groupRecipientUnavailableReasons(afterServersDisappear.availability)
      .unavailable,
    [
      {
        reason: "server-without-address",
        kind: "server",
        servers: [
          {
            server: "local-review",
            tools: ["check_links", "check_spelling"],
          },
          { server: "local-notes", tools: ["read_notes"] },
        ],
      },
    ],
  );
  assert.deepEqual(offeredChoices(renderPage(firstRefresh.view)), [
    "load-rest",
    "cancel",
  ]);

  // On the later recheck repository access is lost as both local servers return.
  const serversReturnFacts = facts(
    "no-access",
    new Set(["local-review", "local-notes"]),
  );
  const secondRefresh = recheckRecipientChoice(
    values(afterServersDisappear, "load-rest"),
    afterServersDisappear,
    belt,
    serversReturnFacts,
  );
  assert.equal(secondRefresh.status, "refreshed");
  const afterAccessDisappears = secondRefresh.review;
  assert.equal(afterAccessDisappears.availability.unavailable.length, 2);
  assert.deepEqual(
    afterAccessDisappears.availability.unavailable.map((entry) => entry.reason),
    ["repo-no-access", "repo-no-access"],
  );
  assert.deepEqual(afterAccessDisappears.availability.choices, [
    "load-rest",
    "cancel",
  ]);
  assert.deepEqual(itemIds(afterAccessDisappears.availability.available), [
    "server:local-review[check_links,check_spelling]",
    "server:local-notes[read_notes]",
  ]);
  const secondHtml = renderPage(secondRefresh.view);
  assert.deepEqual(offeredChoices(secondHtml), ["load-rest", "cancel"]);
  assert.match(secondHtml, /Repository not accessible/);
  assert.match(secondHtml, /skills\/team-a\/review-notes/);
  assert.match(secondHtml, /skills\/team-b\/release-check/);
  assert.match(secondHtml, /local-review/);
  assert.match(secondHtml, /check_links/);
  assert.match(secondHtml, /check_spelling/);
  assert.match(secondHtml, /local-notes/);
  assert.match(secondHtml, /read_notes/);

  const accepted = recheckRecipientChoice(
    values(afterAccessDisappears, "load-rest"),
    afterAccessDisappears,
    belt,
    serversReturnFacts,
  );
  assert.equal(accepted.status, "continue");
  assert.deepEqual(itemIds(accepted.items), [
    "server:local-review[check_links,check_spelling]",
    "server:local-notes[read_notes]",
  ]);

  const cancelled = recheckRecipientChoice(
    values(afterAccessDisappears, "cancel"),
    afterAccessDisappears,
    belt,
    {
      repoAccess() {
        throw new Error("cancel should not recheck repository access");
      },
      serverPresent() {
        throw new Error("cancel should not recheck server presence");
      },
    },
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);

  // The provenance helper receives only in-memory facts and agrees on accept versus cancel.
  const acceptedRemainder = reviewRecipientRemainderProvenance({
    items: belt.items,
    facts: serversReturnFacts,
    choice: "load-rest",
  });
  const cancelledRemainder = reviewRecipientRemainderProvenance({
    items: belt.items,
    facts: serversReturnFacts,
    choice: "cancel",
  });
  assert.equal(acceptedRemainder.status, "proposed");
  assert.deepEqual(
    itemIds(acceptedRemainder.proposedItems),
    itemIds(accepted.items),
  );
  assert.equal(cancelledRemainder.status, "cancelled");
  assert.deepEqual(cancelledRemainder.proposedItems, []);
  assert.equal(cancelledRemainder.excluded.length, 2);
  assert.ok(
    acceptedRemainder.excluded.every(
      (entry) => entry.reason === "repo-no-access",
    ),
  );
  assert.equal(JSON.stringify(belt), original);
});
