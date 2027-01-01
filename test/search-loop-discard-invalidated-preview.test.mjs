import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  SEARCH_PICKER_BACK_ACTION,
  createSearchPickerActionLoop,
} from "../packages/picker/src/search-picker-action-loop.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeItem(id, name) {
  return {
    id,
    kind: "skill",
    name,
    description: `${name} description.`,
    provider: "Example Org",
    sources: ["skills.sh"],
    trust: "Trust not known",
    scores: [{ source: "skills.sh", label: "Stars", value: 12 }],
  };
}

function makeBelt(id, name) {
  return {
    id,
    kind: "belt",
    name,
    description: `${name} belt description.`,
    provider: "Example Org",
    sources: ["saved"],
    trust: "Local",
    scores: [],
  };
}

function makeSnapshot(text, rows) {
  return {
    text,
    rows,
    skipped: [],
    state: { state: "results", text, rows, skipped: [] },
    view: {
      title: "Search skills, tools and belts",
      body: [],
      announcement: null,
    },
    skillsById: new Map(
      rows
        .filter((row) => row.kind !== "belt")
        .map((row) => [row.id, { id: row.id }]),
    ),
    beltsById: new Map(
      rows
        .filter((row) => row.kind === "belt")
        .map((row) => [row.id, { id: row.id }]),
    ),
  };
}

function makeResolved(name, id = "resolved-1") {
  return {
    ok: true,
    value: {
      name,
      items: [
        {
          id,
          kind: "skill",
          name,
          provider: "Example Org",
          trust: "Trust not known",
          tokens: 40,
        },
      ],
    },
  };
}

const previewScore = () => ({
  score: calculateLoadScore({
    items: [{ kind: "skill", tokens: 40, loaded: true }],
    totalContext: 10000,
  }),
  estimate: false,
  personPresent: true,
});

const oldItem = makeItem("skill-old", "Old Alpha Skill");
const oldBelt = makeBelt("belt-old", "Old Alpha Belt");
const newItem = makeItem("skill-new", "New Beta Skill");

test("blank and oversized queries invalidate prior snapshot, notices, Back, and old selection forms", async () => {
  let resolveCalls = 0;
  let previewCalls = 0;

  const loop = createSearchPickerActionLoop({
    search: async (text) => makeSnapshot(text, [oldBelt, oldItem]),
    resolveItems: async () => {
      resolveCalls += 1;
      return { ok: false, message: "Old resolution notice" };
    },
    previewScore: async () => {
      previewCalls += 1;
      return previewScore();
    },
  });

  await loop.actions.search({ text: ["alpha"] });
  assert.ok(loop.currentSnapshot() !== null);
  assert.match(renderNodes(loop.currentView().body), /Old Alpha Skill/);

  // Produce a search notice via a failed selection.
  const failedPick = await loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-old"],
  });
  assert.match(failedPick.main, /Old resolution notice/);
  assert.equal(resolveCalls, 1);

  for (const invalidValues of [
    { text: [""] },
    { text: ["   "] },
    { text: ["a".repeat(201)] },
  ]) {
    // Re-seed valid snapshot and notice for each invalid case.
    await loop.actions.search({ text: ["alpha"] });
    await loop.actions["pick-items"]({
      action: ["pick-items"],
      item: ["skill-old"],
    });
    const callsBefore = resolveCalls;
    const previewsBefore = previewCalls;

    const invalidUpdate = await loop.actions.search(invalidValues);
    assert.equal(loop.currentSnapshot(), null);
    assert.match(
      invalidUpdate.main,
      /Enter a search term of 1 to 200 characters\./,
    );
    assert.doesNotMatch(invalidUpdate.main, /Old Alpha Skill/);
    assert.doesNotMatch(invalidUpdate.main, /Old resolution notice/);

    const backUpdate = await loop.actions[SEARCH_PICKER_BACK_ACTION]({
      action: [SEARCH_PICKER_BACK_ACTION],
    });
    assert.match(
      backUpdate.main,
      /Enter a search term of 1 to 200 characters\./,
    );
    assert.doesNotMatch(backUpdate.main, /Old Alpha Skill/);
    assert.doesNotMatch(backUpdate.main, /Old resolution notice/);

    const pickUpdate = await loop.actions["pick-items"]({
      action: ["pick-items"],
      item: ["skill-old"],
    });
    assert.match(pickUpdate.main, /Search before choosing a result\./);
    assert.doesNotMatch(pickUpdate.main, /Old Alpha Skill/);

    const beltUpdate = await loop.actions["view-belt"]({
      action: ["view-belt"],
      belt: ["belt-old"],
    });
    assert.match(beltUpdate.main, /Search before choosing a result\./);
    assert.doesNotMatch(beltUpdate.main, /Old Alpha Belt/);

    assert.equal(resolveCalls, callsBefore);
    assert.equal(previewCalls, previewsBefore);
  }
});

test("invalid submission during preview discards preview and recovers on next valid query", async () => {
  const pendingPreview = deferred();
  let resolveCalls = 0;
  let previewCalls = 0;

  const loop = createSearchPickerActionLoop({
    search: async (text) =>
      text === "beta"
        ? makeSnapshot(text, [newItem])
        : makeSnapshot(text, [oldBelt, oldItem]),
    resolveItems: async (target) => {
      resolveCalls += 1;
      if (target.kind === "items" && target.ids[0] === "skill-old") {
        return pendingPreview.promise;
      }
      return makeResolved(
        target.kind === "belt" ? "Old Alpha Belt" : "New Beta Skill",
        "resolved-beta",
      );
    },
    previewScore: async () => {
      previewCalls += 1;
      return previewScore();
    },
  });

  // Active preview followed by blank query.
  await loop.actions.search({ text: ["alpha"] });
  await loop.actions["view-belt"]({
    action: ["view-belt"],
    belt: ["belt-old"],
  });
  assert.match(renderNodes(loop.currentView().body), /Load score/);
  assert.equal(resolveCalls, 1);
  assert.equal(previewCalls, 1);

  const invalidUpdate = await loop.actions.search({ text: ["   "] });
  assert.equal(loop.currentSnapshot(), null);
  assert.match(
    invalidUpdate.main,
    /Enter a search term of 1 to 200 characters\./,
  );
  assert.doesNotMatch(invalidUpdate.main, /Load score/);
  assert.doesNotMatch(invalidUpdate.main, /Old Alpha Belt/);

  // Back must not restore discarded results.
  const backUpdate = await loop.actions[SEARCH_PICKER_BACK_ACTION]({
    action: [SEARCH_PICKER_BACK_ACTION],
  });
  assert.doesNotMatch(backUpdate.main, /Old Alpha Belt/);
  assert.doesNotMatch(backUpdate.main, /Load score/);

  // Old selection forms must not invoke resolution or score preview.
  const stalePick = await loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-old"],
  });
  assert.match(stalePick.main, /Search before choosing a result\./);
  assert.equal(resolveCalls, 1);
  assert.equal(previewCalls, 1);

  // Pending preview invalidated by oversized query.
  await loop.actions.search({ text: ["alpha"] });
  const inFlightPick = loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-old"],
  });
  const oversizedUpdate = await loop.actions.search({
    text: ["x".repeat(201)],
  });
  assert.equal(loop.currentSnapshot(), null);
  assert.match(
    oversizedUpdate.main,
    /Enter a search term of 1 to 200 characters\./,
  );

  pendingPreview.resolve(makeResolved("Old Alpha Skill", "resolved-old"));
  const settledPick = await inFlightPick;
  assert.match(
    settledPick.main,
    /Enter a search term of 1 to 200 characters\./,
  );
  assert.doesNotMatch(settledPick.main, /Load score/);
  assert.doesNotMatch(settledPick.main, /Old Alpha Skill/);

  // Recovery on next valid query.
  const recovered = await loop.actions.search({ text: ["beta"] });
  assert.equal(loop.currentSnapshot()?.text, "beta");
  assert.match(recovered.main, /New Beta Skill/);
  assert.doesNotMatch(recovered.main, /Old Alpha Skill/);
  assert.doesNotMatch(recovered.main, /Enter a search term/);

  const betaPreview = await loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-new"],
  });
  assert.match(betaPreview.main, /New Beta Skill/);
  assert.match(betaPreview.main, /Load score/);
});

test("older search rejecting after newer search succeeds returns current rendered view", async () => {
  const firstSearch = deferred();
  const secondSearch = deferred();

  const loop = createSearchPickerActionLoop({
    search: (text) =>
      text === "first" ? firstSearch.promise : secondSearch.promise,
    resolveItems: async () => makeResolved("New Beta Skill"),
    previewScore,
  });

  const firstCall = loop.actions.search({ text: ["first"] });
  assert.match(renderNodes(loop.currentView().body), /Searching for first/);
  assert.equal(loop.currentSnapshot(), null);

  const secondCall = loop.actions.search({ text: ["second"] });
  assert.match(renderNodes(loop.currentView().body), /Searching for second/);

  // Newer search succeeds first.
  secondSearch.resolve(makeSnapshot("second", [newItem]));
  const secondUpdate = await secondCall;
  assert.match(secondUpdate.main, /New Beta Skill/);
  assert.equal(loop.currentSnapshot()?.text, "second");

  // Older search rejects afterwards.
  firstSearch.reject(new Error("first failed late"));
  const firstUpdate = await firstCall;
  assert.match(firstUpdate.main, /New Beta Skill/);
  assert.doesNotMatch(firstUpdate.main, /Searching for first/);
  assert.doesNotMatch(firstUpdate.main, /first failed late/);
  assert.equal(loop.currentSnapshot()?.text, "second");
  assert.match(renderNodes(loop.currentView().body), /New Beta Skill/);
});

test("older search rejecting before newer search resolves does not block recovery", async () => {
  const firstSearch = deferred();
  const secondSearch = deferred();

  const loop = createSearchPickerActionLoop({
    search: (text) =>
      text === "first" ? firstSearch.promise : secondSearch.promise,
    resolveItems: async () => makeResolved("New Beta Skill"),
    previewScore,
  });

  const firstCall = loop.actions.search({ text: ["first"] });
  const secondCall = loop.actions.search({ text: ["second"] });

  // Older search rejects while newer search is still loading.
  firstSearch.reject(new Error("first failed early"));
  const firstUpdate = await firstCall;
  assert.match(firstUpdate.main, /Searching for second/);
  assert.doesNotMatch(firstUpdate.main, /Searching for first/);
  assert.doesNotMatch(firstUpdate.main, /first failed early/);
  assert.equal(loop.currentSnapshot(), null);

  // Newer search then succeeds.
  secondSearch.resolve(makeSnapshot("second", [newItem]));
  const secondUpdate = await secondCall;
  assert.match(secondUpdate.main, /New Beta Skill/);
  assert.equal(loop.currentSnapshot()?.text, "second");
});

test("starting a new valid search clears prior snapshot even if the new search rejects", async () => {
  let resolveCalls = 0;
  const loop = createSearchPickerActionLoop({
    search: async (text) => {
      if (text === "fail") throw new Error("backend down");
      return makeSnapshot(text, [oldItem]);
    },
    resolveItems: async () => {
      resolveCalls += 1;
      return makeResolved("Old Alpha Skill");
    },
    previewScore,
  });

  await loop.actions.search({ text: ["alpha"] });
  assert.equal(loop.currentSnapshot()?.text, "alpha");

  const failUpdate = await loop.actions.search({ text: ["fail"] });
  assert.equal(loop.currentSnapshot(), null);
  assert.match(failUpdate.main, /backend down/);

  const backUpdate = await loop.actions[SEARCH_PICKER_BACK_ACTION]({
    action: [SEARCH_PICKER_BACK_ACTION],
  });
  assert.match(backUpdate.main, /backend down/);
  assert.doesNotMatch(backUpdate.main, /Old Alpha Skill/);

  const pickUpdate = await loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-old"],
  });
  assert.match(pickUpdate.main, /Search before choosing a result\./);
  assert.equal(resolveCalls, 0);
});
