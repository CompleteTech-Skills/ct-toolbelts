import assert from "node:assert/strict";
import test from "node:test";
import { chooseAuthor } from "../packages/core/src/star-author.ts";

const max = Number.MAX_SAFE_INTEGER;

function skill(repo, path, loads, overrides = {}) {
  return {
    repo,
    path,
    loads,
    visibility: "public",
    openFlag: false,
    overridden: false,
    ...overrides,
  };
}

function choose(skills, notNow = []) {
  return chooseAuthor({ skills, notNow, starred: [], ownOrganizations: [] });
}

test("a winning total at the safe limit is still a number", () => {
  const skills = [
    skill("a/tools", "one", max - 1),
    skill("github.com/B/Tools", "one", max - 2),
    skill("b/tools", "two", 2),
  ];
  assert.deepEqual(choose(skills), { repo: "b/tools", loads: max });
});

test("a one-load lead above the safe limit wins in either input order", () => {
  // Both totals round to 2 ** 53 as numbers, which would favor a/tools.
  const skills = [
    skill("a/tools", "one", max),
    skill("a/tools", "two", 1),
    skill("b/tools", "one", max),
    skill("github.com/B/Tools", "two", 2),
  ];
  for (const history of [skills, skills.toReversed()]) {
    assert.throws(() => choose(history), {
      name: "TypeError",
      message: /b\/tools.*out of range.*9007199254740993/,
    });
  }
});

test("an oversized total matters only when its deferred turn arrives", () => {
  const skills = [
    skill("a/tools", "one", max),
    skill("a/tools", "two", 1),
    skill("b/tools", "one", 3),
  ];
  const safe = { repo: "b/tools", loads: 3 };
  assert.deepEqual(choose(skills, ["a/tools"]), safe);
  assert.deepEqual(choose(skills, ["b/tools", "a/tools"]), safe);
  assert.throws(() => choose(skills, ["a/tools", "b/tools"]), {
    name: "TypeError",
    message: /a\/tools.*out of range.*9007199254740992/,
  });
});

test("excluded folders cannot inflate a winner or trigger an overflow", () => {
  const skills = [
    skill("a/tools", "clean", 4),
    skill("a/tools", "flagged", max, { openFlag: true }),
    skill("a/tools", "override", max, { overridden: true }),
    skill("a/tools", "invalid", max + 1),
    skill("b/tools", "one", max),
    skill("b/tools", "two", 2),
    skill("b/tools", "hidden", 1, { visibility: "private" }),
  ];
  assert.deepEqual(choose(skills), { repo: "a/tools", loads: 4 });
});
