import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";

function makeInputs() {
  const beltMatch = {
    candidate: {
      source: "saved",
      entry: {
        id: "belt-original",
        name: "Original belt",
        description: "Original belt details",
        version: "1.0.0",
        kind: { value: "belt", origin: "stated" },
        tasks: {
          value: [{ verb: "check", object: "original site" }],
          origin: "stated",
        },
        provider: { value: "Original provider", origin: "stated" },
        sources: { value: ["original-source"], origin: "stated" },
        private: false,
        mayBeSaved: true,
      },
    },
    covers: true,
    matched: ["original site"],
    missing: [],
  };
  const listing = {
    source: "original-catalog",
    name: "Original skill",
    listingUrl: "https://example.test/original-skill",
    description: "Original listing details",
    provider: "Original provider",
    repo: "github.com/example-org/skills",
    path: "skills/original",
    sourceVersion: "1.0.0",
    scores: [{ label: "Original score", value: 7 }],
    official: { basis: "original basis" },
    tags: ["original-tag"],
    categories: ["original-category"],
  };
  const merged = {
    id: "skill-original",
    name: "Original skill",
    origin: { repo: "github.com/example-org/skills", path: "skills/original" },
    foundOn: ["original-catalog"],
    listings: [listing],
  };
  const combined = { results: [merged], moreSources: [], skipped: [] };
  const belts = {
    matches: [beltMatch],
    next: "offer-belt",
    message: "Found a belt.",
    publicUnavailable: false,
  };
  return { beltMatch, combined, listing, merged, belts };
}

function makeSnapshot(inputs, text) {
  return buildSearchSelection({
    text,
    combined: inputs.combined,
    belts: inputs.belts,
    respondingSources: 1,
  });
}

async function select(snapshot, action, id, expected) {
  const received = [];
  const outcome = await selectSearchResult({
    requestId: "request-1",
    values:
      action === "belt"
        ? { action: ["view-belt"], belt: [id] }
        : { action: ["pick-items"], item: [id] },
    snapshot,
    resolveItems: (target) => {
      received.push({ phase: "resolve", target });
      const name =
        target.kind === "belt" ? target.row.name : target.rows[0].name;
      return {
        ok: true,
        value: {
          name,
          items: [
            {
              id: `resolved-${id}`,
              kind: "skill",
              name,
              provider: "Snapshot provider",
              trust: "Trust not known",
              tokens: 20,
            },
          ],
        },
      };
    },
    previewScore: (request) => {
      received.push({ phase: "preview", target: request.target });
      return {
        score: {
          totalContext: 1000,
          usedContext: 20,
          remainingContext: 980,
          percentUsed: 2,
          level: "good",
        },
        estimate: false,
        personPresent: true,
      };
    },
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.beltInput.name, expected.name);
  assert.match(renderNodes(outcome.view.body), new RegExp(expected.name));
  assert.equal(received.length, 2);
  assert.deepEqual(received[0].target, expected.target);
  assert.deepEqual(received[1].target, expected.target);
  return outcome;
}

test("selection resolution uses the data captured before a later search", async () => {
  const inputs = makeInputs();
  const original = makeSnapshot(inputs, "original search");
  const originalBeltTarget = {
    kind: "belt",
    id: "belt-original",
    row: original.rows.find((row) => row.id === "belt-original"),
    match: structuredClone(inputs.beltMatch),
  };
  const originalItemTarget = {
    kind: "items",
    ids: ["skill-original"],
    rows: [original.rows.find((row) => row.id === "skill-original")],
    listings: [structuredClone(inputs.merged)],
  };

  inputs.beltMatch.candidate.entry.version = "2.0.0";
  inputs.beltMatch.candidate.entry.description = "Revised belt details";
  inputs.beltMatch.candidate.entry.provider.value = "Revised belt provider";
  inputs.beltMatch.candidate.entry.sources.value[0] = "revised-belt-source";
  inputs.beltMatch.candidate.entry.tasks.value[0].object = "revised site";
  inputs.listing.sourceVersion = "2.0.0";
  inputs.listing.source = "revised-catalog";
  inputs.listing.description = "Revised listing details";
  inputs.listing.scores[0].label = "Revised score";
  inputs.listing.official.basis = "revised basis";
  inputs.listing.tags[0] = "revised-tag";
  inputs.merged.origin.repo = "github.com/revised-org/skills";
  inputs.merged.foundOn[0] = "revised-catalog";
  const revised = makeSnapshot(inputs, "revised search");

  assert.equal(
    original.rows.find((row) => row.id === "belt-original").name,
    "Original belt",
  );
  assert.equal(
    revised.rows.find((row) => row.id === "belt-original").name,
    "Original belt",
  );
  assert.deepEqual(
    original.rows.find((row) => row.id === "skill-original").sources,
    ["original-catalog"],
  );
  assert.deepEqual(
    revised.rows.find((row) => row.id === "skill-original").sources,
    ["revised-catalog"],
  );

  const originalBelt = await select(original, "belt", "belt-original", {
    name: "Original belt",
    target: originalBeltTarget,
  });
  const revisedBeltTarget = {
    kind: "belt",
    id: "belt-original",
    row: revised.rows.find((row) => row.id === "belt-original"),
    match: structuredClone(inputs.beltMatch),
  };
  const revisedBelt = await select(revised, "belt", "belt-original", {
    name: "Original belt",
    target: revisedBeltTarget,
  });
  assert.equal(originalBelt.beltInput.name, "Original belt");
  assert.equal(revisedBelt.beltInput.name, "Original belt");

  const originalItem = await select(original, "item", "skill-original", {
    name: "Original skill",
    target: originalItemTarget,
  });
  const revisedItemTarget = {
    kind: "items",
    ids: ["skill-original"],
    rows: [revised.rows.find((row) => row.id === "skill-original")],
    listings: [structuredClone(inputs.merged)],
  };
  const revisedItem = await select(revised, "item", "skill-original", {
    name: "Original skill",
    target: revisedItemTarget,
  });
  assert.equal(originalItem.beltInput.name, "Original skill");
  assert.equal(revisedItem.beltInput.name, "Original skill");
});
