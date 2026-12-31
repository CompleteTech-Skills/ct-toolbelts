import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import {
  RECIPIENT_UNKNOWN_ACCESS_ACTION,
  RECIPIENT_UNKNOWN_ACCESS_RETURN,
  createRecipientUnknownAccessReview,
  readRecipientUnknownAccessAction,
  recipientUnknownAccessView,
  refreshRecipientUnknownAccessReview,
  summarizeRecipientUnknownAccess,
} from "../packages/picker/src/recipient-unknown-access-review.ts";

const C = "0123456789abcdef0123456789abcdef01234567";
const FP =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";

function sectionAfter(html, heading) {
  const start = html.indexOf(`<h3>${heading}`);
  assert.notEqual(start, -1, `missing section heading: ${heading}`);
  const end = html.indexOf("</section>", start);
  assert.notEqual(end, -1, `missing section close for: ${heading}`);
  return html.slice(start, end);
}

const sampleBelt = {
  name: "shared-ops",
  version: "1.2.0",
  items: [
    {
      kind: "skill",
      name: "deploy-check",
      repo: "github.com/example/shared-repo",
      path: "skills/deploy-check",
      commit: C,
    },
    {
      kind: "skill",
      name: "rollback-guide",
      repo: "github.com/example/shared-repo",
      path: "skills/rollback-guide",
      commit: C,
    },
    {
      kind: "skill",
      name: "public-lint",
      repo: "github.com/example/public-repo",
      path: "skills/public-lint",
      commit: C,
    },
    {
      kind: "tool",
      server: "local-missing",
      tools: [{ name: "read_local_cache", fingerprint: FP }],
    },
    {
      kind: "tool",
      server: "local-unchecked",
      tools: [
        { name: "inspect_queue", fingerprint: FP },
        { name: "list_jobs", fingerprint: FP },
      ],
    },
    {
      kind: "tool",
      server: "addressed-tools",
      package: "npm:@example/addressed-tools@1.0.0",
      tools: [{ name: "format_report", fingerprint: FP }],
    },
  ],
};

test("thrown repo and server lookups stay unresolved, never treated as success, and group two folders sharing a repository", () => {
  const facts = {
    repoAccess(repo) {
      if (repo === "github.com/example/shared-repo") {
        throw new Error("lookup timed out");
      }
      return "readable";
    },
    serverPresent(server) {
      if (server === "local-unchecked") {
        throw new Error("local inventory unavailable");
      }
      return false;
    },
  };

  const summary = createRecipientUnknownAccessReview(sampleBelt, facts);

  assert.equal(summary.hasUnresolvedChecks, true);
  assert.equal(summary.counts.unresolvedRepoChecks, 1);
  assert.equal(summary.counts.unresolvedSkills, 2);
  assert.equal(summary.counts.unresolvedServerChecks, 1);
  assert.equal(summary.counts.unresolvedTools, 2);
  assert.equal(summary.counts.confirmedUnavailable, 1);
  assert.equal(summary.counts.remainingSkills, 1);
  assert.equal(summary.counts.remainingServers, 1);
  assert.equal(summary.counts.remainingTools, 1);
  assert.deepEqual(summary.pendingChoices, ["load-rest", "cancel"]);

  assert.equal(summary.unresolvedRepos.length, 1);
  assert.equal(
    summary.unresolvedRepos[0].repo,
    "github.com/example/shared-repo",
  );
  assert.deepEqual(
    summary.unresolvedRepos[0].skills.map((skill) => [skill.name, skill.path]),
    [
      ["deploy-check", "skills/deploy-check"],
      ["rollback-guide", "skills/rollback-guide"],
    ],
  );

  assert.equal(summary.unresolvedServers.length, 1);
  assert.equal(summary.unresolvedServers[0].server, "local-unchecked");
  assert.deepEqual(summary.unresolvedServers[0].tools, [
    "inspect_queue",
    "list_jobs",
  ]);

  assert.equal(summary.confirmedUnavailable.length, 1);
  assert.equal(summary.confirmedUnavailable[0].label, "local-missing");
  assert.equal(
    summary.confirmedUnavailable[0].reason,
    "server-without-address",
  );

  assert.deepEqual(
    summary.remaining.map((item) =>
      item.kind === "skill" ? item.name : item.server,
    ),
    ["public-lint", "addressed-tools"],
  );

  const view = recipientUnknownAccessView(summary.review);
  const html = renderPage(view);
  const repoSection = sectionAfter(html, "Could not check repository access");
  const serverSection = sectionAfter(
    html,
    "Could not check local server presence",
  );
  const confirmedSection = sectionAfter(html, "Confirmed unavailable");
  const remainingSection = sectionAfter(
    html,
    "Items that would remain if you continue now",
  );

  assert.ok(repoSection.includes("github.com/example/shared-repo"));
  assert.ok(repoSection.includes("deploy-check"));
  assert.ok(repoSection.includes("rollback-guide"));
  assert.ok(repoSection.includes("skills/deploy-check"));
  assert.ok(repoSection.includes("skills/rollback-guide"));
  assert.ok(!repoSection.includes("local-missing"));

  assert.ok(serverSection.includes("local-unchecked"));
  assert.ok(serverSection.includes("inspect_queue"));
  assert.ok(serverSection.includes("list_jobs"));
  assert.ok(!serverSection.includes("read_local_cache"));

  assert.ok(confirmedSection.includes("local-missing"));
  assert.ok(confirmedSection.includes("read_local_cache"));
  assert.ok(!confirmedSection.includes("deploy-check"));
  assert.ok(!confirmedSection.includes("local-unchecked"));

  assert.ok(remainingSection.includes("public-lint"));
  assert.ok(remainingSection.includes("addressed-tools"));
  assert.ok(remainingSection.includes("format_report"));
  assert.ok(!remainingSection.includes("deploy-check"));
  assert.ok(!remainingSection.includes("rollback-guide"));
  assert.ok(!remainingSection.includes("local-unchecked"));
  assert.ok(!remainingSection.includes("local-missing"));

  assert.match(
    view.announcement,
    /1 unresolved repository check affecting 2 skills/,
  );
  assert.match(
    view.announcement,
    /1 unresolved server check affecting 2 tools/,
  );
  assert.match(view.announcement, /1 confirmed unavailable item/);
  assert.match(view.announcement, /2 remaining/);
});

test("partial recovery turns one unresolved check into a definite refusal while keeping another unknown", () => {
  const initialFacts = {
    repoAccess(repo) {
      return repo === "github.com/example/shared-repo" ? "unknown" : "readable";
    },
    serverPresent(server) {
      if (server === "local-unchecked") {
        throw new Error("still unreachable");
      }
      return false;
    },
  };
  const initial = createRecipientUnknownAccessReview(sampleBelt, initialFacts);
  assert.equal(initial.counts.unresolvedSkills, 2);
  assert.equal(initial.counts.unresolvedServerChecks, 1);
  assert.equal(initial.counts.confirmedUnavailable, 1);

  const recoveredFacts = {
    repoAccess(repo) {
      return repo === "github.com/example/shared-repo"
        ? "no-access"
        : "readable";
    },
    serverPresent(server) {
      if (server === "local-unchecked") {
        throw new Error("still unreachable");
      }
      return false;
    },
  };
  const refreshed = refreshRecipientUnknownAccessReview(
    initial,
    sampleBelt,
    recoveredFacts,
  );

  assert.deepEqual(refreshed.resolvedToConfirmedRefusal, [
    "deploy-check",
    "rollback-guide",
  ]);
  assert.deepEqual(refreshed.resolvedToAvailable, []);
  assert.deepEqual(refreshed.stillUnresolved, ["local-unchecked"]);
  assert.equal(refreshed.current.counts.unresolvedRepoChecks, 0);
  assert.equal(refreshed.current.counts.unresolvedSkills, 0);
  assert.equal(refreshed.current.counts.unresolvedServerChecks, 1);
  assert.equal(refreshed.current.counts.confirmedUnavailable, 3);
  assert.deepEqual(refreshed.current.pendingChoices, ["load-rest", "cancel"]);

  const html = renderPage(refreshed.view);
  assert.ok(
    html.includes("Now confirmed unavailable: deploy-check, rollback-guide."),
  );
  assert.ok(html.includes("Still could not be checked: local-unchecked."));
  assert.ok(html.includes("Unanswered choices remain pending."));

  const confirmedSection = sectionAfter(html, "Confirmed unavailable");
  assert.ok(confirmedSection.includes("deploy-check"));
  assert.ok(confirmedSection.includes("rollback-guide"));
  assert.ok(confirmedSection.includes("local-missing"));
  assert.ok(!confirmedSection.includes("local-unchecked"));

  const serverSection = sectionAfter(
    html,
    "Could not check local server presence",
  );
  assert.ok(serverSection.includes("local-unchecked"));
  assert.ok(serverSection.includes("inspect_queue"));
  assert.ok(serverSection.includes("list_jobs"));
});

test("refresh distinguishes same-named skills by repository and path", () => {
  const belt = {
    name: "duplicate-skill-names",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "lint",
        repo: "github.com/a/one",
        path: "skills/lint",
        commit: C,
      },
      {
        kind: "skill",
        name: "lint",
        repo: "github.com/b/two",
        path: "skills/lint",
        commit: C,
      },
    ],
  };
  const initial = createRecipientUnknownAccessReview(belt, {
    repoAccess: () => "unknown",
    serverPresent: () => false,
  });
  const refreshed = refreshRecipientUnknownAccessReview(initial, belt, {
    repoAccess: (repo) =>
      repo === "github.com/a/one" ? "no-access" : "readable",
    serverPresent: () => false,
  });

  assert.deepEqual(refreshed.resolvedToConfirmedRefusal, ["lint"]);
  assert.deepEqual(refreshed.resolvedToAvailable, ["lint"]);
  assert.deepEqual(refreshed.stillUnresolved, []);
  assert.match(renderPage(refreshed.view), /Now confirmed unavailable: lint\./);
  assert.match(renderPage(refreshed.view), /Now available: lint\./);
});

test("refresh keeps an unresolved skill unresolved beside an available same-named skill", () => {
  const belt = {
    name: "same-name-with-different-access",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "shared",
        repo: "github.com/a/readable",
        path: "skills/shared",
        commit: C,
      },
      {
        kind: "skill",
        name: "shared",
        repo: "github.com/b/unknown",
        path: "skills/shared",
        commit: C,
      },
      {
        kind: "tool",
        server: "shared",
        tools: [{ name: "inspect", fingerprint: FP }],
      },
    ],
  };
  const facts = {
    repoAccess: (repo) =>
      repo === "github.com/a/readable" ? "readable" : "unknown",
    serverPresent: () => false,
  };
  const initial = createRecipientUnknownAccessReview(belt, facts);
  const refreshed = refreshRecipientUnknownAccessReview(initial, belt, facts);

  assert.deepEqual(refreshed.resolvedToConfirmedRefusal, []);
  assert.deepEqual(refreshed.resolvedToAvailable, []);
  assert.deepEqual(refreshed.stillUnresolved, ["shared"]);
});

test("unknown return values and non-boolean serverPresent results are never treated as success", () => {
  const review = reviewRecipientAvailability(sampleBelt, {
    repoAccess(repo) {
      return repo === "github.com/example/shared-repo" ? "unknown" : "readable";
    },
    serverPresent(server) {
      if (server === "local-unchecked") return /** @type {any} */ ("yes");
      return false;
    },
  });
  const summary = summarizeRecipientUnknownAccess(review);
  assert.equal(summary.counts.unresolvedSkills, 2);
  assert.equal(summary.counts.unresolvedServerChecks, 1);
  assert.equal(summary.counts.confirmedUnavailable, 1);
  assert.equal(summary.counts.remainingSkills, 1);
  assert.equal(summary.counts.remainingServers, 1);
});

test("returning to the ordinary load-rest or cancel screen keeps unanswered choices pending", () => {
  const review = reviewRecipientAvailability(sampleBelt, {
    repoAccess(repo) {
      return repo === "github.com/example/shared-repo" ? "unknown" : "readable";
    },
    serverPresent() {
      return false;
    },
  });

  const invalidAction = readRecipientUnknownAccessAction(
    {
      action: ["wrong-action"],
      reviewId: [review.reviewId],
      next: [RECIPIENT_UNKNOWN_ACCESS_RETURN],
    },
    review,
  );
  assert.equal(invalidAction.status, "refreshed");
  assert.equal(invalidAction.reason, "invalid-action");
  assert.deepEqual(invalidAction.pendingChoices, ["load-rest", "cancel"]);

  const staleReview = readRecipientUnknownAccessAction(
    {
      action: [RECIPIENT_UNKNOWN_ACCESS_ACTION],
      reviewId: ["stale-id"],
      next: [RECIPIENT_UNKNOWN_ACCESS_RETURN],
    },
    review,
  );
  assert.equal(staleReview.status, "refreshed");
  assert.equal(staleReview.reason, "stale-review");
  assert.deepEqual(staleReview.pendingChoices, ["load-rest", "cancel"]);

  const prematureLoad = readRecipientUnknownAccessAction(
    {
      action: [RECIPIENT_UNKNOWN_ACCESS_ACTION],
      reviewId: [review.reviewId],
      next: ["load-rest"],
    },
    review,
  );
  assert.equal(prematureLoad.status, "refreshed");
  assert.equal(prematureLoad.reason, "pending-choice");
  assert.deepEqual(prematureLoad.pendingChoices, ["load-rest", "cancel"]);

  const returned = readRecipientUnknownAccessAction(
    {
      action: [RECIPIENT_UNKNOWN_ACCESS_ACTION],
      reviewId: [review.reviewId],
      next: [RECIPIENT_UNKNOWN_ACCESS_RETURN],
    },
    review,
  );
  assert.equal(returned.status, "returned");
  assert.deepEqual(returned.pendingChoices, ["load-rest", "cancel"]);

  const returnedHtml = renderPage(returned.view);
  assert.ok(returnedHtml.includes("Load remaining items"));
  assert.ok(returnedHtml.includes("Cancel import"));
  assert.ok(returnedHtml.includes("Unanswered choices remain pending."));

  const laterChoice = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["load-rest"],
    },
    returned.review,
  );
  assert.equal(laterChoice.status, "continue");
  assert.deepEqual(
    laterChoice.items.map((item) =>
      item.kind === "skill" ? item.name : item.server,
    ),
    ["public-lint", "addressed-tools"],
  );
});

test("cleans control and bidi characters from rendered labels and never offers load-all when unresolved checks remain", () => {
  const dirtyBelt = {
    name: "dirty\u202ebelt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "bad\u202ename",
        repo: "github.com/example/unknown",
        path: "skills/bad",
        commit: C,
      },
      {
        kind: "tool",
        server: "bad\u202eserver",
        tools: [{ name: "tool\u0007name", fingerprint: FP }],
      },
    ],
  };

  const summary = createRecipientUnknownAccessReview(dirtyBelt, {
    repoAccess() {
      return "unknown";
    },
    serverPresent() {
      throw new Error("no server list");
    },
  });

  assert.deepEqual(summary.pendingChoices, ["cancel"]);
  assert.equal(summary.counts.remainingSkills, 0);
  assert.equal(summary.counts.remainingServers, 0);

  const html = renderPage(recipientUnknownAccessView(summary.review));
  assert.ok(!html.includes("\u202e"));
  assert.ok(!html.includes("\u0007"));
  assert.ok(html.includes("No items would remain if you continued now."));
  assert.ok(html.includes("Pending choices: cancel."));
});
