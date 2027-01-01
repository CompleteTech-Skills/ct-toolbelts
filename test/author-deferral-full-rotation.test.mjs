import test from "node:test";
import assert from "node:assert/strict";
import { chooseAuthorFromHistory } from "../packages/core/src/author-load-history.ts";
import { sayNotNow } from "../packages/core/src/star-author.ts";

const TIME = "2026-12-30T12:00:00.000Z";

function historyFor(repoFolders) {
  const history = [];
  const metadata = [];

  for (const [repo, folders] of Object.entries(repoFolders)) {
    for (const [path, loads] of Object.entries(folders)) {
      const normalizedRepo = repo.toLowerCase();
      const id = `skill:${normalizedRepo}:${path}`;
      const originRepo = repo.startsWith("github.com/")
        ? repo
        : `github.com/${repo}`;
      const events = Array.from({ length: loads }, (_, index) => ({
        type: "load",
        item: { kind: "skill", id },
        cause: "user",
        time: TIME,
        round: index + 1,
      }));
      history.push({
        events,
        origins: { [id]: { repo: originRepo, path } },
      });
      metadata.push({
        repo: repo.toUpperCase(),
        path,
        visibility: "public",
        openFlag: false,
        overridden: false,
      });
    }
  }

  return { history, metadata };
}

function choose(data, starred, notNow) {
  return chooseAuthorFromHistory({
    ...data,
    starred,
    notNow,
    ownOrganizations: [],
  });
}

test("author deferrals rotate fully across folders and refreshed usage totals", () => {
  const initial = historyFor({
    "github.com/Alice/skills": { "skills/one": 2, "skills/two": 3 },
    "bob/tools": { "skills/one": 4, "skills/two": 1 },
    "carol/labs": { "skills/one": 2, "skills/two": 1 },
    "dave/work": { "skills/one": 1, "skills/two": 1 },
  });
  const starred = [];
  let notNow = [];

  // Alice and Bob tie at five aggregate loads; code-unit repo order picks Alice.
  const first = choose(initial, starred, notNow);
  assert.deepEqual(first, { repo: "alice/skills", loads: 5 });
  notNow = sayNotNow(notNow, first.repo);

  const second = choose(initial, starred, notNow);
  assert.deepEqual(second, { repo: "bob/tools", loads: 5 });
  notNow = sayNotNow(notNow, second.repo);

  const third = choose(initial, starred, notNow);
  assert.deepEqual(third, { repo: "carol/labs", loads: 3 });
  notNow = sayNotNow(notNow, third.repo);

  const fourth = choose(initial, starred, notNow);
  assert.deepEqual(fourth, { repo: "dave/work", loads: 2 });
  notNow = sayNotNow(notNow, fourth.repo);
  assert.deepEqual(notNow, [
    "alice/skills",
    "bob/tools",
    "carol/labs",
    "dave/work",
  ]);

  // Once all eligible repos have been deferred, the queue returns to its head.
  const wrappedHead = choose(initial, starred, notNow);
  assert.deepEqual(wrappedHead, { repo: "alice/skills", loads: 5 });
  notNow = sayNotNow(notNow, wrappedHead.repo);
  assert.deepEqual(notNow, [
    "bob/tools",
    "carol/labs",
    "dave/work",
    "alice/skills",
  ]);
  assert.deepEqual(choose(initial, starred, notNow), {
    repo: "bob/tools",
    loads: 5,
  });

  // Refresh usage, add an eligible repo, and star the previously deferred head.
  const refreshed = historyFor({
    "github.com/Alice/skills": { "skills/one": 1, "skills/two": 1 },
    "bob/tools": { "skills/one": 1, "skills/two": 1 },
    "carol/labs": { "skills/one": 5, "skills/two": 2 },
    "dave/work": { "skills/one": 1, "skills/two": 1 },
    "erin/new": { "skills/one": 1, "skills/two": 1 },
  });
  starred.push("github.com/ALICE/SKILLS");

  // Fresh Erin takes precedence even though deferred usage totals changed.
  const fresh = choose(refreshed, starred, notNow);
  assert.deepEqual(fresh, { repo: "erin/new", loads: 2 });
  notNow = sayNotNow(notNow, fresh.repo);

  const refreshedSecond = choose(refreshed, starred, notNow);
  assert.deepEqual(refreshedSecond, { repo: "bob/tools", loads: 2 });
  notNow = sayNotNow(notNow, refreshedSecond.repo);

  const refreshedThird = choose(refreshed, starred, notNow);
  assert.deepEqual(refreshedThird, { repo: "carol/labs", loads: 7 });
  notNow = sayNotNow(notNow, refreshedThird.repo);

  const refreshedFourth = choose(refreshed, starred, notNow);
  assert.deepEqual(refreshedFourth, { repo: "dave/work", loads: 2 });
  notNow = sayNotNow(notNow, refreshedFourth.repo);

  const refreshedFifth = choose(refreshed, starred, notNow);
  assert.deepEqual(refreshedFifth, { repo: "erin/new", loads: 2 });
  notNow = sayNotNow(notNow, refreshedFifth.repo);

  // All remaining eligible repos have now received Not now again; Alice is starred.
  const secondRotationHead = choose(refreshed, starred, notNow);
  assert.deepEqual(secondRotationHead, { repo: "bob/tools", loads: 2 });
  notNow = sayNotNow(notNow, secondRotationHead.repo);
  assert.deepEqual(choose(refreshed, starred, notNow), {
    repo: "carol/labs",
    loads: 7,
  });

  assert.equal(
    choose(
      refreshed,
      ["alice/skills", "bob/tools", "carol/labs", "dave/work", "erin/new"],
      notNow,
    ),
    null,
  );
});
