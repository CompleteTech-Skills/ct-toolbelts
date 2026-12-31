import test from "node:test";
import assert from "node:assert/strict";
import { chooseAuthorFromHistory } from "../packages/core/src/author-load-history.ts";

const TIME = "2026-12-30T12:00:00.000Z";

function command(loads) {
  const events = [];
  const origins = {};
  for (const { id, repo, path, count = 1 } of loads) {
    for (let index = 0; index < count; index += 1) {
      events.push({
        type: "load",
        item: { kind: "skill", id },
        cause: "user",
        time: TIME,
        round: 1,
      });
      origins[id] = { repo, path };
    }
  }
  return { events, origins };
}

function metadata(repo, path, extra = {}) {
  return {
    repo,
    path,
    visibility: "public",
    openFlag: false,
    overridden: false,
    ...extra,
  };
}

function choose(history, entries, notNow = []) {
  return chooseAuthorFromHistory({
    history,
    metadata: entries,
    starred: ["github.com/STARRED/skills"],
    notNow,
    ownOrganizations: [],
  });
}

function assertChoice(actual, repo, loads) {
  assert.deepEqual(actual, { repo, loads });
}

test("ties aggregate across folders and commands, use canonical names, defer, and exhaust", () => {
  const alphaOne = metadata("alpha/toolbelt-skills", "skills/docs");
  const alphaTwo = metadata("github.com/ALPHA/toolbelt-skills", "skills/lint");
  const beta = metadata("beta/skills", "skills/repeated");
  const starred = metadata("starred/skills", "skills/most-loaded");

  const firstCommand = command([
    {
      id: "alpha-docs",
      repo: "github.com/ALPHA/toolbelt-skills",
      path: "skills/docs",
      count: 2,
    },
    {
      id: "beta-repeat",
      repo: "BETA/skills",
      path: "skills/repeated",
      count: 2,
    },
    {
      id: "starred",
      repo: "starred/skills",
      path: "skills/most-loaded",
      count: 4,
    },
  ]);
  const secondCommand = command([
    {
      id: "beta-repeat",
      repo: "github.com/beta/skills",
      path: "skills/repeated",
    },
    { id: "alpha-lint", repo: "alpha/toolbelt-skills", path: "skills/lint" },
    {
      id: "starred",
      repo: "github.com/starred/skills",
      path: "skills/most-loaded",
      count: 3,
    },
  ]);
  const history = [firstCommand, secondCommand];
  const entries = [alphaOne, alphaTwo, beta, starred];

  // alpha totals 3 across two folders; beta totals 3 on one skill. The
  // starred candidate has 7 loads but is ineligible. Fresh ties pick alpha.
  assertChoice(choose(history, entries), "alpha/toolbelt-skills", 3);

  // Reordering both command and metadata inputs leaves totals and tie order
  // unchanged, and github.com prefixes and case resolve to the same repos.
  assertChoice(
    choose([...history].reverse(), [...entries].reverse()),
    "alpha/toolbelt-skills",
    3,
  );

  // Deferring alpha moves the choice to beta at its existing total of 3.
  assertChoice(
    choose(history, entries, ["GITHUB.COM/alpha/toolbelt-skills"]),
    "beta/skills",
    3,
  );

  // Add another beta load in a new command. Beta now wins with 4 even though
  // alpha is still eligible and has 3.
  history.push(
    command([
      { id: "beta-repeat", repo: "Beta/skills", path: "skills/repeated" },
    ]),
  );
  assertChoice(
    choose(history, entries, ["GITHUB.COM/alpha/toolbelt-skills"]),
    "beta/skills",
    4,
  );

  // Defer the current choice too. With every eligible name deferred, the
  // selector falls back to the first eligible repo in deferral order.
  assertChoice(
    choose(history, entries, [
      "github.com/beta/skills",
      "alpha/toolbelt-skills",
    ]),
    "beta/skills",
    4,
  );
});
