import test from "node:test";
import assert from "node:assert/strict";
import { checkAvailability } from "../packages/core/src/unavailable-items.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildRecipientRepoPathReview,
  recipientRepoPathReviewView,
} from "../packages/picker/src/recipient-repo-path-review.ts";

const COMMIT_A = "1111111111111111111111111111111111111111";
const COMMIT_B = "2222222222222222222222222222222222222222";
const COMMIT_C = "3333333333333333333333333333333333333333";
const FP =
  "sha256:4444444444444444444444444444444444444444444444444444444444444444";

const skill = (name, repo, path, commit = COMMIT_A) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit,
});

const tool = (server, names, address) => ({
  kind: "tool",
  server,
  ...(address ? { package: address } : {}),
  tools: names.map((name) => ({ name, fingerprint: FP })),
});

const deepFreeze = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const entry of Object.values(value)) {
      deepFreeze(entry);
    }
  }
  return value;
};

test("groups affected skills by exact repo with folder, commit, repeated names, similarly named accessible repo, and unrelated server", () => {
  const items = [
    skill(
      "deploy-guide",
      "github.com/example/private-skills",
      "skills/v1/deploy-guide",
      COMMIT_A,
    ),
    skill(
      "deploy-guide",
      "github.com/example/private-skills",
      "skills/v2/deploy-guide",
      COMMIT_B,
    ),
    skill(
      "audit-check",
      "github.com/example/private-skills-extra",
      "skills/audit-check",
      COMMIT_C,
    ),
    skill(
      "unknown-helper",
      "github.com/example/unknown-skills",
      "helpers/unknown",
      COMMIT_B,
    ),
    tool("local-missing", ["read_item", "write_item"]),
    tool("remote-ok", ["fetch_status"], "npm:@example/remote-ok@1.0.0"),
  ];

  const availability = deepFreeze(
    checkAvailability(items, {
      repoAccess(repo) {
        if (repo === "github.com/example/private-skills") return "no-access";
        if (repo === "github.com/example/private-skills-extra") {
          return "readable";
        }
        return "unknown";
      },
      serverPresent(server) {
        return server !== "local-missing";
      },
    }),
  );

  const review = buildRecipientRepoPathReview(availability);

  assert.deepEqual(review.choices, ["load-rest", "cancel"]);
  assert.equal(review.repositories.length, 2);

  const privateRepo = review.repositories[0];
  assert.equal(privateRepo.repo, "github.com/example/private-skills");
  assert.equal(privateRepo.accessStatus, "no-access");
  assert.equal(privateRepo.deniedCount, 2);
  assert.equal(privateRepo.unknownCount, 0);
  assert.deepEqual(privateRepo.commits, [COMMIT_A, COMMIT_B]);
  assert.equal(privateRepo.skills.length, 2);
  assert.deepEqual(
    privateRepo.skills.map((s) => ({
      name: s.name,
      path: s.path,
      commit: s.commit,
      reason: s.reason,
    })),
    [
      {
        name: "deploy-guide",
        path: "skills/v1/deploy-guide",
        commit: COMMIT_A,
        reason: "repo-no-access",
      },
      {
        name: "deploy-guide",
        path: "skills/v2/deploy-guide",
        commit: COMMIT_B,
        reason: "repo-no-access",
      },
    ],
  );
  assert.match(privateRepo.skills[0].accessLabel, /denied/i);
  assert.match(privateRepo.skills[1].accessLabel, /denied/i);

  const unknownRepo = review.repositories[1];
  assert.equal(unknownRepo.repo, "github.com/example/unknown-skills");
  assert.equal(unknownRepo.accessStatus, "not-checked");
  assert.equal(unknownRepo.deniedCount, 0);
  assert.equal(unknownRepo.unknownCount, 1);
  assert.deepEqual(unknownRepo.commits, [COMMIT_B]);
  assert.equal(unknownRepo.skills[0].reason, "repo-not-checked");
  assert.match(unknownRepo.skills[0].accessLabel, /unknown/i);

  assert.equal(review.otherUnavailable.length, 1);
  assert.equal(review.otherUnavailable[0].label, "local-missing");
  assert.equal(review.otherUnavailable[0].reason, "server-without-address");
  assert.deepEqual(review.otherUnavailable[0].tools, [
    "read_item",
    "write_item",
  ]);

  assert.equal(review.available.length, 2);
  assert.deepEqual(
    review.available.map((item) =>
      item.kind === "skill" ? item.repo : item.server,
    ),
    ["github.com/example/private-skills-extra", "remote-ok"],
  );

  const view = recipientRepoPathReviewView(availability);
  assert.equal(
    accessibilityProblems(view).some((problem) => problem.rule === "heading"),
    false,
  );
  const html = renderPage(view);
  assert.equal(view.title, "Repository access details");
  assert.ok(!html.includes("<form"), "read-only view must not emit forms");
  assert.ok(html.includes("skills/v1/deploy-guide"));
  assert.ok(html.includes("skills/v2/deploy-guide"));
  assert.ok(html.includes(COMMIT_A));
  assert.ok(html.includes(COMMIT_B));
  assert.ok(html.includes("github.com/example/private-skills-extra"));
  assert.ok(html.includes("local-missing"));
  assert.ok(html.includes("read_item"));
  assert.ok(html.includes("write_item"));
  assert.ok(html.includes("Load remaining items"));
  assert.ok(html.includes("Cancel import"));
  assert.ok(html.includes("2 commits referenced"));
  assert.match(view.announcement ?? "", /2 repositories affected/);
  assert.match(view.announcement ?? "", /2 reported denial/);
  assert.match(view.announcement ?? "", /1 unknown/);
});

test("distinguishes mixed denial and unknown access within the same repository", () => {
  const items = [
    skill("alpha", "github.com/example/flaky", "skills/alpha", COMMIT_A),
    skill("beta", "github.com/example/flaky", "skills/beta", COMMIT_B),
  ];

  let calls = 0;
  const availability = checkAvailability(items, {
    repoAccess() {
      calls += 1;
      if (calls === 1) return "no-access";
      throw new Error("network unavailable");
    },
    serverPresent() {
      return false;
    },
  });

  const review = buildRecipientRepoPathReview(availability);
  assert.deepEqual(review.choices, ["cancel"]);
  assert.equal(review.repositories.length, 1);
  assert.equal(review.repositories[0].accessStatus, "mixed");
  assert.equal(review.repositories[0].deniedCount, 1);
  assert.equal(review.repositories[0].unknownCount, 1);
  assert.deepEqual(review.repositories[0].commits, [COMMIT_A, COMMIT_B]);
  assert.equal(review.repositories[0].skills[0].reason, "repo-no-access");
  assert.equal(review.repositories[0].skills[1].reason, "repo-not-checked");
  assert.match(review.repositories[0].accessSummary, /Mixed access/);
  assert.equal(review.available.length, 0);
});

test("later review with restored access clears only the appropriate explanations", () => {
  const items = [
    skill(
      "restored-one",
      "github.com/example/now-open",
      "skills/one",
      COMMIT_A,
    ),
    skill(
      "restored-two",
      "github.com/example/now-open",
      "skills/two",
      COMMIT_B,
    ),
    skill(
      "still-denied",
      "github.com/example/still-private",
      "skills/secret",
      COMMIT_C,
    ),
    skill(
      "still-unknown",
      "github.com/example/still-unknown",
      "skills/maybe",
      COMMIT_A,
    ),
    tool("still-missing-server", ["run_local"]),
  ];

  const initial = checkAvailability(items, {
    repoAccess(repo) {
      if (repo === "github.com/example/still-unknown") return "unknown";
      return "no-access";
    },
    serverPresent() {
      return false;
    },
  });

  const initialReview = buildRecipientRepoPathReview(initial);
  assert.equal(initialReview.repositories.length, 3);
  assert.equal(initialReview.available.length, 0);
  assert.deepEqual(initialReview.choices, ["cancel"]);

  const restored = checkAvailability(items, {
    repoAccess(repo) {
      if (repo === "github.com/example/now-open") return "readable";
      if (repo === "github.com/example/still-private") return "no-access";
      return "unknown";
    },
    serverPresent() {
      return false;
    },
  });

  const restoredReview = buildRecipientRepoPathReview(restored);
  assert.deepEqual(
    restoredReview.repositories.map((r) => r.repo),
    ["github.com/example/still-private", "github.com/example/still-unknown"],
  );
  assert.equal(restoredReview.otherUnavailable.length, 1);
  assert.equal(
    restoredReview.otherUnavailable[0].label,
    "still-missing-server",
  );
  assert.deepEqual(
    restoredReview.available.map((item) =>
      item.kind === "skill" ? item.path : item.server,
    ),
    ["skills/one", "skills/two"],
  );
  assert.deepEqual(restoredReview.choices, ["load-rest", "cancel"]);

  const html = renderPage(recipientRepoPathReviewView(restored));
  assert.ok(html.includes("github.com/example/still-private"));
  assert.ok(html.includes("github.com/example/still-unknown"));
  assert.ok(html.includes("still-missing-server"));
  assert.ok(html.includes("Load remaining items"));
  assert.ok(html.includes("Cancel import"));

  // All repositories restored, only server remains unavailable.
  const allReposOpen = checkAvailability(items, {
    repoAccess() {
      return "readable";
    },
    serverPresent() {
      return false;
    },
  });
  const allReposOpenReview = buildRecipientRepoPathReview(allReposOpen);
  assert.deepEqual(allReposOpenReview.repositories, []);
  assert.equal(allReposOpenReview.otherUnavailable.length, 1);
  assert.equal(allReposOpenReview.available.length, 4);
  assert.deepEqual(allReposOpenReview.choices, ["load-rest", "cancel"]);
  assert.match(allReposOpenReview.summary, /^No repository access issues/);

  // Everything restored: load-all and cancel are preserved.
  const allOpen = checkAvailability(items, {
    repoAccess() {
      return "readable";
    },
    serverPresent() {
      return true;
    },
  });
  const allOpenReview = buildRecipientRepoPathReview(allOpen);
  assert.deepEqual(allOpenReview.repositories, []);
  assert.deepEqual(allOpenReview.otherUnavailable, []);
  assert.equal(allOpenReview.available.length, 5);
  assert.deepEqual(allOpenReview.choices, ["load-all", "cancel"]);
});

test("strips control and bidi override characters in rendered view text", () => {
  const items = [
    skill(
      "bad\u202ename\nline",
      "github.com/example/bidi\u200e",
      "skills/\u2066folder\u2069",
      COMMIT_A,
    ),
  ];
  const availability = checkAvailability(items, {
    repoAccess() {
      return "no-access";
    },
    serverPresent() {
      return true;
    },
  });

  const html = renderPage(recipientRepoPathReviewView(availability));
  assert.ok(!html.includes("\u202e"));
  assert.ok(!html.includes("\u200e"));
  assert.ok(!html.includes("\u2066"));
  assert.ok(!html.includes("\u2069"));
  assert.ok(html.includes("badnameline"));
  assert.ok(html.includes("github.com/example/bidi"));
  assert.ok(html.includes("skills/folder"));
});
