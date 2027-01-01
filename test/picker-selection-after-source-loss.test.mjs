import test from "node:test";
import assert from "node:assert/strict";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";

const SURVIVING_REPO = "github.com/example-org/site-skills";
const LOST_NAME = "Site check";

function listing(source, name, repo, path) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${path}`,
    description: `${name} fixture from ${source}.`,
    repo,
    path,
    scores: [],
  };
}

function snapshot({ found, skipped = [] }) {
  return buildSearchSelection({
    text: "site check",
    combined: combineSearchResults({ found, skipped }),
    respondingSources: found.length,
  });
}

function renderedItems(searchSnapshot) {
  const html = renderNodes(searchSnapshot.view.body);
  const ids = [
    ...html.matchAll(
      /<input\b(?=[^>]*\btype="checkbox")(?=[^>]*\bname="item")(?=[^>]*\bvalue="([^"]+)")[^>]*>/g,
    ),
  ].map((match) => match[1]);
  return searchSnapshot.rows.map((row, index) => ({
    id: ids[index],
    name: row.name,
  }));
}

test("pending multi-item picks require correction after a source drops out", async () => {
  const first = snapshot({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: [
          listing("skills.sh", "Useful skill", SURVIVING_REPO, "skills/useful"),
        ],
      },
      {
        source: "skillsmp",
        more: false,
        results: [
          listing("skillsmp", "Useful skill", SURVIVING_REPO, "skills/useful"),
        ],
      },
      {
        source: "agentskill.sh",
        more: false,
        results: [
          listing(
            "agentskill.sh",
            LOST_NAME,
            "github.com/old-org/old-skills",
            "skills/site-check",
          ),
        ],
      },
    ],
  });
  const firstItems = renderedItems(first);
  const earlierSurvivor = firstItems.find(
    (item) => item.name === "Useful skill",
  );
  const earlierLost = firstItems.find((item) => item.name === LOST_NAME);
  assert.ok(earlierSurvivor && earlierLost);
  const earlierPicks = [earlierSurvivor.id, earlierLost.id];

  const current = snapshot({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: [
          listing("skills.sh", "Useful skill", SURVIVING_REPO, "skills/useful"),
        ],
      },
      {
        source: "skillsmp",
        more: false,
        results: [
          // Same repo/path retains the first snapshot's identity through a duplicate.
          listing("skillsmp", "Useful skill", SURVIVING_REPO, "skills/useful"),
          // Same display name, different repository and path: a distinct identity.
          listing(
            "skillsmp",
            LOST_NAME,
            "github.com/new-org/new-skills",
            "skills/site-check",
          ),
        ],
      },
    ],
    skipped: [
      {
        source: "agentskill.sh",
        reason: "timeout",
        message: "Timed out after the search started.",
      },
    ],
  });

  const currentHtml = renderNodes(current.view.body);
  const currentItems = renderedItems(current);
  const currentIds = currentItems.map((item) => item.id);
  const currentSurvivor = currentItems.find(
    (item) => item.name === "Useful skill",
  );
  const currentReplacement = currentItems.find(
    (item) => item.name === LOST_NAME,
  );
  assert.ok(currentSurvivor && currentReplacement);
  assert.equal(currentSurvivor.id, earlierSurvivor.id);
  assert.notEqual(currentReplacement.id, earlierLost.id);
  assert.match(currentHtml, /agentskill\.sh: Timed out/);

  const resolverCalls = [];
  const previewCalls = [];
  const resolveItems = (target) => {
    resolverCalls.push(target);
    return {
      ok: true,
      value: {
        name: "Corrected selection",
        items: target.ids.map((id) => ({
          id: `${id}:resolved`,
          kind: "skill",
          name: target.rows.find((row) => row.id === id).name,
          provider: "fixture",
          trust: "Trust not known",
          tokens: id === currentIds[0] ? 200 : 500,
        })),
      },
    };
  };
  const previewScore = (request) => {
    previewCalls.push(request);
    return {
      score: calculateLoadScore({
        items: request.items.map((item) => ({
          kind: item.kind,
          tokens: item.tokens,
          loaded: true,
        })),
        totalContext: 10_000,
      }),
      estimate: true,
      personPresent: true,
    };
  };

  const stale = await selectSearchResult({
    requestId: "req-stale-picks",
    values: { action: ["pick-items"], item: earlierPicks },
    snapshot: current,
    resolveItems,
    previewScore,
  });
  assert.equal(stale.ok, false);
  assert.match(stale.message, /Unknown item:/);
  assert.equal(resolverCalls.length, 0);
  assert.equal(previewCalls.length, 0);

  // The rendered current view supplies the corrected pair. The replacement's
  // equal display name does not revive the lost identity; it has its own id.
  const correctedPicks = currentIds;
  assert.notDeepEqual(correctedPicks, earlierPicks);
  assert.ok(correctedPicks.includes(currentSurvivor.id));
  assert.ok(correctedPicks.includes(currentReplacement.id));
  const corrected = await selectSearchResult({
    requestId: "req-corrected-picks",
    values: { action: ["pick-items"], item: correctedPicks },
    snapshot: current,
    resolveItems,
    previewScore,
  });

  assert.equal(corrected.ok, true);
  assert.equal(resolverCalls.length, 1);
  assert.equal(previewCalls.length, 1);
  assert.deepEqual(resolverCalls[0].ids, correctedPicks);
  assert.deepEqual(previewCalls[0].target.ids, correctedPicks);
  assert.deepEqual(
    previewCalls[0].items.map((item) => item.id),
    correctedPicks.map((id) => `${id}:resolved`),
  );
  assert.deepEqual(
    corrected.beltInput.items.map((item) => item.id),
    correctedPicks.map((id) => `${id}:resolved`),
  );
});
