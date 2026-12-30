import test from "node:test";
import assert from "node:assert/strict";
import { chooseAuthor, sayNotNow } from "../packages/core/src/star-author.ts";

function skill(overrides = {}) {
  return {
    repo: "alice/skills",
    path: "skills/one",
    loads: 1,
    visibility: "public",
    openFlag: false,
    overridden: false,
    ...overrides,
  };
}

function choose(overrides = {}) {
  return chooseAuthor({
    skills: [],
    starred: [],
    notNow: [],
    ownOrganizations: [],
    ...overrides,
  });
}

test("the most-loaded repo wins and returns lower-case owner/name", () => {
  const result = choose({
    skills: [
      skill({ repo: "bob/tools", loads: 5 }),
      skill({ repo: "github.com/Alice/Skills", path: "a", loads: 3 }),
      skill({ repo: "alice/skills", path: "b", loads: 4 }),
    ],
  });
  assert.deepEqual(result, { repo: "alice/skills", loads: 7 });
});

test("ties break in plain code-unit order", () => {
  assert.deepEqual(
    choose({
      skills: [
        skill({ repo: "a_b/one", loads: 3 }),
        skill({ repo: "a-b/one", loads: 3 }),
      ],
    }),
    { repo: "a-b/one", loads: 3 },
  );
  assert.deepEqual(
    choose({
      skills: [
        skill({ repo: "b/one", loads: 2 }),
        skill({ repo: "a/two", loads: 2 }),
      ],
    }),
    { repo: "a/two", loads: 2 },
  );
});

test("not now moves a repo to the back after never-deferred repos", () => {
  const skills = [
    skill({ repo: "alice/skills", loads: 10 }),
    skill({ repo: "bob/tools", loads: 1 }),
  ];
  const first = choose({ skills });
  assert.deepEqual(first, { repo: "alice/skills", loads: 10 });

  const notNow = sayNotNow([], "github.com/Alice/Skills");
  assert.deepEqual(notNow, ["alice/skills"]);

  assert.deepEqual(choose({ skills, notNow }), {
    repo: "bob/tools",
    loads: 1,
  });
});

test("two put-off repos take turns regardless of load counts", () => {
  const skills = [
    skill({ repo: "alice/skills", loads: 100 }),
    skill({ repo: "bob/tools", loads: 1 }),
  ];
  let notNow = [];

  const turn1 = choose({ skills, notNow });
  assert.deepEqual(turn1, { repo: "alice/skills", loads: 100 });
  notNow = sayNotNow(notNow, turn1.repo);
  assert.deepEqual(notNow, ["alice/skills"]);

  const turn2 = choose({ skills, notNow });
  assert.deepEqual(turn2, { repo: "bob/tools", loads: 1 });
  notNow = sayNotNow(notNow, turn2.repo);
  assert.deepEqual(notNow, ["alice/skills", "bob/tools"]);

  // alice was put off longest ago, so she comes next even if bob has more loads
  const reversedLoads = [
    skill({ repo: "alice/skills", loads: 1 }),
    skill({ repo: "bob/tools", loads: 100 }),
  ];
  const turn3 = choose({ skills: reversedLoads, notNow });
  assert.deepEqual(turn3, { repo: "alice/skills", loads: 1 });
  notNow = sayNotNow(notNow, turn3.repo);
  assert.deepEqual(notNow, ["bob/tools", "alice/skills"]);

  const turn4 = choose({ skills: reversedLoads, notNow });
  assert.deepEqual(turn4, { repo: "bob/tools", loads: 100 });
});

test("sayNotNow deduplicates, normalizes, does not mutate, and rejects invalid repos", () => {
  const original = Object.freeze(["github.com/Alice/Skills", "bob/tools"]);
  assert.deepEqual(sayNotNow(original, "ALICE/SKILLS"), [
    "bob/tools",
    "alice/skills",
  ]);
  assert.deepEqual(original, ["github.com/Alice/Skills", "bob/tools"]);

  const withDupes = Object.freeze(["a/one", "b/two", "a/one"]);
  assert.deepEqual(sayNotNow(withDupes, "c/three"), [
    "b/two",
    "a/one",
    "c/three",
  ]);

  for (const invalid of [
    "",
    "alice",
    "alice/",
    "/skills",
    "alice/skills/extra",
    "https://github.com/alice/skills",
    "alice/.",
    "alice/..",
    "alice--org/skills",
    "-alice/skills",
    "alice-/skills",
    "alice/skills\n",
    "a".repeat(40) + "/skills",
  ]) {
    assert.throws(() => sayNotNow([], invalid), TypeError, invalid);
  }
});

test("own organizations are skipped for confirmed and unchecked membership with exact owner match", () => {
  const result = choose({
    skills: [
      skill({ repo: "my-org/confirmed", loads: 50 }),
      skill({ repo: "Unchecked-Org/repo", loads: 40 }),
      skill({ repo: "my-org-other/public", loads: 2 }),
    ],
    ownOrganizations: [
      { login: "MY-ORG", membership: "confirmed" },
      { login: "unchecked-org", membership: "unchecked" },
    ],
  });
  assert.deepEqual(result, { repo: "my-org-other/public", loads: 2 });
});

test("completetech-skills/ct-toolbelts is skipped regardless of prefix or case", () => {
  const result = choose({
    skills: [
      skill({ repo: "github.com/CompleteTech-Skills/ct-toolbelts", loads: 99 }),
      skill({ repo: "completetech-skills/other-repo", loads: 1 }),
    ],
  });
  assert.deepEqual(result, {
    repo: "completetech-skills/other-repo",
    loads: 1,
  });
});

test("private and unknown repos are skipped completely even if other skills are clean or the private skill is flagged", () => {
  const result = choose({
    skills: [
      skill({ repo: "priv/repo", path: "a", loads: 10, visibility: "public" }),
      skill({
        repo: "github.com/PRIV/REPO",
        path: "b",
        loads: 0,
        visibility: "private",
        openFlag: true,
        overridden: true,
      }),
      skill({ repo: "unk/repo", path: "a", loads: 20, visibility: "public" }),
      skill({ repo: "unk/repo", path: "b", loads: 1, visibility: "unknown" }),
      skill({ repo: "pub/repo", path: "a", loads: 2, visibility: "public" }),
    ],
  });
  assert.deepEqual(result, { repo: "pub/repo", loads: 2 });
});

test("flagged and overridden skills do not count while clean skills in the same repo still count", () => {
  const result = choose({
    skills: [
      skill({ repo: "alice/skills", path: "clean", loads: 3 }),
      skill({
        repo: "alice/skills",
        path: "flagged",
        loads: 10,
        openFlag: true,
      }),
      skill({
        repo: "alice/skills",
        path: "overridden",
        loads: 10,
        overridden: true,
      }),
      skill({ repo: "bob/only-flagged", loads: 50, openFlag: true }),
      skill({ repo: "carol/only-overridden", loads: 50, overridden: true }),
      skill({ repo: "dave/tools", loads: 2 }),
    ],
  });
  assert.deepEqual(result, { repo: "alice/skills", loads: 3 });
});

test("all starred or empty gives null", () => {
  assert.equal(choose(), null);
  assert.equal(
    choose({
      skills: [
        skill({ repo: "alice/skills", loads: 5 }),
        skill({ repo: "github.com/Bob/Tools", loads: 3 }),
      ],
      starred: ["github.com/ALICE/SKILLS", "bob/tools"],
    }),
    null,
  );
});

test("invalid repos and invalid load counts are ignored", () => {
  const result = choose({
    skills: [
      skill({ repo: "not-a-repo", loads: 100 }),
      skill({ repo: "alice/skills", loads: 0 }),
      skill({ repo: "alice/skills", loads: -3 }),
      skill({ repo: "alice/skills", loads: 1.5 }),
      skill({ repo: "alice/skills", loads: Number.NaN }),
      skill({ repo: "alice/skills", loads: Number.POSITIVE_INFINITY }),
      skill({
        repo: "alice/skills",
        loads: Number.MAX_SAFE_INTEGER + 1,
      }),
      skill({ repo: "bob/valid", loads: 2 }),
    ],
  });
  assert.deepEqual(result, { repo: "bob/valid", loads: 2 });
});

test("input order of skills, starred, and ownOrganizations does not change the answer and inputs are not mutated", () => {
  const skills = Object.freeze([
    Object.freeze(skill({ repo: "c/repo", loads: 5 })),
    Object.freeze(skill({ repo: "a/repo", loads: 5 })),
    Object.freeze(skill({ repo: "b/repo", loads: 5 })),
    Object.freeze(skill({ repo: "d/repo", loads: 20 })),
    Object.freeze(skill({ repo: "e/repo", loads: 30 })),
  ]);
  const starred = Object.freeze(["d/repo"]);
  const notNow = Object.freeze([]);
  const ownOrganizations = Object.freeze([
    Object.freeze({ login: "e", membership: "confirmed" }),
    Object.freeze({ login: "z", membership: "unchecked" }),
  ]);

  const expected = { repo: "a/repo", loads: 5 };
  assert.deepEqual(
    chooseAuthor({ skills, starred, notNow, ownOrganizations }),
    expected,
  );
  assert.deepEqual(
    chooseAuthor({
      skills: [...skills].reverse(),
      starred: [...starred].reverse(),
      notNow,
      ownOrganizations: [...ownOrganizations].reverse(),
    }),
    expected,
  );
});
