import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import {
  mapSkillsDirectoryMainApiResponse,
  mapSkillsDirectoryRegistryResponse,
} from "../packages/connectors/src/skills-directory-response.ts";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";

const directoryFixture = JSON.parse(
  await readFile(
    new URL("./fixtures/sources/skills-directory.json", import.meta.url),
    "utf8",
  ),
);
const skillsmpFixture = JSON.parse(
  await readFile(
    new URL("./fixtures/sources/skillsmp.json", import.meta.url),
    "utf8",
  ),
);
const missingAccess = directoryFixture.exchanges.find((exchange) =>
  exchange.purpose.includes("v1 endpoint without a key"),
).response;
const registryBody = directoryFixture.exchanges.find(
  (exchange) => exchange.purpose === "search, registry endpoint",
).response.body;

const peerConnector = createSkillsmpConnector({
  fetch: createReplayFetch(skillsmpFixture),
});

function directoryConnector(answer) {
  return {
    source: "skills-directory",
    async search() {
      return answer;
    },
  };
}

function unavailable(source) {
  return {
    source,
    async search() {
      return {
        ok: false,
        kind: "offline",
        message: "Fixture source is offline.",
      };
    },
  };
}

function pickerRows(outcome) {
  return combineSearchResults(outcome).results.map((result, index) => {
    const listing = result.listings[0];
    return {
      id: `fixture-${index}`,
      kind: "skill",
      name: listing.name,
      description: listing.description,
      provider: listing.provider ?? null,
      sources: result.foundOn,
      trust: "unknown",
      scores: listing.scores.map((score) => ({
        ...score,
        source: listing.source,
      })),
    };
  });
}

async function search(sources) {
  return await searchAllSources(
    sources,
    { text: "pdf", limit: 5 },
    { timeLimitMs: 1000 },
  );
}

test("missing directory access is explained, preserves peer results, and clears on recovery", async () => {
  const mappedMissingAccess = mapSkillsDirectoryMainApiResponse(missingAccess);
  assert.equal(mappedMissingAccess.ok, false);
  assert.equal(mappedMissingAccess.kind, "sign-in-needed");
  assert.match(mappedMissingAccess.message, /skipped/i);
  assert.match(mappedMissingAccess.message, /user API key/i);
  assert.doesNotMatch(mappedMissingAccess.message, /https?:\/\//i);
  assert.doesNotMatch(mappedMissingAccess.message, /bearer|x-api-key|header/i);

  const mixed = await search([
    directoryConnector(mappedMissingAccess),
    peerConnector,
  ]);
  assert.equal(mixed.found.length, 1);
  assert.equal(mixed.found[0].source, "skillsmp");
  assert.equal(mixed.skipped.length, 1);
  assert.deepEqual(mixed.skipped[0], {
    source: "skills-directory",
    reason: "sign-in-needed",
    message: "Source requires sign-in.",
  });

  const mixedView = searchView(
    searchStateFrom(
      "pdf",
      pickerRows(mixed),
      mixed.skipped,
      mixed.found.length,
    ),
  );
  const mixedHtml = renderNodes(mixedView.body);
  assert.match(mixedHtml, /skills-directory: Sign-in needed/);
  assert.match(mixedHtml, /example-skill-1/);
  assert.match(mixedView.announcement ?? "", /3 results, 1 skipped source/);

  const allUnavailable = await search([
    directoryConnector(mappedMissingAccess),
    unavailable("skillsmp"),
  ]);
  assert.equal(allUnavailable.found.length, 0);
  assert.deepEqual(
    allUnavailable.skipped.map(({ source }) => source),
    ["skills-directory", "skillsmp"],
  );
  const unavailableView = searchView(
    searchStateFrom(
      "pdf",
      pickerRows(allUnavailable),
      allUnavailable.skipped,
      allUnavailable.found.length,
    ),
  );
  const unavailableHtml = renderNodes(unavailableView.body);
  assert.match(unavailableHtml, /skills-directory: Sign-in needed/);
  assert.match(unavailableHtml, /skillsmp: Offline/);
  assert.match(unavailableHtml, /No results from the sources that responded/);

  const recovered = await search([
    directoryConnector(mapSkillsDirectoryRegistryResponse(registryBody)),
    unavailable("skillsmp"),
  ]);
  assert.equal(recovered.found.length, 1);
  assert.equal(recovered.found[0].source, "skills-directory");
  assert.deepEqual(
    recovered.skipped.map(({ source }) => source),
    ["skillsmp"],
  );
  const recoveredHtml = renderNodes(
    searchView(
      searchStateFrom(
        "pdf",
        pickerRows(recovered),
        recovered.skipped,
        recovered.found.length,
      ),
    ).body,
  );
  assert.doesNotMatch(recoveredHtml, /skills-directory: Sign-in needed/);
  assert.match(recoveredHtml, /example-skill-1/);
  assert.match(recoveredHtml, /skills-directory: GitHub stars 10/);
  assert.doesNotMatch(recoveredHtml, /GitHub stars [A-F](?:\b|\s*\/)/i);
});
