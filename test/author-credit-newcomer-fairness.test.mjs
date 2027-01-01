import test from "node:test";
import assert from "node:assert/strict";
import { chooseAuthor, sayNotNow } from "../packages/core/src/star-author.ts";

function skill(repo, loads, overrides = {}) {
  return {
    repo,
    path: "skills/main",
    loads,
    visibility: "public",
    openFlag: false,
    overridden: false,
    ...overrides,
  };
}

function choose(skills, notNow) {
  return chooseAuthor({
    skills,
    starred: [],
    notNow,
    ownOrganizations: [],
  });
}

function deferAll(skills) {
  let notNow = [];
  for (let index = 0; index < skills.length; index += 1) {
    const choice = choose(skills, notNow);
    assert.ok(choice);
    notNow = sayNotNow(notNow, choice.repo);
  }
  return notNow;
}

test("new authors get a first turn, then join the back of a deferred queue", () => {
  const waiting = [
    skill("alice/skills", 9),
    skill("bob/tools", 6),
    skill("carol/labs", 3),
  ];
  let notNow = deferAll(waiting);
  assert.deepEqual(notNow, ["alice/skills", "bob/tools", "carol/labs"]);

  const withNewcomer = [...waiting, skill("dana/new", 1)];
  const firstChance = choose(withNewcomer, notNow);
  assert.deepEqual(firstChance, { repo: "dana/new", loads: 1 });
  notNow = sayNotNow(notNow, firstChance.repo);
  assert.deepEqual(notNow, [
    "alice/skills",
    "bob/tools",
    "carol/labs",
    "dana/new",
  ]);
  assert.deepEqual(choose(withNewcomer, notNow), {
    repo: "alice/skills",
    loads: 9,
  });
});

test("multiple newcomers are popularity ordered and ineligible load is ignored", () => {
  const waiting = [skill("alice/skills", 8), skill("bob/tools", 5)];
  let notNow = deferAll(waiting);
  const skills = [
    ...waiting,
    skill("dana/popular", 4),
    skill("erin/new", 2),
    skill("frank/flagged", 1000, { openFlag: true }),
  ];

  const popular = choose(skills, notNow);
  assert.deepEqual(popular, { repo: "dana/popular", loads: 4 });
  notNow = sayNotNow(notNow, popular.repo);
  const otherNewcomer = choose(skills, notNow);
  assert.deepEqual(otherNewcomer, { repo: "erin/new", loads: 2 });
  notNow = sayNotNow(notNow, otherNewcomer.repo);
  assert.deepEqual(notNow, [
    "alice/skills",
    "bob/tools",
    "dana/popular",
    "erin/new",
  ]);
  assert.deepEqual(choose(skills, notNow), {
    repo: "alice/skills",
    loads: 8,
  });
});

test("refreshed loads and a serialized queue preserve waiting order", () => {
  const original = [
    skill("alice/skills", 7),
    skill("bob/tools", 4),
    skill("carol/labs", 2),
  ];
  let notNow = deferAll(original);
  const withNewcomer = [...original, skill("dana/new", 1)];
  const newcomer = choose(withNewcomer, notNow);
  assert.deepEqual(newcomer, { repo: "dana/new", loads: 1 });
  notNow = sayNotNow(notNow, newcomer.repo);

  const refreshed = [
    skill("alice/skills", 70),
    skill("bob/tools", 40),
    skill("carol/labs", 20),
    skill("dana/new", 10),
  ];
  const restored = JSON.parse(JSON.stringify(notNow));
  assert.deepEqual(restored, notNow);
  assert.deepEqual(choose(refreshed, restored), {
    repo: "alice/skills",
    loads: 70,
  });

  const bumped = sayNotNow(restored, "github.com/ALICE/SKILLS");
  assert.deepEqual(bumped, [
    "bob/tools",
    "carol/labs",
    "dana/new",
    "alice/skills",
  ]);
  assert.deepEqual(choose(refreshed, bumped), {
    repo: "bob/tools",
    loads: 40,
  });

  const ineligible = refreshed.map((entry) => ({
    ...entry,
    openFlag: true,
  }));
  assert.equal(choose(ineligible, bumped), null);
});
