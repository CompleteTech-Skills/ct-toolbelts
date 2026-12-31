import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { selectSearchResult } from "../packages/picker/src/search-result-selection.ts";

function makeListing(id, name, providerOwner, repoName) {
  const repo = `github.com/${providerOwner}/${repoName}`;
  return {
    id,
    name,
    foundOn: ["skills.sh"],
    origin: { repo, path: `skills/${repoName}` },
    listings: [
      {
        source: "skills.sh",
        name,
        listingUrl: `https://skills.sh/${providerOwner}/${repoName}`,
        description: `Fixture description for ${name}.`,
        repo,
        path: `skills/${repoName}`,
        scores: [{ label: "Installs", value: 10 }],
      },
    ],
  };
}

function makeBeltMatch(id, name, provider = "Local Team") {
  return {
    candidate: {
      source: "saved",
      entry: {
        id,
        name,
        description: `Fixture belt ${name}.`,
        kind: { value: "belt", origin: "stated" },
        tasks: {
          value: [{ verb: "check", object: "fixtures" }],
          origin: "stated",
        },
        provider: { value: provider, origin: "stated" },
        sources: { value: ["saved-belts"], origin: "stated" },
        private: false,
        mayBeSaved: true,
      },
    },
    score: 1,
    matchedTasks: ["check fixtures"],
  };
}

function makeSkillRow(id, name, provider) {
  return {
    id,
    kind: "skill",
    name,
    description: `Fixture description for ${name}.`,
    provider,
    sources: ["skills.sh"],
    trust: "Trust not known",
    scores: [{ source: "skills.sh", label: "Installs", value: 10 }],
  };
}

function makeBeltRow(id, name, provider = "Local Team") {
  return {
    id,
    kind: "belt",
    name,
    description: `Fixture belt ${name}.`,
    provider,
    sources: ["saved-belts"],
    trust: "Trust not known",
    scores: [],
  };
}

function makeSnapshot({ rows, skills = [], belts = [] }) {
  return {
    text: "fixture query",
    rows,
    skipped: [],
    state: { state: "results", text: "fixture query", rows, skipped: [] },
    view: {
      title: "Search skills, tools and belts",
      body: [],
      announcement: null,
    },
    skillsById: new Map(skills.map((skill) => [skill.id, skill])),
    beltsById: new Map(belts.map((belt) => [belt.candidate.entry.id, belt])),
  };
}

function makeCallbacks() {
  const calls = { resolve: 0, preview: 0, lastTarget: null };
  return {
    calls,
    resolveItems: (target) => {
      calls.resolve += 1;
      calls.lastTarget = target;
      const items =
        target.kind === "belt"
          ? [
              {
                id: `${target.id}-item`,
                kind: "skill",
                name: target.row.name,
                provider: target.row.provider,
                trust: "Trust not known",
                tokens: 100,
              },
            ]
          : target.rows.map((row) => ({
              id: row.id,
              kind: "skill",
              name: row.name,
              provider: row.provider,
              trust: "Trust not known",
              tokens: 100,
            }));
      return {
        ok: true,
        value: {
          name: target.kind === "belt" ? target.row.name : "Selected items",
          items,
        },
      };
    },
    previewScore: (request) => {
      calls.preview += 1;
      return {
        score: calculateLoadScore({
          items: request.items.map((item) => ({
            kind: item.kind,
            tokens: item.tokens ?? 0,
            loaded: true,
          })),
          totalContext: 10000,
        }),
        estimate: true,
        personPresent: true,
      };
    },
  };
}

test("rejects two skills sharing the same ID from different providers without resolving or previewing", async () => {
  const listingB = makeListing(
    "dup-skill",
    "Link check",
    "org-b",
    "link-check",
  );
  const snapshot = makeSnapshot({
    rows: [
      makeSkillRow("dup-skill", "Link check", "org-a"),
      makeSkillRow("dup-skill", "Link check", "org-b"),
    ],
    skills: [listingB],
  });

  const { calls, resolveItems, previewScore } = makeCallbacks();
  const outcome = await selectSearchResult({
    requestId: "req-dup-skills",
    values: { action: ["pick-items"], item: ["dup-skill"] },
    snapshot,
    resolveItems,
    previewScore,
  });

  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /ambiguous/i);
  assert.match(outcome.message, /search again/i);
  assert.equal(calls.resolve, 0);
  assert.equal(calls.preview, 0);
});

test("rejects a belt and skill sharing the same ID for both view-belt and pick-items", async () => {
  const skill = makeListing("shared-id", "Shared item", "org-a", "shared-item");
  const belt = makeBeltMatch("shared-id", "Shared belt");

  for (const order of ["belt-first", "skill-first"]) {
    const beltRow = makeBeltRow("shared-id", "Shared belt");
    const skillRow = makeSkillRow("shared-id", "Shared item", "org-a");
    const snapshot = makeSnapshot({
      rows: order === "belt-first" ? [beltRow, skillRow] : [skillRow, beltRow],
      skills: [skill],
      belts: [belt],
    });

    for (const values of [
      { action: ["view-belt"], belt: ["shared-id"] },
      { action: ["pick-items"], item: ["shared-id"] },
    ]) {
      const { calls, resolveItems, previewScore } = makeCallbacks();
      const outcome = await selectSearchResult({
        requestId: `req-shared-${order}`,
        values,
        snapshot,
        resolveItems,
        previewScore,
      });

      assert.equal(outcome.ok, false);
      assert.match(outcome.message, /ambiguous/i);
      assert.match(outcome.message, /search again/i);
      assert.equal(calls.resolve, 0);
      assert.equal(calls.preview, 0);
    }
  }
});

test("rejects a mixed selection containing one ambiguous ID without resolving or previewing", async () => {
  const unique = makeListing("unique-skill", "Unique skill", "org-u", "unique");
  const dup = makeListing("dup-skill", "Dup skill", "org-b", "dup");
  const snapshot = makeSnapshot({
    rows: [
      makeSkillRow("unique-skill", "Unique skill", "org-u"),
      makeSkillRow("dup-skill", "Dup skill", "org-a"),
      makeSkillRow("dup-skill", "Dup skill", "org-b"),
    ],
    skills: [unique, dup],
  });

  const { calls, resolveItems, previewScore } = makeCallbacks();
  const outcome = await selectSearchResult({
    requestId: "req-mixed",
    values: { action: ["pick-items"], item: ["unique-skill", "dup-skill"] },
    snapshot,
    resolveItems,
    previewScore,
  });

  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /ambiguous/i);
  assert.match(outcome.message, /search again/i);
  assert.equal(calls.resolve, 0);
  assert.equal(calls.preview, 0);
});

test("allows selecting distinct IDs that share identical display names", async () => {
  const skillA = makeListing("skill-a", "Link check", "org-a", "link-check-a");
  const skillB = makeListing("skill-b", "Link check", "org-b", "link-check-b");
  const snapshot = makeSnapshot({
    rows: [
      makeSkillRow("skill-a", "Link check", "org-a"),
      makeSkillRow("skill-b", "Link check", "org-b"),
    ],
    skills: [skillA, skillB],
  });

  const { calls, resolveItems, previewScore } = makeCallbacks();
  const outcome = await selectSearchResult({
    requestId: "req-same-name",
    values: { action: ["pick-items"], item: ["skill-a"] },
    snapshot,
    resolveItems,
    previewScore,
  });

  assert.equal(outcome.ok, true);
  assert.equal(calls.resolve, 1);
  assert.equal(calls.preview, 1);
  assert.equal(outcome.target.kind, "items");
  assert.deepEqual(outcome.target.ids, ["skill-a"]);
});

test("allows selecting unrelated unique skill and belt rows even when another ID is ambiguous", async () => {
  const uniqueSkill = makeListing("unique-skill", "Unique skill", "org-u", "u");
  const uniqueBelt = makeBeltMatch("unique-belt", "Unique belt");
  const dupSkill = makeListing("dup-id", "Dup skill", "org-b", "dup");
  const snapshot = makeSnapshot({
    rows: [
      makeSkillRow("dup-id", "Dup skill", "org-a"),
      makeSkillRow("dup-id", "Dup skill", "org-b"),
      makeSkillRow("unique-skill", "Unique skill", "org-u"),
      makeBeltRow("unique-belt", "Unique belt"),
    ],
    skills: [uniqueSkill, dupSkill],
    belts: [uniqueBelt],
  });

  const skillCalls = makeCallbacks();
  const skillOutcome = await selectSearchResult({
    requestId: "req-unique-skill",
    values: { action: ["pick-items"], item: ["unique-skill"] },
    snapshot,
    resolveItems: skillCalls.resolveItems,
    previewScore: skillCalls.previewScore,
  });
  assert.equal(skillOutcome.ok, true);
  assert.equal(skillCalls.calls.resolve, 1);
  assert.equal(skillCalls.calls.preview, 1);

  const beltCalls = makeCallbacks();
  const beltOutcome = await selectSearchResult({
    requestId: "req-unique-belt",
    values: { action: ["view-belt"], belt: ["unique-belt"] },
    snapshot,
    resolveItems: beltCalls.resolveItems,
    previewScore: beltCalls.previewScore,
  });
  assert.equal(beltOutcome.ok, true);
  assert.equal(beltCalls.calls.resolve, 1);
  assert.equal(beltCalls.calls.preview, 1);
});
