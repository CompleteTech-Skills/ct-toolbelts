import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { selectSearchResult } from "../packages/picker/src/search-result-selection.ts";
import {
  readPicks,
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";
import {
  returnToSearchResults,
  startSearchPreviewReturn,
  updateSearchPreviewReturn,
} from "../packages/picker/src/search-preview-return.ts";

const skill = {
  id: "skill-1",
  kind: "skill",
  name: "Lint helper",
  description: "Checks formatting rules.",
  provider: "Example Org",
  sources: ["skills.sh"],
  trust: "Trust not known",
  scores: [],
};

const belt = {
  id: "belt-1",
  kind: "belt",
  name: "Web belt",
  provider: "Example Org",
  sources: ["local"],
  trust: "Trust not known",
  scores: [],
};

function snapshot(rows) {
  const text = "lint";
  const skipped = [];
  const state = searchStateFrom(text, rows, skipped, 1);
  return {
    text,
    rows,
    skipped,
    state,
    view: searchView(state),
    skillsById: new Map(
      rows.filter((row) => row.kind === "skill").map((row) => [row.id, {}]),
    ),
    beltsById: new Map(),
  };
}

function checked(html, id) {
  return new RegExp(`value="${id}"[^>]* checked`).test(html);
}

function scoreResult(request) {
  return {
    score: calculateLoadScore({
      items: request.items.map((item) => ({
        kind: item.kind,
        tokens: item.tokens ?? 0,
        loaded: true,
      })),
      totalContext: 10000,
    }),
    estimate: true,
    personPresent: true,
  };
}

test("a completed empty refresh clears picks before rows with reused IDs return", async () => {
  const populated = snapshot([skill, belt]);
  let saved = updateSearchPreviewReturn(
    startSearchPreviewReturn(populated),
    populated,
    { action: ["pick-items"], item: [skill.id] },
  );

  const direct = returnToSearchResults(populated, saved);
  const directHtml = renderNodes(searchView(direct).body);
  assert.equal(checked(directHtml, skill.id), true);
  assert.equal(checked(directHtml, belt.id), false);
  assert.deepEqual(readPicks({ item: [skill.id] }, direct.rows), {
    ok: true,
    ids: [skill.id],
  });

  const empty = snapshot([]);
  const emptyReturn = returnToSearchResults(empty, saved);
  const emptyHtml = renderNodes(searchView(emptyReturn).body);
  assert.match(emptyHtml, /No results/);
  assert.equal(readPicks({ item: [] }, emptyReturn.rows).ok, false);
  saved = updateSearchPreviewReturn(saved, empty, {
    action: ["view-belt"],
    belt: [belt.id],
  });

  const recovered = snapshot([{ ...skill }, { ...belt }]);
  const recoveredState = returnToSearchResults(recovered, saved);
  const recoveredHtml = renderNodes(searchView(recoveredState).body);
  assert.equal(checked(recoveredHtml, skill.id), false);
  assert.equal(checked(recoveredHtml, belt.id), false);
  assert.equal(readPicks({ item: [] }, recoveredState.rows).ok, false);

  let scorePreviewCalls = 0;
  const lostChoice = await selectSearchResult({
    requestId: "after-empty-refresh",
    values: { action: ["pick-items"] },
    snapshot: recovered,
    resolveItems: () => {
      throw new Error("unselected rows must not be resolved");
    },
    previewScore: (request) => {
      scorePreviewCalls += 1;
      return scoreResult(request);
    },
  });
  assert.equal(lostChoice.ok, false);
  assert.equal(scorePreviewCalls, 0);

  let directPreviewCalls = 0;
  const selectedChoice = await selectSearchResult({
    requestId: "direct-return",
    values: { action: ["pick-items"], item: [skill.id] },
    snapshot: populated,
    resolveItems: (target) => ({
      ok: true,
      value: {
        name: "Lint belt",
        items: target.ids.map((id) => ({
          id,
          kind: "skill",
          name: skill.name,
          provider: skill.provider,
          trust: skill.trust,
          tokens: 120,
        })),
      },
    }),
    previewScore: (request) => {
      directPreviewCalls += 1;
      return scoreResult(request);
    },
  });
  assert.equal(selectedChoice.ok, true);
  assert.equal(directPreviewCalls, 1);
  assert.deepEqual(selectedChoice.target.ids, [skill.id]);
});
