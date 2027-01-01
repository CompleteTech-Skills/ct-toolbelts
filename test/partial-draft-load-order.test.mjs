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
  ...(foundOn === undefined ? {} : { found_on: foundOn }),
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
  description: `Belt for ${name}`,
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

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function refKey(ref) {
  return `${ref.kind}\0${ref.id}`;
}

function sortByRef(entries) {
  return [...entries].sort((a, b) =>
    refKey(a.ref).localeCompare(refKey(b.ref)),
  );
}

function saveQuestionRefs(candidates) {
  return buildSaveQuestion({
    candidates,
    events: [],
    job: "check website",
    takenNames: [],
  }).items.map((entry) => entry.ref);
}

async function setupScenario() {
  const needs = ["check links", "audit accessibility", "check mobile layout"];
  const starterItem = makeSkillItem(
    "example/web",
    "skills/check-links",
    "check-links",
  );
  const originalBelt = makeBelt("web-check", [starterItem]);
  const originalBeltSnapshot = structuredClone(originalBelt);

  const discovery = await searchBelts({
    needs,
    local: async () => [
      {
        source: "imported",
        entry: makeBeltEntry("imported:alt-check", "alt-check", [
          "check links",
        ]),
      },
      {
        source: "saved",
        entry: makeBeltEntry("saved:web-check", "web-check", ["check links"]),
      },
    ],
    publicBelts: async () => [
      makeBeltEntry("public:mobile-helper", "mobile-helper", [
        "check mobile layout",
      ]),
    ],
  });

  assert.equal(discovery.next, "offer-partial");
  assert.equal(discovery.matches[0].candidate.entry.id, "saved:web-check");
  assert.deepEqual(discovery.matches[0].matched, ["check links"]);
  assert.deepEqual(discovery.matches[0].missing, [
    "audit accessibility",
    "check mobile layout",
  ]);

  const searchResults = combineSearchResults({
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
        ],
        more: false,
      },
      {
        source: "skillsmp",
        results: [
          makeListing(
            "skillsmp",
            "mobile-check",
            "github.com/example/mobile",
            "skills/mobile-check",
          ),
        ],
        more: false,
      },
    ],
    skipped: [],
  });

  const a11yHit = searchResults.results.find((r) => r.name === "a11y-audit");
  const mobileHit = searchResults.results.find(
    (r) => r.name === "mobile-check",
  );
  assert.ok(a11yHit);
  assert.ok(mobileHit);
  assert.notEqual(a11yHit.id, mobileHit.id);

  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    localBelts: new Map([["saved:web-check", originalBelt]]),
    searchResults,
  });

  assert.equal(completion.startBeltId, "saved:web-check");
  assert.deepEqual(completion.offer, {
    id: "saved:web-check",
    name: "web-check",
    missing: ["audit accessibility", "check mobile layout"],
    text: "The web-check belt is missing: audit accessibility, check mobile layout.",
  });

  const firstDraftItem = {
    ref: { kind: "skill", id: a11yHit.id },
    item: makeSkillItem("example/a11y", "skills/a11y-audit", "a11y-audit", [
      ...a11yHit.foundOn,
    ]),
    foundOn: a11yHit.foundOn.join(", "),
  };
  const secondDraftItem = {
    ref: { kind: "skill", id: mobileHit.id },
    item: makeSkillItem(
      "example/mobile",
      "skills/mobile-check",
      "mobile-check",
      [...mobileHit.foundOn],
    ),
    foundOn: mobileHit.foundOn.join(", "),
  };

  return {
    needs,
    starterItem,
    originalBelt,
    originalBeltSnapshot,
    completion,
    firstHit: a11yHit,
    secondHit: mobileHit,
    firstDraftItem,
    secondDraftItem,
  };
}

async function runSequentialBaseline() {
  const scenario = await setupScenario();
  assert.deepEqual(
    await scenario.completion.addSelected({
      need: "audit accessibility",
      resultId: scenario.firstHit.id,
      draftItem: scenario.firstDraftItem,
      load: async () => ({ status: "loaded" }),
    }),
    { status: "added" },
  );
  assert.deepEqual(
    await scenario.completion.addSelected({
      need: "check mobile layout",
      resultId: scenario.secondHit.id,
      draftItem: scenario.secondDraftItem,
      load: async () => ({ status: "loaded" }),
    }),
    { status: "added" },
  );
  assert.deepEqual(scenario.completion.missing(), []);
  assert.deepEqual(scenario.originalBelt, scenario.originalBeltSnapshot);
  return {
    added: scenario.completion.added(),
    saveRefs: saveQuestionRefs(scenario.completion.added()),
  };
}

test("reverse-order loaded callbacks keep both additions and match sequential membership", async () => {
  const baseline = await runSequentialBaseline();
  const scenario = await setupScenario();
  const { completion, firstHit, secondHit, firstDraftItem, secondDraftItem } =
    scenario;

  const firstGate = deferred();
  const secondGate = deferred();

  const firstPromise = completion.addSelected({
    need: "audit accessibility",
    resultId: firstHit.id,
    draftItem: firstDraftItem,
    load: () => firstGate.promise,
  });
  const secondPromise = completion.addSelected({
    need: "check mobile layout",
    resultId: secondHit.id,
    draftItem: secondDraftItem,
    load: () => secondGate.promise,
  });

  // Before either settles, neither item is in the draft or save set.
  assert.deepEqual(completion.added(), []);
  assert.deepEqual(completion.missing(), [
    "audit accessibility",
    "check mobile layout",
  ]);
  assert.deepEqual(saveQuestionRefs(completion.added()), []);

  // Second started callback settles first.
  secondGate.resolve({ status: "loaded" });
  assert.deepEqual(await secondPromise, { status: "added" });
  assert.deepEqual(completion.added(), [
    { ref: secondDraftItem.ref, item: secondDraftItem.item },
  ]);
  assert.deepEqual(completion.missing(), ["audit accessibility"]);
  assert.deepEqual(saveQuestionRefs(completion.added()), [secondDraftItem.ref]);

  // First started callback settles second.
  firstGate.resolve({ status: "loaded" });
  assert.deepEqual(await firstPromise, { status: "added" });
  assert.deepEqual(completion.missing(), []);

  // Final membership matches sequential completion without imposing order.
  const finalAdded = completion.added();
  assert.deepEqual(sortByRef(finalAdded), sortByRef(baseline.added));
  assert.deepEqual(
    saveQuestionRefs(finalAdded).sort((a, b) =>
      refKey(a).localeCompare(refKey(b)),
    ),
    [...baseline.saveRefs].sort((a, b) => refKey(a).localeCompare(refKey(b))),
  );
  assert.ok(
    finalAdded.every((entry) => entry.item.name !== scenario.starterItem.name),
    "starting belt item must not enter the save set",
  );
  assert.deepEqual(scenario.originalBelt, scenario.originalBeltSnapshot);
});

for (const nonLoadedOutcome of [
  { status: "waiting", message: "approval pending" },
  { status: "refused", message: "declined by user" },
]) {
  test(`reverse-order ${nonLoadedOutcome.status} outcome stays out of save set and retry preserves earlier work`, async () => {
    const baseline = await runSequentialBaseline();
    const scenario = await setupScenario();
    const { completion, firstHit, secondHit, firstDraftItem, secondDraftItem } =
      scenario;

    const firstGate = deferred();
    const secondGate = deferred();
    let firstLoadCalls = 0;
    let secondLoadCalls = 0;

    const firstPromise = completion.addSelected({
      need: "audit accessibility",
      resultId: firstHit.id,
      draftItem: firstDraftItem,
      load: () => {
        firstLoadCalls += 1;
        return firstGate.promise;
      },
    });
    const secondPromise = completion.addSelected({
      need: "check mobile layout",
      resultId: secondHit.id,
      draftItem: secondDraftItem,
      load: () => {
        secondLoadCalls += 1;
        return secondGate.promise;
      },
    });

    // Before either settles.
    assert.deepEqual(completion.added(), []);
    assert.deepEqual(completion.missing(), [
      "audit accessibility",
      "check mobile layout",
    ]);
    assert.deepEqual(saveQuestionRefs(completion.added()), []);

    // Second finishes first and is kept.
    secondGate.resolve({ status: "loaded" });
    assert.deepEqual(await secondPromise, { status: "added" });
    assert.deepEqual(completion.added(), [
      { ref: secondDraftItem.ref, item: secondDraftItem.item },
    ]);
    assert.deepEqual(completion.missing(), ["audit accessibility"]);
    assert.deepEqual(saveQuestionRefs(completion.added()), [
      secondDraftItem.ref,
    ]);

    // First finishes second with waiting or refused and never enters save set.
    firstGate.resolve(nonLoadedOutcome);
    assert.deepEqual(await firstPromise, nonLoadedOutcome);
    assert.deepEqual(completion.added(), [
      { ref: secondDraftItem.ref, item: secondDraftItem.item },
    ]);
    assert.deepEqual(completion.missing(), ["audit accessibility"]);
    assert.deepEqual(saveQuestionRefs(completion.added()), [
      secondDraftItem.ref,
    ]);

    // Retry only the unfinished need; earlier work survives untouched.
    assert.deepEqual(
      await completion.addSelected({
        need: "audit accessibility",
        resultId: firstHit.id,
        draftItem: firstDraftItem,
        load: async () => {
          firstLoadCalls += 1;
          return { status: "loaded" };
        },
      }),
      { status: "added" },
    );

    assert.equal(firstLoadCalls, 2);
    assert.equal(secondLoadCalls, 1);
    assert.deepEqual(completion.missing(), []);

    const finalAdded = completion.added();
    assert.deepEqual(sortByRef(finalAdded), sortByRef(baseline.added));
    assert.deepEqual(
      saveQuestionRefs(finalAdded).sort((a, b) =>
        refKey(a).localeCompare(refKey(b)),
      ),
      [...baseline.saveRefs].sort((a, b) => refKey(a).localeCompare(refKey(b))),
    );
    assert.deepEqual(scenario.originalBelt, scenario.originalBeltSnapshot);
  });
}

test("reverse-order second refusal after first finishes still preserves first when second is retried", async () => {
  const baseline = await runSequentialBaseline();
  const scenario = await setupScenario();
  const { completion, firstHit, secondHit, firstDraftItem, secondDraftItem } =
    scenario;

  const firstGate = deferred();
  const secondGate = deferred();
  let firstLoadCalls = 0;
  let secondLoadCalls = 0;

  const firstPromise = completion.addSelected({
    need: "audit accessibility",
    resultId: firstHit.id,
    draftItem: firstDraftItem,
    load: () => {
      firstLoadCalls += 1;
      return firstGate.promise;
    },
  });
  const secondPromise = completion.addSelected({
    need: "check mobile layout",
    resultId: secondHit.id,
    draftItem: secondDraftItem,
    load: () => {
      secondLoadCalls += 1;
      return secondGate.promise;
    },
  });

  // Second settles first as refused; first is still pending.
  secondGate.resolve({ status: "refused", message: "blocked by policy" });
  assert.deepEqual(await secondPromise, {
    status: "refused",
    message: "blocked by policy",
  });
  assert.deepEqual(completion.added(), []);
  assert.deepEqual(completion.missing(), [
    "audit accessibility",
    "check mobile layout",
  ]);
  assert.deepEqual(saveQuestionRefs(completion.added()), []);

  // First settles second as loaded.
  firstGate.resolve({ status: "loaded" });
  assert.deepEqual(await firstPromise, { status: "added" });
  assert.deepEqual(completion.added(), [
    { ref: firstDraftItem.ref, item: firstDraftItem.item },
  ]);
  assert.deepEqual(completion.missing(), ["check mobile layout"]);
  assert.deepEqual(saveQuestionRefs(completion.added()), [firstDraftItem.ref]);

  // Retrying only the refused second need preserves the first addition.
  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: secondHit.id,
      draftItem: secondDraftItem,
      load: async () => {
        secondLoadCalls += 1;
        return { status: "loaded" };
      },
    }),
    { status: "added" },
  );

  assert.equal(firstLoadCalls, 1);
  assert.equal(secondLoadCalls, 2);
  assert.deepEqual(completion.missing(), []);

  const finalAdded = completion.added();
  assert.deepEqual(sortByRef(finalAdded), sortByRef(baseline.added));
  assert.deepEqual(
    saveQuestionRefs(finalAdded).sort((a, b) =>
      refKey(a).localeCompare(refKey(b)),
    ),
    [...baseline.saveRefs].sort((a, b) => refKey(a).localeCompare(refKey(b))),
  );
  assert.deepEqual(scenario.originalBelt, scenario.originalBeltSnapshot);
});
