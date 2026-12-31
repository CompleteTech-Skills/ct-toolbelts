import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  mapSkillsDirectoryMainApiResponse,
  mapSkillsDirectoryRegistryResponse,
} from "../packages/connectors/src/skills-directory-response.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { buildSearchSelection } from "../packages/picker/src/search-result-selection.ts";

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
const registryResponse = directoryFixture.exchanges.find(
  (exchange) => exchange.purpose === "search, registry endpoint",
).response.body;
const missingKeyResponse = directoryFixture.exchanges.find((exchange) =>
  exchange.purpose.includes("v1 endpoint without a key"),
).response;
const skillsmpResponse = skillsmpFixture.exchanges.find(
  (exchange) => exchange.purpose === "search",
).response.body.data.skills[0];

test("Skills Directory evidence survives mapping, cross-source merge, and picker rendering", () => {
  const body = structuredClone(registryResponse);
  body.skills[0].stars = 0;
  body.skills[0].verified = true;
  // These fields are not provided by the saved registry response and must not
  // be invented from other listing fields or the verified marker.
  body.skills[0].grade = "A";
  body.skills[0].securityGrade = "A";
  delete body.skills[1].stars;

  const directory = mapSkillsDirectoryRegistryResponse(body);
  assert.equal(directory.ok, true);
  assert.equal(directory.results[0].scores[0].value, 0);
  assert.deepEqual(directory.results[1].scores, []);
  assert.equal("official" in directory.results[0], false);
  assert.equal("grade" in directory.results[0], false);
  assert.equal(
    directory.results[0].scores.some((score) =>
      /grade|security/i.test(score.label),
    ),
    false,
  );

  const matchingSkillsmpListing = {
    source: "skillsmp",
    name: skillsmpResponse.name,
    listingUrl: skillsmpResponse.skillUrl,
    repo: "github.com/example-org-1/example-skills",
    scores: [{ label: "GitHub stars", value: skillsmpResponse.stars }],
  };
  const combined = combineSearchResults({
    found: [
      { source: "skills-directory", results: directory.results, more: false },
      { source: "skillsmp", results: [matchingSkillsmpListing], more: false },
    ],
    skipped: [],
  });
  assert.equal(combined.results.length, 3);
  const merged = combined.results.find(
    (result) => result.name === "example-skill-1",
  );
  assert.ok(merged);
  assert.deepEqual(merged.foundOn, ["skills-directory", "skillsmp"]);
  const directoryListing = merged.listings.find(
    (listing) => listing.source === "skills-directory",
  );
  assert.equal(
    directoryListing?.listingUrl,
    "https://www.skillsdirectory.com/skills/example-org-1-example-skill-1",
  );

  const missingKey = mapSkillsDirectoryMainApiResponse(missingKeyResponse);
  assert.equal(missingKey.ok, false);
  assert.equal(missingKey.kind, "sign-in-needed");
  const partial = combineSearchResults({
    found: [
      { source: "skillsmp", results: [matchingSkillsmpListing], more: false },
    ],
    skipped: [
      {
        source: "skills-directory",
        reason: missingKey.kind,
        message: missingKey.message,
      },
    ],
  });
  const snapshot = buildSearchSelection({
    text: "pdf",
    combined,
    respondingSources: 2,
  });
  const row = snapshot.rows.find(
    (candidate) => candidate.name === "example-skill-1",
  );
  assert.ok(row);
  assert.deepEqual(
    row.scores.map(({ source, value }) => ({ source, value })),
    [
      { source: "skills-directory", value: 0 },
      { source: "skillsmp", value: 10 },
    ],
  );
  const partialSnapshot = buildSearchSelection({
    text: "pdf",
    combined: partial,
    respondingSources: 1,
  });
  assert.equal(partialSnapshot.skipped[0].reason, "sign-in-needed");

  const html = renderNodes(snapshot.view.body);
  const partialHtml = renderNodes(partialSnapshot.view.body);
  assert.match(html, /skills-directory: GitHub stars 0/);
  assert.match(html, /skillsmp: GitHub stars 10/);
  assert.match(partialHtml, /skills-directory: Sign-in needed/);
  assert.doesNotMatch(html, /grade\s+A|official/i);
});
