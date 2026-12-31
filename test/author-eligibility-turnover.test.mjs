import test from "node:test";
import assert from "node:assert/strict";
import { chooseAuthor, sayNotNow } from "../packages/core/src/star-author.ts";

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

function choose(
  skills,
  { starred = [], notNow = [], ownOrganizations = [] } = {},
) {
  return chooseAuthor({ skills, starred, notNow, ownOrganizations });
}

test("author eligibility is reconsidered on every reminder turn", () => {
  let notNow = [];
  const ownOrganizations = [];

  // Multiple folders share one author. Excluded folders never add weight.
  const turn1Skills = [
    skill("github.com/Alice/Skills", "skills/one", 3),
    skill("alice/skills", "skills/two", 4),
    skill("alice/skills", "skills/flagged", 90, { openFlag: true }),
    skill("bob/tools", "skills/main", 7),
    skill("bob/tools", "skills/overridden", 80, { overridden: true }),
    skill("carol/kit", "skills/main", 7),
  ];
  const turn1 = choose(turn1Skills, { notNow, ownOrganizations });
  // Normalized repository names tie at seven loads; plain code-unit order wins.
  assert.deepEqual(turn1, { repo: "alice/skills", loads: 7 });
  notNow = sayNotNow(notNow, "GITHUB.COM/ALICE/SKILLS");
  assert.deepEqual(notNow, ["alice/skills"]);

  // The star and ownership facts changed. The deferred author is no longer
  // eligible, and the refreshed totals select bob without counting exclusions.
  const turn2Skills = [
    skill("alice/skills", "skills/one", 3),
    skill("alice/skills", "skills/two", 4),
    skill("alice/skills", "skills/flagged", 90, { openFlag: true }),
    skill("github.com/BOB/TOOLS", "skills/main", 2),
    skill("bob/tools", "skills/overridden", 80, { overridden: true }),
    skill("carol/kit", "skills/main", 2),
  ];
  const turn2 = choose(turn2Skills, {
    starred: ["github.com/ALICE/SKILLS"],
    notNow,
    ownOrganizations: [{ login: "carol", membership: "confirmed" }],
  });
  assert.deepEqual(turn2, { repo: "bob/tools", loads: 2 });
  notNow = sayNotNow(notNow, turn2.repo);
  assert.deepEqual(notNow, ["alice/skills", "bob/tools"]);

  // Bob became private and carol is no longer owned. With alpha unstarred,
  // its prior deferral does not block the fresh eligible carol repository.
  const turn3 = choose(
    [
      skill("alice/skills", "skills/one", 1),
      skill("alice/skills", "skills/two", 1),
      skill("bob/tools", "skills/main", 100, { visibility: "private" }),
      skill("carol/kit", "skills/main", 2),
    ],
    { notNow, ownOrganizations: [] },
  );
  assert.deepEqual(turn3, { repo: "carol/kit", loads: 2 });
  notNow = sayNotNow(notNow, "CAROL/KIT");

  // Every repository is now excluded by current facts, even though the load
  // history still contains them all.
  const noEligibleAuthor = choose(
    [
      skill("alice/skills", "skills/one", 1, { visibility: "unknown" }),
      skill("alice/skills", "skills/two", 1),
      skill("bob/tools", "skills/main", 100, { visibility: "private" }),
      skill("carol/kit", "skills/main", 2),
    ],
    {
      starred: ["alice/skills", "carol/kit"],
      notNow,
      ownOrganizations: [],
    },
  );
  assert.equal(noEligibleAuthor, null);

  // A later turn with fresh facts makes bob eligible again. Repeating a
  // deferral with different casing/prefix moves one normalized repo entry.
  const turn5 = choose(
    [
      skill("alice/skills", "skills/one", 1, { visibility: "private" }),
      skill("bob/tools", "skills/main", 3),
      skill("carol/kit", "skills/main", 2),
    ],
    {
      starred: ["carol/kit"],
      notNow,
      ownOrganizations: [],
    },
  );
  assert.deepEqual(turn5, { repo: "bob/tools", loads: 3 });
  const deferredAgain = sayNotNow(notNow, "github.com/BOB/TOOLS");
  assert.deepEqual(deferredAgain, ["alice/skills", "carol/kit", "bob/tools"]);
  assert.equal(deferredAgain.filter((repo) => repo === "bob/tools").length, 1);
});
