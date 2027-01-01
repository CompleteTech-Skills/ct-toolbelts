import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILT_IN_SOURCES,
  loadSources,
  SOURCE_LIST_URL,
} from "../packages/connectors/src/source-list.ts";
import { summarizeSourceFallback } from "../packages/picker/src/source-fallback-review.ts";
import { compareSourceReviewPolicyUnits } from "../packages/picker/src/source-review-policy-units.ts";

function revisionFrom(revision, mutate, addSource = false) {
  const list = structuredClone(BUILT_IN_SOURCES);
  list.revision = revision;
  mutate(list.sources);
  if (addSource) {
    list.sources.push({
      id: "new-catalog",
      name: "New Catalog",
      connector: "skills-directory",
      baseUrl: "https://new-catalog.example",
      enabled: true,
      saveResults: false,
    });
  }
  return list;
}

function entry(list, id) {
  const found = list.sources.find((source) => source.id === id);
  assert.ok(found, `expected source ${id}`);
  return found;
}

test("failed source refresh agrees with policy history from accepted copies", async () => {
  const initialSaved = JSON.stringify({
    list: structuredClone(BUILT_IN_SOURCES),
    waiting: [],
  });
  let savedText = initialSaved;
  const readSaved = async () => savedText;
  const save = async (text) => {
    savedText = text;
  };

  const initial = await loadSources({ readSaved, save });
  assert.equal(initial.state.list.revision, 1);
  assert.deepEqual(initial.state.list, BUILT_IN_SOURCES);

  const revision2 = revisionFrom(
    2,
    (sources) => {
      const skillsmp = sources.find((source) => source.id === "skillsmp");
      skillsmp.saveResults = true;
      delete skillsmp.dailyLimit;
    },
    true,
  );
  const accepted2 = await loadSources({
    readSaved,
    save,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(revision2);
    },
  });
  assert.equal(accepted2.state.list.revision, 2);
  assert.ok(
    accepted2.state.waiting.some((source) => source.id === "new-catalog"),
  );
  assert.equal(
    accepted2.state.list.sources.some((source) => source.id === "new-catalog"),
    false,
  );
  assert.ok(
    accepted2.notices.some(
      (notice) => notice.kind === "new-source" && notice.id === "new-catalog",
    ),
  );

  const damagedRevision = revisionFrom(3, (sources) => {
    sources.find((source) => source.id === "skillsmp").saveResults = false;
    sources.push({
      id: "phantom-catalog",
      name: "Phantom Catalog",
      connector: "skills.sh",
      baseUrl: "https://phantom-catalog.example",
      enabled: true,
      saveResults: true,
    });
  });
  const failed = await loadSources({
    readSaved,
    save,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify({
        ...damagedRevision,
        sources: [...damagedRevision.sources, { id: "broken" }],
      });
    },
  });
  assert.equal(failed.state.list.revision, 2);
  assert.deepEqual(failed.state.list, accepted2.state.list);
  assert.ok(failed.notices.some((notice) => notice.kind === "update-failed"));
  assert.equal(
    failed.notices.some((notice) => notice.id === "phantom-catalog"),
    false,
  );
  assert.equal(
    failed.notices.some(
      (notice) => notice.id === "skillsmp" && notice.kind !== "update-failed",
    ),
    false,
  );

  const fallback = summarizeSourceFallback({
    previous: accepted2,
    current: failed,
  });
  assert.equal(fallback.origin, "retained-last-good");
  assert.equal(fallback.revision, 2);
  assert.equal(fallback.refreshTransition.kind, "failed-retained");
  assert.deepEqual(fallback.activeSources, accepted2.state.list.sources);

  const revision3 = revisionFrom(
    3,
    (sources) => {
      const skillsmp = sources.find((source) => source.id === "skillsmp");
      skillsmp.dailyLimit = 20;
      skillsmp.saveResults = false;
    },
    true,
  );
  const recovered = await loadSources({
    readSaved,
    save,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(revision3);
    },
  });
  assert.equal(recovered.state.list.revision, 3);
  assert.ok(
    recovered.state.waiting.some((source) => source.id === "new-catalog"),
  );
  assert.equal(
    recovered.state.list.sources.some((source) => source.id === "new-catalog"),
    false,
  );
  assert.equal(
    recovered.notices.some((notice) => notice.id === "phantom-catalog"),
    false,
  );
  const recoveredSummary = summarizeSourceFallback({
    previous: failed,
    current: recovered,
  });
  assert.equal(recoveredSummary.origin, "updated");
  assert.equal(recoveredSummary.refreshTransition.kind, "refreshed-changed");
  assert.equal(recoveredSummary.revision, 3);

  const acceptedHistory = [
    initial.state.list,
    accepted2.state.list,
    recovered.state.list,
  ];
  const units = compareSourceReviewPolicyUnits(acceptedHistory);
  assert.deepEqual(units.gaps, []);
  assert.deepEqual(
    units.introduced.map(({ revision, sourceId }) => [revision, sourceId]),
    [],
  );
  assert.deepEqual(
    units.removed.map(({ revision, sourceId }) => [revision, sourceId]),
    [],
  );
  assert.deepEqual(units.policyTransitions, [
    {
      fromRevision: 1,
      revision: 2,
      sourceId: "skillsmp",
      saveResults: { from: false, to: true },
      dailyLimit: {
        from: { kind: "value", value: 50 },
        to: { kind: "absent" },
      },
    },
    {
      fromRevision: 2,
      revision: 3,
      sourceId: "skillsmp",
      saveResults: { from: true, to: false },
      dailyLimit: {
        from: { kind: "absent" },
        to: { kind: "value", value: 20 },
      },
    },
  ]);
  assert.equal(entry(acceptedHistory[2], "skillsmp").dailyLimit, 20);
});
