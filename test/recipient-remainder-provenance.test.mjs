import test from "node:test";
import assert from "node:assert/strict";
import { reviewRecipientRemainderProvenance } from "../packages/core/src/recipient-remainder-provenance.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";
const FP_4 =
  "sha256:4444444444444444444444444444444444444444444444444444444444444444";

const makeSkill = (name, repo, path, commit, foundOn) => {
  const item = { kind: "skill", name, repo, path, commit };
  if (foundOn !== undefined) {
    item.found_on = foundOn;
  }
  return item;
};

const makeToolServer = (server, tools, address = {}) => ({
  kind: "tool",
  server,
  ...address,
  tools,
});

const makeFacts = (repoAccess, serverPresent) => ({
  repoAccess,
  serverPresent,
});

test("preserves provenance, order, and addressed server status for surviving items", () => {
  const items = [
    makeSkill(
      "review-notes",
      "github.com/example-org/alpha",
      "skills/team-a/review-notes",
      COMMIT_A,
      ["skills.sh", "skillsmp"],
    ),
    makeSkill(
      "private-helper",
      "github.com/example-org/unknown-repo",
      "skills/private-helper",
      COMMIT_B,
      ["lobehub"],
    ),
    makeToolServer("missing-local", [
      { name: "read_local", fingerprint: FP_1 },
      { name: "write_local", fingerprint: FP_2 },
    ]),
    makeToolServer(
      "remote-review",
      [
        { name: "check_links", fingerprint: FP_3 },
        { name: "check_spelling", fingerprint: FP_4 },
      ],
      { package: "npm:@example-org/remote-review@1.2.3" },
    ),
    makeSkill(
      "review-notes",
      "github.com/example-org/beta",
      "skills/team-b/review-notes",
      COMMIT_B,
    ),
    makeToolServer("local-ready", [{ name: "format_doc", fingerprint: FP_1 }]),
  ];

  const review = reviewRecipientRemainderProvenance({
    items,
    facts: makeFacts(
      (repo) =>
        repo === "github.com/example-org/unknown-repo" ? "unknown" : "readable",
      (server) => server === "local-ready",
    ),
    choice: "load-rest",
  });

  assert.equal(review.status, "proposed");
  assert.equal(review.proposedOnly, true);
  assert.equal(review.setupPerformed, false);
  assert.equal(review.downloadPerformed, false);
  assert.equal(review.choice, "load-rest");
  assert.deepEqual(review.choices, ["load-rest", "cancel"]);

  // Surviving items preserve supplied order (indices 0, 3, 4, 5).
  assert.deepEqual(
    review.remaining.map((entry) => entry.itemIndex),
    [0, 3, 4, 5],
  );
  assert.equal(review.proposedItems.length, 4);
  assert.deepEqual(review.proposedItems[0], items[0]);
  assert.deepEqual(review.proposedItems[1], items[3]);
  assert.deepEqual(review.proposedItems[2], items[4]);
  assert.deepEqual(review.proposedItems[3], items[5]);

  // Two similarly named skills retain distinct repository, folder, commit, and found_on.
  assert.deepEqual(review.remaining[0], {
    kind: "skill",
    itemIndex: 0,
    name: "review-notes",
    repo: "github.com/example-org/alpha",
    path: "skills/team-a/review-notes",
    commit: COMMIT_A,
    foundOn: ["skills.sh", "skillsmp"],
  });
  assert.deepEqual(review.remaining[2], {
    kind: "skill",
    itemIndex: 4,
    name: "review-notes",
    repo: "github.com/example-org/beta",
    path: "skills/team-b/review-notes",
    commit: COMMIT_B,
  });

  // Addressed server stays distinct from a present local server and carries every tool fingerprint.
  assert.deepEqual(review.remaining[1], {
    kind: "tool",
    itemIndex: 3,
    server: "remote-review",
    package: "npm:@example-org/remote-review@1.2.3",
    source: "addressed-pending-review",
    reviewNote: "Addressed server awaiting separate review and add step.",
    tools: [
      { name: "check_links", fingerprint: FP_3 },
      { name: "check_spelling", fingerprint: FP_4 },
    ],
  });
  assert.deepEqual(review.remaining[3], {
    kind: "tool",
    itemIndex: 5,
    server: "local-ready",
    source: "local-present",
    reviewNote: "Local server reported as present; no setup performed.",
    tools: [{ name: "format_doc", fingerprint: FP_1 }],
  });

  // Excluded items distinguish unknown repository access from absent local servers.
  assert.deepEqual(
    review.excluded.map((entry) => ({
      itemIndex: entry.itemIndex,
      reason: entry.reason,
      label: entry.label,
    })),
    [
      {
        itemIndex: 1,
        reason: "repo-not-checked",
        label: "private-helper",
      },
      {
        itemIndex: 2,
        reason: "server-without-address",
        label: "missing-local",
      },
    ],
  );
  assert.deepEqual(review.excluded[1].tools, [
    { name: "read_local", fingerprint: FP_1 },
    { name: "write_local", fingerprint: FP_2 },
  ]);

  // Readable summary includes provenance details, tool fingerprints, and distinct reasons.
  assert.match(review.summary, /skills\/team-a\/review-notes/);
  assert.match(review.summary, /skills\/team-b\/review-notes/);
  assert.match(review.summary, new RegExp(COMMIT_A));
  assert.match(review.summary, new RegExp(COMMIT_B));
  assert.match(review.summary, /found_on: skills\.sh, skillsmp/);
  assert.match(review.summary, /found_on: none/);
  assert.match(review.summary, /remote-review/);
  assert.match(review.summary, /awaiting separate review/);
  assert.match(review.summary, new RegExp(FP_3));
  assert.match(review.summary, new RegExp(FP_4));
  assert.match(review.summary, /Repository access unknown/);
  assert.match(review.summary, /Local server absent and has no address/);
  assert.match(review.summary, /No setup, download, or approval performed/);
});

test("cancel yields no proposed load while retaining excluded reasons", () => {
  const items = [
    makeSkill(
      "surviving",
      "github.com/example-org/open",
      "skills/surviving",
      COMMIT_A,
      ["skills.sh"],
    ),
    makeToolServer("missing-server", [{ name: "scan", fingerprint: FP_1 }]),
  ];

  const review = reviewRecipientRemainderProvenance({
    items,
    facts: makeFacts(
      () => "readable",
      () => false,
    ),
    choice: "cancel",
  });

  assert.equal(review.status, "cancelled");
  assert.equal(review.choice, "cancel");
  assert.deepEqual(review.proposedItems, []);
  assert.deepEqual(review.remaining, []);
  assert.equal(review.excluded.length, 1);
  assert.equal(review.excluded[0].reason, "server-without-address");
  assert.match(review.summary, /Cancelled\. No load proposed\./);
  assert.match(review.summary, /Remaining items: none\./);
});

test("empty input list yields empty status and no proposed load", () => {
  const review = reviewRecipientRemainderProvenance({
    items: [],
    facts: makeFacts(
      () => "readable",
      () => true,
    ),
    choice: "load-all",
  });

  assert.equal(review.status, "empty");
  assert.deepEqual(review.choices, ["load-all", "cancel"]);
  assert.deepEqual(review.proposedItems, []);
  assert.deepEqual(review.remaining, []);
  assert.deepEqual(review.excluded, []);
  assert.match(review.summary, /Empty remainder\. No load proposed\./);
});

test("when nothing survives, only cancel is offered and load-rest is refused", () => {
  const items = [
    makeSkill(
      "blocked-a",
      "github.com/example-org/private",
      "skills/blocked-a",
      COMMIT_A,
    ),
    makeToolServer("absent-server", [{ name: "tool_a", fingerprint: FP_1 }]),
  ];

  const refused = reviewRecipientRemainderProvenance({
    items,
    facts: makeFacts(
      () => "no-access",
      () => false,
    ),
    choice: "load-rest",
  });

  assert.equal(refused.status, "needs-choice");
  assert.equal(refused.choice, null);
  assert.deepEqual(refused.choices, ["cancel"]);
  assert.deepEqual(refused.proposedItems, []);
  assert.deepEqual(refused.remaining, []);
  assert.equal(refused.excluded.length, 2);
  assert.equal(refused.excluded[0].reason, "repo-no-access");
  assert.equal(refused.excluded[1].reason, "server-without-address");

  const cancelled = reviewRecipientRemainderProvenance({
    items,
    facts: makeFacts(
      () => "no-access",
      () => false,
    ),
    choice: "cancel",
  });

  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.proposedItems, []);
  assert.deepEqual(cancelled.remaining, []);
});

test("refuses load-all when items are excluded and leaves original import unchanged", () => {
  const foundOn = Object.freeze(["skills.sh"]);
  const skill = Object.freeze(
    makeSkill(
      "dup",
      "github.com/example-org/repo",
      "skills/first/dup",
      COMMIT_A,
      foundOn,
    ),
  );
  const tools = Object.freeze([
    Object.freeze({ name: "alpha", fingerprint: FP_1 }),
    Object.freeze({ name: "beta", fingerprint: FP_2 }),
  ]);
  const remote = Object.freeze(
    makeToolServer("remote", tools, { url: "https://example.test/mcp" }),
  );
  const blocked = Object.freeze(
    makeSkill(
      "dup",
      "github.com/example-org/unknown",
      "skills/second/dup",
      COMMIT_B,
    ),
  );
  const items = Object.freeze([skill, remote, blocked]);
  const snapshot = JSON.stringify(items);

  const needsChoice = reviewRecipientRemainderProvenance({
    items,
    facts: makeFacts(
      (repo) =>
        repo === "github.com/example-org/unknown" ? "unknown" : "readable",
      () => false,
    ),
    choice: "load-all",
  });

  assert.equal(needsChoice.status, "needs-choice");
  assert.deepEqual(needsChoice.proposedItems, []);
  assert.deepEqual(needsChoice.remaining, []);

  const proposed = reviewRecipientRemainderProvenance({
    items,
    facts: makeFacts(
      (repo) =>
        repo === "github.com/example-org/unknown" ? "unknown" : "readable",
      () => false,
    ),
    choice: "load-rest",
  });

  assert.equal(proposed.status, "proposed");
  assert.equal(proposed.remaining.length, 2);
  assert.equal(proposed.remaining[1].url, "https://example.test/mcp");
  assert.equal(proposed.remaining[1].source, "addressed-pending-review");

  // Mutating the proposed output cannot affect the frozen original import.
  proposed.proposedItems[0].found_on.push("mutated.example");
  proposed.proposedItems[1].tools[0].name = "mutated";
  assert.equal(JSON.stringify(items), snapshot);
});
