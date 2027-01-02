import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";
import {
  answerSaveQuestion,
  buildSaveQuestion,
} from "../packages/core/src/save-question.ts";

const REPO = "github.com/example-org/toolbelt-skills";
const SKILL_NAME = "site-check";
const ALIAS_NAME = "site-check-alias";
const PRIMARY_PATH = "skills/site-check";
const NAMESAKE_PATH = "skills/other/site-check";
const PRIMARY_COMMIT = "1".repeat(40);
const NAMESAKE_COMMIT = "2".repeat(40);
const AMBIGUOUS_COMMIT = "3".repeat(40);
const SHARED_CONTENT_HASH = "sha256:" + "a".repeat(64);
const PRIMARY_SITES = ["alpha.example", "beta.example", "gamma.example"];
const NAMESAKE_SITES = ["epsilon.example", "zeta.example"];
const AMBIGUOUS_SITE = "delta.example";

function baseListings(options = {}) {
  const { includeContentHash = false, includeAmbiguous = false } = options;
  const hashField = includeContentHash
    ? { contentHash: SHARED_CONTENT_HASH }
    : {};
  const listings = [
    {
      source: "alpha.example",
      name: SKILL_NAME,
      listingUrl: "https://alpha.example/skills/site-check",
      repo: REPO,
      path: PRIMARY_PATH,
      ...hashField,
    },
    {
      source: "beta.example",
      name: SKILL_NAME,
      listingUrl: "https://beta.example/skills/site-check",
      repo: REPO,
      path: PRIMARY_PATH,
      ...hashField,
    },
    {
      source: "beta.example",
      name: ALIAS_NAME,
      listingUrl: "https://beta.example/skills/site-check-alias",
      repo: REPO,
      path: PRIMARY_PATH,
      ...hashField,
    },
    {
      source: "gamma.example",
      name: SKILL_NAME,
      listingUrl: "https://gamma.example/skills/site-check",
      repo: REPO,
      path: PRIMARY_PATH,
      ...hashField,
    },
    {
      source: "epsilon.example",
      name: SKILL_NAME,
      listingUrl: "https://epsilon.example/skills/other/site-check",
      repo: REPO,
      path: NAMESAKE_PATH,
      ...hashField,
    },
    {
      source: "zeta.example",
      name: SKILL_NAME,
      listingUrl: "https://zeta.example/skills/other/site-check",
      repo: REPO,
      path: NAMESAKE_PATH,
      ...hashField,
    },
  ];
  if (includeAmbiguous) {
    listings.push({
      source: AMBIGUOUS_SITE,
      name: SKILL_NAME,
      listingUrl: "https://delta.example/skills/site-check",
      contentHash: SHARED_CONTENT_HASH,
    });
  }
  return listings;
}

function commitForGroup(group) {
  if (group.origin?.path === PRIMARY_PATH) return PRIMARY_COMMIT;
  if (group.origin?.path === NAMESAKE_PATH) return NAMESAKE_COMMIT;
  return AMBIGUOUS_COMMIT;
}

function convertGroups(listings) {
  const snapshot = structuredClone(listings);
  const merged = mergeListings(listings);
  assert.deepEqual(listings, snapshot);

  const conversions = merged.map((group) => ({
    group,
    result: mergeOriginToBeltDiscovery(group, commitForGroup(group)),
  }));
  const resolved = conversions.flatMap((entry) =>
    entry.result.status === "converted" ? [entry.result.item] : [],
  );
  const unresolved = conversions.filter(
    (entry) => entry.result.status !== "converted",
  );
  return { merged, conversions, resolved, unresolved };
}

async function saveAndParse(resolvedItems, selectedPaths, name = "saved-belt") {
  const candidates = resolvedItems.map((item, index) => ({
    ref: { kind: "skill", id: `candidate-${index + 1}` },
    item,
  }));
  const question = buildSaveQuestion({
    candidates,
    events: [],
    job: "Check a site",
    takenNames: [],
  });

  const selected = question.items
    .filter(
      (entry) =>
        entry.item.kind === "skill" && selectedPaths.includes(entry.item.path),
    )
    .map((entry) => entry.ref);
  assert.equal(selected.length, selectedPaths.length);

  const captured = [];
  const answer = await answerSaveQuestion(
    question,
    { choice: "save", name, selected },
    async (text, origin) => {
      captured.push({ text, origin });
      return {
        status: "stored",
        entry: {
          id: name,
          name,
          origin,
          sha256: "0".repeat(64),
          file: `${name}.yaml`,
        },
      };
    },
  );

  assert.deepEqual(answer, { status: "saved", id: name });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].origin, "saved");

  const parsed = JSON.parse(captured[0].text);
  const validated = readBelt(captured[0].text);
  assert.equal(validated.ok, true);
  return { question, parsed, belt: validated.belt };
}

test("merges three sites with an alias, keeps namesake separate, and saves only the selected primary skill", async () => {
  const { merged, resolved, unresolved } = convertGroups(baseListings());

  assert.equal(merged.length, 2);
  assert.equal(unresolved.length, 0);
  assert.equal(resolved.length, 2);

  const primaryGroup = merged.find(
    (group) => group.origin?.path === PRIMARY_PATH,
  );
  assert.ok(primaryGroup);
  assert.equal(primaryGroup.listings.length, 4);
  assert.deepEqual(primaryGroup.foundOn, PRIMARY_SITES);

  const { question, parsed, belt } = await saveAndParse(
    resolved,
    [PRIMARY_PATH],
    "primary-only",
  );
  assert.equal(question.items.length, 2);
  assert.equal(parsed.items.length, 1);
  assert.deepEqual(parsed.items, [
    {
      kind: "skill",
      name: SKILL_NAME,
      repo: REPO,
      path: PRIMARY_PATH,
      commit: PRIMARY_COMMIT,
      found_on: PRIMARY_SITES,
    },
  ]);
  assert.deepEqual(belt.items, parsed.items);
});

test("selecting both resolved skills preserves each folder's distinct commit and discovery list", async () => {
  const { resolved, unresolved } = convertGroups(baseListings());
  assert.equal(unresolved.length, 0);

  const { parsed, belt } = await saveAndParse(
    resolved,
    [PRIMARY_PATH, NAMESAKE_PATH],
    "both-skills",
  );

  assert.equal(parsed.items.length, 2);
  assert.deepEqual(parsed.items, [
    {
      kind: "skill",
      name: SKILL_NAME,
      repo: REPO,
      path: PRIMARY_PATH,
      commit: PRIMARY_COMMIT,
      found_on: PRIMARY_SITES,
    },
    {
      kind: "skill",
      name: SKILL_NAME,
      repo: REPO,
      path: NAMESAKE_PATH,
      commit: NAMESAKE_COMMIT,
      found_on: NAMESAKE_SITES,
    },
  ]);
  assert.deepEqual(belt.items, parsed.items);
});

test("reversing page order yields identical merged groups, discovery items, and saved output", async () => {
  const forward = convertGroups(baseListings());
  const reversed = convertGroups([...baseListings()].reverse());

  assert.deepEqual(reversed.merged, forward.merged);
  assert.deepEqual(reversed.resolved, forward.resolved);
  assert.deepEqual(reversed.unresolved, forward.unresolved);

  const forwardOne = await saveAndParse(
    forward.resolved,
    [PRIMARY_PATH],
    "order-one",
  );
  const reversedOne = await saveAndParse(
    reversed.resolved,
    [PRIMARY_PATH],
    "order-one",
  );
  assert.deepEqual(reversedOne.parsed, forwardOne.parsed);

  const forwardBoth = await saveAndParse(
    forward.resolved,
    [PRIMARY_PATH, NAMESAKE_PATH],
    "order-both",
  );
  const reversedBoth = await saveAndParse(
    reversed.resolved,
    [PRIMARY_PATH, NAMESAKE_PATH],
    "order-both",
  );
  assert.deepEqual(reversedBoth.parsed, forwardBoth.parsed);
});

test("ambiguous content-only listing stays unresolved in both page orders without tainting resolved saves", async () => {
  const options = { includeContentHash: true, includeAmbiguous: true };
  const forward = convertGroups(baseListings(options));
  const reversed = convertGroups([...baseListings(options)].reverse());

  assert.deepEqual(reversed.merged, forward.merged);
  assert.deepEqual(reversed.resolved, forward.resolved);
  assert.deepEqual(reversed.unresolved, forward.unresolved);

  for (const run of [forward, reversed]) {
    assert.equal(run.merged.length, 3);
    assert.equal(run.resolved.length, 2);
    assert.equal(run.unresolved.length, 1);

    assert.equal(run.unresolved[0].group.origin, null);
    assert.deepEqual(run.unresolved[0].result, {
      status: "unresolved",
      reason: "no-original-repository",
      foundOn: [AMBIGUOUS_SITE],
    });

    for (const item of run.resolved) {
      assert.equal(item.found_on.includes(AMBIGUOUS_SITE), false);
    }

    const saved = await saveAndParse(
      run.resolved,
      [PRIMARY_PATH, NAMESAKE_PATH],
      "ambiguous-ignored",
    );
    assert.deepEqual(saved.parsed.items, [
      {
        kind: "skill",
        name: SKILL_NAME,
        repo: REPO,
        path: PRIMARY_PATH,
        commit: PRIMARY_COMMIT,
        found_on: PRIMARY_SITES,
      },
      {
        kind: "skill",
        name: SKILL_NAME,
        repo: REPO,
        path: NAMESAKE_PATH,
        commit: NAMESAKE_COMMIT,
        found_on: NAMESAKE_SITES,
      },
    ]);
  }
});

test("declining the save question writes nothing", async () => {
  const { resolved } = convertGroups(baseListings());
  const candidates = resolved.map((item, index) => ({
    ref: { kind: "skill", id: `candidate-${index + 1}` },
    item,
  }));
  const question = buildSaveQuestion({
    candidates,
    events: [],
    job: "Check a site",
    takenNames: [],
  });

  let putCalls = 0;
  const answer = await answerSaveQuestion(
    question,
    { choice: "not-now" },
    async () => {
      putCalls += 1;
      throw new Error("put must not be called when saving is declined");
    },
  );
  assert.deepEqual(answer, { status: "not-saved" });
  assert.equal(putCalls, 0);
});
