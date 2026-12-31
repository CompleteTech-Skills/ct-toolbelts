import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";

const makeSkillItem = (repo, path, name, foundOn) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: "a".repeat(40),
  ...(foundOn === undefined ? {} : { found_on: [...foundOn] }),
});

const makeBelt = (name, items) => ({
  format_version: 1,
  name,
  version: "1.0.0",
  items,
});

const makeBeltEntry = (id, name, tasks) => ({
  id,
  kind: { value: "belt", basis: "manifest" },
  name,
  description: `Synthetic belt for ${name}`,
  useCases: {
    value: tasks,
    basis: "manifest",
  },
  origin: {
    repo: "github.com/example/belts",
    path: `belts/${name}.yaml`,
  },
  sources: [{ name: "local", url: `https://example.com/${id}` }],
});

const makeListing = (source, name, repo, path) => ({
  source,
  name,
  listingUrl: `https://example.com/${source}/${name}`,
  repo,
  path,
  scores: [],
});

const createRecordingLoader = (outcomes) => {
  const calls = [];
  let index = 0;
  return {
    calls,
    async load() {
      const outcome = outcomes[index];
      index += 1;
      calls.push(outcome?.status ?? "unexpected");
      if (outcome === undefined) {
        throw new Error(`Unexpected load call #${calls.length}`);
      }
      return outcome;
    },
  };
};

const refKey = ({ kind, id }) => `${kind}\0${id}`;
const sortRefs = (refs) =>
  [...refs].sort((a, b) => refKey(a).localeCompare(refKey(b)));

const saveQuestionRefs = (completion) =>
  sortRefs(
    buildSaveQuestion({
      candidates: completion.added(),
      events: [],
      job: "check website",
      takenNames: [],
    }).items.map((entry) => entry.ref),
  );

const assertOriginalBeltUnchanged = (
  completion,
  originalBelt,
  originalSnapshot,
) => {
  if (originalBelt === null) return;
  assert.deepEqual(originalBelt, originalSnapshot);
  assert.equal(
    completion
      .added()
      .some(({ item }) => item.kind === "skill" && item.name === "check-links"),
    false,
  );
  assert.equal(
    buildSaveQuestion({
      candidates: completion.added(),
      events: [],
      job: "check website",
      takenNames: [],
    }).items.some(
      ({ item }) => item.kind === "skill" && item.name === "check-links",
    ),
    false,
  );
};

async function runReopenAndReplaceScenario({ usePartialBelt }) {
  const needs = ["check links", "audit accessibility", "check mobile layout"];
  const uncoveredBase = usePartialBelt ? [] : ["check links"];

  const originalBelt = usePartialBelt
    ? makeBelt("web-check", [
        makeSkillItem(
          "github.com/example/web",
          "skills/check-links",
          "check-links",
        ),
      ])
    : null;
  const originalSnapshot =
    originalBelt === null ? null : structuredClone(originalBelt);

  const discovery = await searchBelts({
    needs,
    local: async () =>
      usePartialBelt
        ? [
            {
              source: "saved",
              entry: makeBeltEntry("saved:web-check", "web-check", [
                "check links",
              ]),
            },
          ]
        : [],
    publicBelts: async () => [],
  });
  assert.equal(
    discovery.next,
    usePartialBelt ? "offer-partial" : "single-items",
  );

  const initialResults = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        results: [
          makeListing(
            "skills.sh",
            "a11y-audit",
            "github.com/example/a11y",
            "skills/a11y-audit",
          ),
          makeListing(
            "skills.sh",
            "mobile-check",
            "github.com/example/mobile",
            "skills/mobile-check",
          ),
        ],
        more: true,
      },
    ],
    skipped: [],
  });
  const a11yHit = initialResults.results.find(
    (entry) => entry.name === "a11y-audit",
  );
  const oldMobileHit = initialResults.results.find(
    (entry) => entry.name === "mobile-check",
  );
  assert.ok(a11yHit);
  assert.ok(oldMobileHit);

  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    ...(usePartialBelt
      ? { localBelts: new Map([["saved:web-check", originalBelt]]) }
      : {}),
    searchResults: initialResults,
  });

  if (usePartialBelt) {
    assert.equal(completion.startBeltId, "saved:web-check");
    assert.deepEqual(completion.offer, {
      id: "saved:web-check",
      name: "web-check",
      missing: ["audit accessibility", "check mobile layout"],
      text: "The web-check belt is missing: audit accessibility, check mobile layout.",
    });
  } else {
    assert.equal(completion.startBeltId, null);
    assert.equal(completion.offer, null);
  }

  assert.deepEqual(completion.missing(), [
    ...uncoveredBase,
    "audit accessibility",
    "check mobile layout",
  ]);
  assert.deepEqual(completion.added(), []);
  assert.deepEqual(saveQuestionRefs(completion), []);

  const unrelatedSkill = {
    ref: { kind: "skill", id: a11yHit.id },
    item: makeSkillItem(
      "github.com/example/a11y",
      "skills/a11y-audit",
      "a11y-audit",
      ["skills.sh"],
    ),
    foundOn: "skills.sh",
  };
  const removedSkill = {
    ref: { kind: "skill", id: oldMobileHit.id },
    item: makeSkillItem(
      "github.com/example/mobile",
      "skills/mobile-check",
      "mobile-check",
      ["skills.sh"],
    ),
    foundOn: "skills.sh",
  };

  // Add unrelated skill first.
  const unrelatedLoader = createRecordingLoader([{ status: "loaded" }]);
  assert.deepEqual(
    await completion.addSelected({
      need: "audit accessibility",
      resultId: a11yHit.id,
      draftItem: unrelatedSkill,
      load: unrelatedLoader.load,
    }),
    { status: "added" },
  );
  assert.deepEqual(unrelatedLoader.calls, ["loaded"]);
  assert.deepEqual(completion.missing(), [
    ...uncoveredBase,
    "check mobile layout",
  ]);
  assert.deepEqual(
    saveQuestionRefs(completion),
    sortRefs([unrelatedSkill.ref]),
  );
  assertOriginalBeltUnchanged(completion, originalBelt, originalSnapshot);

  // Add the skill that will later be removed and replaced.
  const oldMobileLoader = createRecordingLoader([{ status: "loaded" }]);
  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: oldMobileHit.id,
      draftItem: removedSkill,
      load: oldMobileLoader.load,
    }),
    { status: "added" },
  );
  assert.deepEqual(oldMobileLoader.calls, ["loaded"]);
  assert.deepEqual(completion.missing(), [...uncoveredBase]);
  assert.deepEqual(
    saveQuestionRefs(completion),
    sortRefs([unrelatedSkill.ref, removedSkill.ref]),
  );
  assertOriginalBeltUnchanged(completion, originalBelt, originalSnapshot);

  // Remove the individually added skill and verify the need reopens.
  assert.equal(completion.remove(removedSkill.ref), true);
  assert.equal(completion.remove(removedSkill.ref), false);
  assert.deepEqual(completion.missing(), [
    ...uncoveredBase,
    "check mobile layout",
  ]);
  assert.deepEqual(completion.added(), [
    { ref: unrelatedSkill.ref, item: unrelatedSkill.item },
  ]);
  assert.deepEqual(
    saveQuestionRefs(completion),
    sortRefs([unrelatedSkill.ref]),
  );
  assertOriginalBeltUnchanged(completion, originalBelt, originalSnapshot);

  // Later search returns an equivalent result from a different source.
  const replacementResults = combineSearchResults({
    found: [
      {
        source: "skillsmp",
        results: [
          makeListing(
            "skillsmp",
            "mobile-check-alt",
            "github.com/example/mobile-alt",
            "skills/mobile-check-alt",
          ),
        ],
        more: false,
      },
    ],
    skipped: [],
  });
  const replacementHit = replacementResults.results[0];
  assert.ok(replacementHit);
  assert.notEqual(replacementHit.id, oldMobileHit.id);
  assert.deepEqual(replacementHit.foundOn, ["skillsmp"]);

  const replacementSkill = {
    ref: { kind: "skill", id: replacementHit.id },
    item: makeSkillItem(
      "github.com/example/mobile-alt",
      "skills/mobile-check-alt",
      "mobile-check-alt",
      ["skillsmp"],
    ),
    foundOn: "skillsmp",
  };

  // First replacement attempt returns waiting; the need stays open and the
  // save question still contains only the unrelated addition.
  const replacementLoader = createRecordingLoader([
    { status: "waiting", message: "approval pending" },
    { status: "loaded" },
  ]);
  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: replacementHit.id,
      searchResults: replacementResults,
      draftItem: replacementSkill,
      load: replacementLoader.load,
    }),
    { status: "waiting", message: "approval pending" },
  );
  assert.deepEqual(replacementLoader.calls, ["waiting"]);
  assert.deepEqual(completion.missing(), [
    ...uncoveredBase,
    "check mobile layout",
  ]);
  assert.deepEqual(completion.added(), [
    { ref: unrelatedSkill.ref, item: unrelatedSkill.item },
  ]);
  assert.deepEqual(
    saveQuestionRefs(completion),
    sortRefs([unrelatedSkill.ref]),
  );
  assert.deepEqual(
    completion.candidates().results.map((entry) => entry.foundOn),
    [["skillsmp"]],
  );
  assertOriginalBeltUnchanged(completion, originalBelt, originalSnapshot);

  // Old source metadata and the removed skill reference cannot return once the
  // candidate pool has moved to the replacement source.
  let refusedLoadCalls = 0;
  const refusedLoader = async () => {
    refusedLoadCalls += 1;
    return { status: "loaded" };
  };
  await assert.rejects(
    completion.addSelected({
      need: "check mobile layout",
      resultId: replacementHit.id,
      draftItem: {
        ...replacementSkill,
        foundOn: "skills.sh",
      },
      load: refusedLoader,
    }),
    RangeError,
  );
  await assert.rejects(
    completion.addSelected({
      need: "check mobile layout",
      resultId: replacementHit.id,
      draftItem: {
        ...replacementSkill,
        item: makeSkillItem(
          "github.com/example/mobile-alt",
          "skills/mobile-check-alt",
          "mobile-check-alt",
          ["skills.sh"],
        ),
      },
      load: refusedLoader,
    }),
    RangeError,
  );
  await assert.rejects(
    completion.addSelected({
      need: "check mobile layout",
      resultId: replacementHit.id,
      draftItem: removedSkill,
      load: refusedLoader,
    }),
    RangeError,
  );
  await assert.rejects(
    completion.addSelected({
      need: "check mobile layout",
      resultId: oldMobileHit.id,
      draftItem: removedSkill,
      load: refusedLoader,
    }),
    RangeError,
  );
  assert.equal(refusedLoadCalls, 0);
  assert.deepEqual(completion.missing(), [
    ...uncoveredBase,
    "check mobile layout",
  ]);
  assert.deepEqual(
    saveQuestionRefs(completion),
    sortRefs([unrelatedSkill.ref]),
  );
  assertOriginalBeltUnchanged(completion, originalBelt, originalSnapshot);

  // Retry the replacement and verify completion, save candidates, and
  // non-return of the removed skill.
  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: replacementHit.id,
      draftItem: replacementSkill,
      load: replacementLoader.load,
    }),
    { status: "added" },
  );
  assert.deepEqual(replacementLoader.calls, ["waiting", "loaded"]);
  assert.deepEqual(completion.missing(), [...uncoveredBase]);
  assert.deepEqual(completion.added(), [
    { ref: unrelatedSkill.ref, item: unrelatedSkill.item },
    { ref: replacementSkill.ref, item: replacementSkill.item },
  ]);
  assert.equal(completion.remove(removedSkill.ref), false);

  const finalQuestion = buildSaveQuestion({
    candidates: completion.added(),
    events: [],
    job: "check website",
    takenNames: [],
  });
  assert.deepEqual(
    sortRefs(finalQuestion.items.map((entry) => entry.ref)),
    sortRefs([unrelatedSkill.ref, replacementSkill.ref]),
  );
  assert.equal(
    finalQuestion.items.some(
      (entry) =>
        entry.ref.id === removedSkill.ref.id ||
        (entry.item.kind === "skill" &&
          (entry.item.name === "mobile-check" ||
            ((entry.item.found_on ?? []).includes("skills.sh") &&
              entry.item.name !== "a11y-audit"))),
    ),
    false,
  );
  assertOriginalBeltUnchanged(completion, originalBelt, originalSnapshot);
}

test("partial belt reopen, waiting replacement, save candidates, and stale source rejection", async () => {
  await runReopenAndReplaceScenario({ usePartialBelt: true });
});

test("single-item fallback reopen, waiting replacement, save candidates, and stale source rejection", async () => {
  await runReopenAndReplaceScenario({ usePartialBelt: false });
});
