import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recheckRecipientChoice } from "../packages/picker/src/recipient-recheck.ts";
import {
  buildRecipientFolderRecovery,
  recipientFolderRecoveryView,
} from "../packages/picker/src/recipient-folder-recovery.ts";

const repo = "github.com/example/skills";
const first = "a".repeat(40);
const second = "a".repeat(39) + "b";

function skill(path, commit = first, repository = repo) {
  return { kind: "skill", name: "check", repo: repository, path, commit };
}

function server(name) {
  return {
    kind: "tool",
    server: name,
    tools: ["read", "list"].map((name) => ({
      name,
      fingerprint: "sha256:" + "c".repeat(64),
    })),
  };
}

function choice(review, value) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [review.reviewId],
    choice: [value],
  };
}

function render(review) {
  const view = recipientFolderRecoveryView(review);
  assert.deepEqual(accessibilityProblems(view), []);
  const { main } = renderUpdate(view);
  assert.doesNotMatch(main, /<form|<button|<input/);
  return main;
}

test("keeps full paths and individual reasons at each exact repository and commit", () => {
  const items = [
    skill("client/check"),
    server("absent"),
    skill("legacy/check", second),
    skill("api/check"),
    skill("docs/check"),
    skill("client/check", first, repo + "-extra"),
    skill("preview/check", second),
    server("installed"),
    skill("unrelated/check", second, repo + "-public"),
  ];
  // The same repository can return different results on successive checks.
  const access = [
    "no-access",
    "unknown",
    "unknown",
    "readable",
    "no-access",
    "readable",
    "readable",
  ];
  const review = reviewRecipientAvailability(
    { name: "checks", version: "1.0.0", items },
    {
      repoAccess: () => access.shift(),
      serverPresent: (name) => name === "installed",
    },
  );
  const before = structuredClone(review);
  const remainder = choice(review, "load-rest");
  const cancel = choice(review, "cancel");
  const expectedRest = readRecipientChoice(remainder, review);
  const expectedCancel = readRecipientChoice(cancel, review);

  const result = buildRecipientFolderRecovery(review);
  assert.deepEqual(
    result.groups.map((group) => [group.repo, group.commit]),
    [
      [repo, first],
      [repo, second],
      [repo + "-extra", first],
    ],
  );
  assert.deepEqual(result.otherRevisions, []);
  const [current, legacy, separate] = result.groups;
  assert.deepEqual(current.unavailable, [
    {
      name: "check",
      path: "client/check",
      reason: "repo-no-access",
      message: review.availability.unavailable[0].message,
    },
    {
      name: "check",
      path: "api/check",
      reason: "repo-not-checked",
      message: review.availability.unavailable[3].message,
    },
  ]);
  assert.deepEqual(current.available, [{ name: "check", path: "docs/check" }]);
  assert.deepEqual(
    legacy.unavailable.map((row) => row.path),
    ["legacy/check"],
  );
  assert.deepEqual(legacy.available, [
    { name: "check", path: "preview/check" },
  ]);
  assert.deepEqual(
    separate.unavailable.map((row) => row.path),
    ["client/check"],
  );
  assert.deepEqual(separate.available, []);
  assert.deepEqual(result.servers, [
    {
      server: "absent",
      tools: ["read", "list"],
      reason: "server-without-address",
      message: review.availability.unavailable[1].message,
    },
  ]);

  const html = render(review);
  assert.ok(html.includes(first) && html.includes(second));
  assert.match(
    html,
    /client\/check[^]*?Repository access is unavailable[^]*?api\/check[^]*?could not be checked[^]*?Available folders[^]*?docs\/check/,
  );
  assert.match(
    html,
    /Unavailable servers[^]*?absent[^]*?read[^]*?list[^]*?no package or URL/,
  );
  assert.deepEqual(review, before);
  assert.deepEqual(result.choices, ["load-rest", "cancel"]);
  assert.deepEqual(readRecipientChoice(remainder, review), expectedRest);
  assert.equal(expectedRest.status, "continue");
  assert.deepEqual(expectedRest.items, [
    items[4],
    items[6],
    items[7],
    items[8],
  ]);
  assert.deepEqual(readRecipientChoice(cancel, review), expectedCancel);
  assert.equal(expectedCancel.status, "cancelled");
  assert.deepEqual(expectedCancel.items, []);
  const refused = readRecipientChoice(choice(review, "load-all"), review);
  assert.equal(refused.reason, "invalid-choice");
  assert.deepEqual(refused.items, []);
});

test("all listed folders can be blocked without offering an empty remainder", () => {
  const review = reviewRecipientAvailability(
    {
      name: "blocked",
      version: "1.0.0",
      items: [skill("."), skill("nested/check"), server("unknown")],
    },
    {
      repoAccess: () => "no-access",
      serverPresent() {
        throw new Error("check failed");
      },
    },
  );
  const { groups, servers, choices } = buildRecipientFolderRecovery(review);
  assert.equal(groups.length, 1);
  assert.deepEqual(
    groups[0].unavailable.map((row) => row.path),
    [".", "nested/check"],
  );
  assert.deepEqual(groups[0].available, []);
  assert.equal(servers[0].reason, "server-presence-not-checked");
  assert.match(
    render(review),
    /Available folders \(0\)[^]*?Unavailable servers[^]*?could not be checked/,
  );
  assert.match(
    render(review),
    /All listed folders for this repository and commit are unavailable/,
  );
  assert.deepEqual(choices, ["cancel"]);
  const refused = readRecipientChoice(choice(review, "load-rest"), review);
  assert.equal(refused.status, "needs-choice");
  assert.deepEqual(refused.items, []);
  assert.equal(
    readRecipientChoice(choice(review, "cancel"), review).status,
    "cancelled",
  );
});

test("a recheck moves recovered folders out of failures and leaves only current choices", () => {
  const belt = {
    name: "retry",
    version: "1.0.0",
    items: [skill("one/check"), skill("two/check", second), server("local")],
  };
  const initial = reviewRecipientAvailability(belt, {
    repoAccess: () => "unknown",
    serverPresent: () => true,
  });
  const previous = buildRecipientFolderRecovery(initial);
  const retry = recheckRecipientChoice(
    choice(initial, "load-rest"),
    initial,
    belt,
    {
      repoAccess: () => "readable",
      serverPresent: () => true,
    },
  );
  assert.equal(retry.reason, "availability-changed");
  assert.deepEqual(retry.items, []);
  const latest = retry.review;
  const result = buildRecipientFolderRecovery(latest);
  assert.deepEqual(result.groups, []);
  assert.deepEqual(result.servers, []);
  assert.deepEqual(result.choices, ["load-all", "cancel"]);
  assert.doesNotMatch(render(latest), /could not be checked/);
  assert.equal(previous.groups.length, 2);
  const stale = readRecipientChoice(choice(initial, "load-rest"), latest);
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);
  assert.deepEqual(
    readRecipientChoice(choice(latest, "load-all"), latest).items,
    belt.items,
  );
});

test("shows available siblings at a different pin separately and escapes review text", () => {
  const other = "b".repeat(64);
  const access = ["no-access", "readable"];
  const review = reviewRecipientAvailability(
    {
      name: "folders",
      version: "1.0.0",
      items: [skill("a/check"), skill("b/check", other), server("missing")],
    },
    { repoAccess: () => access.shift(), serverPresent: () => false },
  );
  review.availability.unavailable[0].message =
    "Missing <folder> & details\u202e";
  const result = buildRecipientFolderRecovery(review);
  assert.equal(result.groups.length, 1);
  assert.deepEqual(result.groups[0].available, []);
  assert.deepEqual(result.otherRevisions, [review.availability.available[0]]);
  const html = render(review);
  assert.match(html, /Missing &lt;folder&gt; &amp; details/);
  assert.doesNotMatch(html, /\u202e/);
  assert.ok(html.includes(other));
  assert.ok(html.includes("b/check"));
  assert.ok(Object.isFrozen(result.groups[0].unavailable[0]));
  assert.ok(Object.isFrozen(result.servers[0].tools));
  assert.ok(!Object.isFrozen(review.availability.available[0]));
});

test("server failures stay visible when there are no affected folders", () => {
  const review = reviewRecipientAvailability(
    { name: "tools", version: "1.0.0", items: [server("absent")] },
    { repoAccess: () => "readable", serverPresent: () => false },
  );
  assert.deepEqual(buildRecipientFolderRecovery(review).groups, []);
  assert.match(render(review), /Unavailable servers[^]*?absent/);
});
