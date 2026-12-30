import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
  SYNTHETIC_LIBRARY_BELTS,
  SYNTHETIC_PUBLIC_BELT_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

function makeSyntheticIndex(entries) {
  return {
    all() {
      return entries.map((entry) => structuredClone(entry));
    },
  };
}

function makeSyntheticLibrary(records) {
  return {
    async list() {
      return {
        entries: records.map((record) => structuredClone(record)),
        unreadable: [],
      };
    },
  };
}

function makeSyntheticPublicIndex(entries) {
  return {
    async get() {
      return {
        from: "saved",
        fetchedAt: "2026-12-30T10:00:00.000Z",
        skipped: 0,
        entries: entries.map((entry) => structuredClone(entry)),
      };
    },
  };
}

test("synthetic index entries pass schema validation and have unique ids", () => {
  assert.ok(SYNTHETIC_INDEX_ENTRIES.length >= 20);
  const seen = new Set();

  for (const entry of SYNTHETIC_INDEX_ENTRIES) {
    const checked = checkIndexEntry(entry);
    assert.equal(checked.id, entry.id);
    assert.ok(!seen.has(entry.id), `Duplicate entry id: ${entry.id}`);
    seen.add(entry.id);
  }
});

test("samples cover required categories, wording styles, and valid references", () => {
  const entryIds = new Set(SYNTHETIC_INDEX_ENTRIES.map((entry) => entry.id));
  const entryById = new Map(
    SYNTHETIC_INDEX_ENTRIES.map((entry) => [entry.id, entry]),
  );
  const libraryIds = new Set(SYNTHETIC_LIBRARY_BELTS.map((belt) => belt.id));
  const publicBeltIds = new Set(
    SYNTHETIC_PUBLIC_BELT_ENTRIES.map((entry) => entry.id),
  );
  const sampleIds = new Set();

  const intents = { "no-search": 0, "search-single": 0, "search-belt": 0 };
  const wordings = { literal: 0, paraphrase: 0 };
  const topics = new Set();
  let fittingAndSingleCount = 0;

  for (const sample of SEARCH_CHOICE_SAMPLES) {
    assert.equal(typeof sample.id, "string");
    assert.ok(sample.id.length > 0);
    assert.ok(!sampleIds.has(sample.id), `Duplicate sample id: ${sample.id}`);
    sampleIds.add(sample.id);

    assert.equal(typeof sample.request, "string");
    assert.ok(sample.request.trim().length > 0);
    assert.ok(sample.wording === "literal" || sample.wording === "paraphrase");
    wordings[sample.wording] += 1;

    assert.ok(Object.hasOwn(intents, sample.expectedIntent));
    intents[sample.expectedIntent] += 1;

    assert.ok(Array.isArray(sample.topics) && sample.topics.length > 0);
    for (const topic of sample.topics) topics.add(topic);

    for (const id of sample.acceptableResultIds) {
      assert.ok(
        entryIds.has(id),
        `Unresolved acceptable id ${id} in ${sample.id}`,
      );
    }
    for (const id of sample.fittingBeltIds) {
      assert.ok(
        entryIds.has(id),
        `Unresolved fitting belt id ${id} in ${sample.id}`,
      );
      assert.equal(entryById.get(id)?.kind.value, "belt");
      assert.ok(
        libraryIds.has(id) || publicBeltIds.has(id),
        `Fitting belt ${id} missing from library and public index`,
      );
      assert.ok(
        sample.acceptableResultIds.includes(id),
        `Fitting belt ${id} missing from acceptableResultIds in ${sample.id}`,
      );
    }
    for (const id of sample.singleAlternativeIds) {
      assert.ok(
        entryIds.has(id),
        `Unresolved single alternative id ${id} in ${sample.id}`,
      );
      const kind = entryById.get(id)?.kind.value;
      assert.ok(kind === "skill" || kind === "tool");
      assert.ok(
        sample.acceptableResultIds.includes(id),
        `Single alternative ${id} missing from acceptableResultIds in ${sample.id}`,
      );
    }

    if (sample.expectedIntent === "no-search") {
      assert.equal(sample.needsCount, "none");
      assert.equal(sample.query, null);
      assert.equal(sample.beltNeeds, null);
      assert.deepEqual(sample.acceptableResultIds, []);
    } else {
      assert.ok(sample.query !== null && typeof sample.query.text === "string");
      assert.ok(sample.acceptableResultIds.length > 0);
    }

    if (
      sample.fittingBeltIds.length > 0 &&
      sample.singleAlternativeIds.length > 0
    ) {
      fittingAndSingleCount += 1;
    }
  }

  assert.ok(intents["no-search"] >= 4);
  assert.ok(intents["search-single"] >= 8);
  assert.ok(intents["search-belt"] >= 6);
  assert.ok(wordings.literal >= 10);
  assert.ok(wordings.paraphrase >= 6);
  assert.ok(fittingAndSingleCount >= 5);

  for (const requiredTopic of [
    "everyday",
    "missing-tool",
    "house-style",
    "team-convention",
    "several-needs",
  ]) {
    assert.ok(topics.has(requiredTopic), `Missing topic: ${requiredTopic}`);
  }
});

test("records available choices from startLocalQuery and discoverBelts offline", async () => {
  const index = makeSyntheticIndex(SYNTHETIC_INDEX_ENTRIES);
  const library = makeSyntheticLibrary(SYNTHETIC_LIBRARY_BELTS);
  const publicIndex = makeSyntheticPublicIndex(SYNTHETIC_PUBLIC_BELT_ENTRIES);

  const recorded = [];

  for (const sample of SEARCH_CHOICE_SAMPLES) {
    if (sample.expectedIntent === "no-search") {
      recorded.push({
        id: sample.id,
        expectedIntent: sample.expectedIntent,
        availableQueryIds: [],
        availableBeltIds: [],
      });
      continue;
    }

    const session = startLocalQuery(index, {
      text: sample.query.text,
      limit: 10,
    });
    const availableQueryIds = session.result.hits.map((hit) => hit.id);

    // Every hand-selected acceptable ID should be reachable from the local query.
    for (const id of sample.acceptableResultIds) {
      assert.ok(
        availableQueryIds.includes(id),
        `Expected ${id} in local query results for ${sample.id}, got ${availableQueryIds.join(", ")}`,
      );
    }

    let availableBeltIds = [];
    if (sample.beltNeeds !== null) {
      const discovery = await discoverBelts({
        needs: sample.beltNeeds,
        library,
        publicIndex,
      });
      assert.deepEqual(discovery.unreadable, []);
      assert.equal(discovery.publicUnavailable, false);
      availableBeltIds = discovery.matches.map(
        (match) => match.candidate.entry.id,
      );

      if (sample.fittingBeltIds.length > 0) {
        assert.equal(discovery.next, "offer-belt");
        const coveringIds = discovery.matches
          .filter((match) => match.covers)
          .map((match) => match.candidate.entry.id);
        for (const beltId of sample.fittingBeltIds) {
          assert.ok(
            coveringIds.includes(beltId),
            `Expected covering belt ${beltId} for ${sample.id}, got ${coveringIds.join(", ")}`,
          );
        }

        // Verify fitting belt and single alternatives are both present in local search.
        for (const singleId of sample.singleAlternativeIds) {
          assert.ok(
            availableQueryIds.includes(singleId),
            `Expected single alternative ${singleId} alongside fitting belt for ${sample.id}`,
          );
        }
      } else {
        assert.equal(discovery.next, "offer-partial");
        assert.ok(discovery.matches.length > 0);
        assert.ok(discovery.matches.every((match) => !match.covers));
      }
    }

    recorded.push({
      id: sample.id,
      expectedIntent: sample.expectedIntent,
      availableQueryIds,
      availableBeltIds,
    });
  }

  assert.equal(recorded.length, SEARCH_CHOICE_SAMPLES.length);
  const partialRecord = recorded.find(
    (item) => item.id === "several-partial-release-docs",
  );
  assert.ok(partialRecord);
  assert.ok(partialRecord.availableBeltIds.includes("belt:release-kit"));
  assert.ok(partialRecord.availableBeltIds.includes("belt:docs-publish-kit"));
});
