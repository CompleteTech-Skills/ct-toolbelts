import test from "node:test";
import assert from "node:assert/strict";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";

const COMMIT_ALPHA = "1111111111111111111111111111111111111111";
const COMMIT_BETA = "2222222222222222222222222222222222222222";
const COMMIT_OPEN = "3333333333333333333333333333333333333333";
const FP_1 =
  "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const FP_2 =
  "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const FP_3 =
  "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";

function sameNameSkillsBelt() {
  return {
    name: "duplicate-name-belt",
    version: "1.2.0",
    items: [
      {
        kind: "skill",
        name: "lint-check",
        repo: "github.com/example-org/private-skills",
        path: "skills/frontend/lint-check",
        commit: COMMIT_ALPHA,
      },
      {
        kind: "skill",
        name: "lint-check",
        repo: "github.com/example-org/private-skills",
        path: "skills/backend/lint-check",
        commit: COMMIT_BETA,
      },
      {
        kind: "tool",
        server: "local-runner",
        tools: [
          { name: "run_unit", fingerprint: FP_1 },
          { name: "run_lint", fingerprint: FP_2 },
        ],
      },
      {
        kind: "skill",
        name: "release-notes",
        repo: "github.com/example-org/public-skills",
        path: "skills/release-notes",
        commit: COMMIT_OPEN,
      },
      {
        kind: "tool",
        server: "remote-docs",
        package: "npm:@example-org/remote-docs@1.0.0",
        tools: [{ name: "fetch_docs", fingerprint: FP_3 }],
      },
    ],
  };
}

function syntheticFacts() {
  const repoCalls = [];
  const serverCalls = [];
  return {
    repoCalls,
    serverCalls,
    repoAccess(repo) {
      repoCalls.push(repo);
      if (repo === "github.com/example-org/public-skills") return "readable";
      if (repo === "github.com/example-org/private-skills") return "no-access";
      return "unknown";
    },
    serverPresent(server) {
      serverCalls.push(server);
      return false;
    },
  };
}

function offeredChoices(html) {
  return [...html.matchAll(/name="choice" value="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

function extractUnavailableItems(html) {
  const sectionMatch = html.match(
    /<section><h3>Unavailable items \([^)]+\)<\/h3><ul>([\s\S]*?)<\/ul><\/section>/,
  );
  assert.ok(sectionMatch, "expected unavailable items section");
  const listHtml = sectionMatch[1];
  const entries = [];
  let depth = 0;
  let start = -1;
  const tagPattern = /<\/?ul>|<\/?li>/g;
  for (const match of listHtml.matchAll(tagPattern)) {
    const token = match[0];
    if (token === "<ul>") {
      depth += 1;
    } else if (token === "</ul>") {
      depth -= 1;
    } else if (token === "<li>" && depth === 0) {
      start = match.index;
    } else if (token === "</li>" && depth === 0 && start !== -1) {
      entries.push(listHtml.slice(start, match.index + token.length));
      start = -1;
    }
  }
  return entries;
}

test("distinguishes same-name unavailable skills by repository, folder, and commit while grouping server tools", () => {
  const belt = sameNameSkillsBelt();
  const facts = syntheticFacts();
  const review = reviewRecipientAvailability(belt, facts);

  assert.equal(review.availability.unavailable.length, 3);
  assert.equal(review.availability.available.length, 2);
  assert.deepEqual(review.availability.choices, ["load-rest", "cancel"]);

  const view = recipientChoiceView(review);
  const html = renderPage(view);
  const update = renderUpdate(view);
  const entries = extractUnavailableItems(html);

  assert.equal(entries.length, 3);

  // First unavailable skill entry
  assert.ok(entries[0].includes("<strong>lint-check</strong>"));
  assert.ok(
    entries[0].includes("<dt>Reason</dt><dd>Repository not accessible</dd>"),
  );
  assert.ok(
    entries[0].includes(
      "<dt>Repository</dt><dd>github.com/example-org/private-skills</dd>",
    ),
  );
  assert.ok(
    entries[0].includes("<dt>Path</dt><dd>skills/frontend/lint-check</dd>"),
  );
  assert.ok(entries[0].includes(`<dt>Commit</dt><dd>${COMMIT_ALPHA}</dd>`));
  assert.ok(!entries[0].includes("skills/backend/lint-check"));
  assert.ok(!entries[0].includes(COMMIT_BETA));

  // Second unavailable skill entry
  assert.ok(entries[1].includes("<strong>lint-check</strong>"));
  assert.ok(
    entries[1].includes("<dt>Reason</dt><dd>Repository not accessible</dd>"),
  );
  assert.ok(
    entries[1].includes(
      "<dt>Repository</dt><dd>github.com/example-org/private-skills</dd>",
    ),
  );
  assert.ok(
    entries[1].includes("<dt>Path</dt><dd>skills/backend/lint-check</dd>"),
  );
  assert.ok(entries[1].includes(`<dt>Commit</dt><dd>${COMMIT_BETA}</dd>`));
  assert.ok(!entries[1].includes("skills/frontend/lint-check"));
  assert.ok(!entries[1].includes(COMMIT_ALPHA));

  // Absent local server keeps affected tools grouped and has no skill fields
  assert.ok(entries[2].includes("<strong>local-runner</strong>"));
  assert.ok(
    entries[2].includes(
      "<dt>Affected tools</dt><dd><ul><li>run_unit</li><li>run_lint</li></ul></dd>",
    ),
  );
  assert.ok(!entries[2].includes("<dt>Repository</dt>"));
  assert.ok(!entries[2].includes("<dt>Path</dt>"));
  assert.ok(!entries[2].includes("<dt>Commit</dt>"));

  // Remainder is shown separately
  assert.ok(
    html.includes("Items that remain (1 skill and 1 tool in 1 server group)"),
  );
  assert.ok(html.includes("release-notes"));
  assert.ok(html.includes("skills/release-notes"));
  assert.ok(html.includes("remote-docs"));
  assert.ok(html.includes("fetch_docs"));

  // Only offered choices appear
  assert.deepEqual(offeredChoices(html), ["load-rest", "cancel"]);
  assert.equal(update.title, "Check item availability");
  assert.match(
    update.announcement ?? "",
    /Unavailable: 2 skills and 2 tools in 1 server group; remaining: 1 skill and 1 tool in 1 server group/,
  );

  // load-rest returns only the available remainder
  const loadRest = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["load-rest"],
    },
    review,
  );
  assert.equal(loadRest.status, "continue");
  assert.equal(loadRest.choice, "load-rest");
  assert.equal(loadRest.reviewId, review.reviewId);
  assert.deepEqual(loadRest.items, [belt.items[3], belt.items[4]]);

  // cancel returns no items
  const cancelled = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["cancel"],
    },
    review,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);

  // Unoffered choice is refused with no items
  const refused = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["load-all"],
    },
    review,
  );
  assert.equal(refused.status, "needs-choice");
  assert.equal(refused.reason, "invalid-choice");
  assert.deepEqual(refused.items, []);
});

test("escapes and cleans plain-text repository, folder, and commit details for unavailable skills", () => {
  const skill = Object.freeze({
    kind: "skill",
    name: "shared-skill",
    repo: "github.com/org/repo\u202e<script>alert(1)</script>",
    path: "skills/a&b/<folder>",
    commit: `${COMMIT_ALPHA}\u200e<b>x</b>`,
  });
  const belt = Object.freeze({
    name: "unsafe-details-belt",
    version: "1.0.0",
    items: Object.freeze([skill]),
  });
  const before = JSON.stringify(belt);

  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "unknown",
    serverPresent: () => false,
  });
  const html = renderPage(recipientChoiceView(review));

  assert.equal(JSON.stringify(belt), before);
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<b>x</b>"));
  assert.ok(!html.includes("\u202e"));
  assert.ok(!html.includes("\u200e"));
  assert.ok(
    html.includes(
      "<dt>Repository</dt><dd>github.com/org/repo&lt;script&gt;alert(1)&lt;/script&gt;</dd>",
    ),
  );
  assert.ok(
    html.includes("<dt>Path</dt><dd>skills/a&amp;b/&lt;folder&gt;</dd>"),
  );
  assert.ok(
    html.includes(
      `<dt>Commit</dt><dd>${COMMIT_ALPHA}&lt;b&gt;x&lt;/b&gt;</dd>`,
    ),
  );
});

test("review binding changes when an unavailable skill folder or commit changes", () => {
  const baseBelt = {
    name: "binding-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "lint-check",
        repo: "github.com/example-org/private-skills",
        path: "skills/frontend/lint-check",
        commit: COMMIT_ALPHA,
      },
    ],
  };
  const movedFolderBelt = {
    ...baseBelt,
    items: [{ ...baseBelt.items[0], path: "skills/backend/lint-check" }],
  };
  const changedCommitBelt = {
    ...baseBelt,
    items: [{ ...baseBelt.items[0], commit: COMMIT_BETA }],
  };
  const facts = {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  };

  const baseReview = reviewRecipientAvailability(baseBelt, facts);
  const movedReview = reviewRecipientAvailability(movedFolderBelt, facts);
  const commitReview = reviewRecipientAvailability(changedCommitBelt, facts);

  assert.notEqual(baseReview.reviewId, movedReview.reviewId);
  assert.notEqual(baseReview.reviewId, commitReview.reviewId);

  const stale = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [baseReview.reviewId],
      choice: ["cancel"],
    },
    movedReview,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);
});
