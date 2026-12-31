import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { rankBelts } from "../packages/core/src/belt-search.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { findRetained } from "../packages/picker/src/retained-items.ts";
import { composeRetainedSearchView } from "../packages/picker/src/retained-search-badges.ts";
import {
  returnToSearchResults,
  startSearchPreviewReturn,
} from "../packages/picker/src/search-preview-return.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";

function makeListing(name, path) {
  return {
    source: "skills.sh",
    name,
    listingUrl: `https://skills.sh/example/${path}`,
    repo: "github.com/example-org/search-skills",
    path: `skills/${path}`,
    description: `Helps with ${path}.`,
    scores: [{ label: "Stars", value: 7 }],
  };
}

function makeBelt() {
  return {
    source: "saved",
    entry: {
      id: "belt:shared-name",
      name: "Shared name",
      description: "A belt with the same label.",
      kind: { value: "belt", origin: "stated" },
      tasks: {
        value: [{ verb: "format", object: "documents" }],
        origin: "stated",
      },
      provider: { value: "Example Team", origin: "stated" },
      sources: { value: ["saved-belts"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    },
  };
}

function retainedSnapshot(includeSkill) {
  const items = [
    {
      id: '["tool","shared-server","Shared name"]',
      kind: "tool",
      name: "Shared name",
      tokens: 240,
      loaded: false,
      inContext: true,
    },
  ];
  if (includeSkill) {
    items.push({
      id: '["skill","Shared name"]',
      kind: "skill",
      name: "Shared name",
      tokens: 800,
      loaded: false,
      inContext: true,
    });
  }
  return { staying: findRetained(items) };
}

function renderComposed(snapshot, retained, resultToUsageIds) {
  return composeRetainedSearchView({
    searchState: snapshot.state,
    retainedSnapshot: retained,
    resultToUsageIds,
    newSession: { supported: true },
  });
}

test("retained kind identity survives filtered belt preview and return, then clears with context", async () => {
  const combined = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: [
          makeListing("Shared name", "shared-name"),
          makeListing("Fresh skill", "fresh-skill"),
        ],
      },
    ],
    skipped: [],
  });
  const belts = rankBelts(["format documents"], [makeBelt()]);
  const snapshot = buildSearchSelection({
    text: "shared",
    combined,
    belts: {
      matches: belts,
      next: "offer-belt",
      message: "Found a matching belt.",
      publicUnavailable: false,
    },
    respondingSources: 1,
  });
  const skill = snapshot.rows.find(
    (row) => row.kind === "skill" && row.name === "Shared name",
  );
  const otherSkill = snapshot.rows.find((row) => row.name === "Fresh skill");
  const tool = {
    id: "tool:shared-name",
    kind: "tool",
    name: "Shared name",
    provider: "Example Team",
    sources: ["local-tools"],
    trust: "Trust not known",
    scores: [],
  };
  const belt = snapshot.rows.find((row) => row.kind === "belt");
  assert.ok(skill);
  assert.ok(otherSkill);
  assert.ok(belt);
  const mixedSnapshot = {
    ...snapshot,
    rows: [belt, skill, tool, otherSkill],
    state: {
      ...snapshot.state,
      rows: [belt, skill, tool, otherSkill],
    },
  };
  const retained = retainedSnapshot(true);
  const retainedSkillId = retained.staying.find(
    (item) => item.kind === "skill",
  ).id;
  const resultToUsageIds = {
    [skill.id]: retainedSkillId,
    [tool.id]: retainedSkillId,
    [belt.id]: retainedSkillId,
  };

  const mixed = renderComposed(mixedSnapshot, retained, resultToUsageIds);
  const mixedHtml = renderNodes(mixed.view.body);
  assert.deepEqual(
    mixed.matched.map((match) => match.resultId),
    [skill.id],
  );
  assert.match(mixedHtml, /id="result-retained-1"/);
  assert.doesNotMatch(mixedHtml, /id="result-retained-0"/);
  assert.doesNotMatch(mixedHtml, /id="result-retained-2"/);
  assert.match(mixedHtml, /id="pick-items-form"/);
  assert.match(mixedHtml, /name="belt" value="belt:shared-name"/);
  assert.equal((mixedHtml.match(/value="new-session"/g) ?? []).length, 1);
  assert.match(
    mixed.view.announcement ?? "",
    /Still in the conversation: skill Shared name\./,
  );

  const toolFiltered = {
    ...mixedSnapshot,
    state: {
      ...mixedSnapshot.state,
      rows: mixedSnapshot.rows.filter((row) => row.kind === "tool"),
    },
  };
  const toolFilteredView = renderComposed(
    toolFiltered,
    retained,
    resultToUsageIds,
  );
  assert.deepEqual(toolFilteredView.matched, []);
  assert.doesNotMatch(renderNodes(toolFilteredView.view.body), /new-session/);
  assert.match(toolFilteredView.view.announcement ?? "", /1 result/);

  const beltFiltered = {
    ...mixedSnapshot,
    state: {
      ...mixedSnapshot.state,
      rows: mixedSnapshot.rows.filter((row) => row.kind === "belt"),
    },
  };
  const beltFilteredView = renderComposed(
    beltFiltered,
    retained,
    resultToUsageIds,
  );
  assert.deepEqual(beltFilteredView.matched, []);
  assert.match(
    renderNodes(beltFilteredView.view.body),
    /name="belt" value="belt:shared-name"/,
  );
  assert.doesNotMatch(
    renderNodes(beltFilteredView.view.body),
    /result-retained-/,
  );
  const preview = await selectSearchResult({
    requestId: "retained-kind-preview",
    values: { action: ["view-belt"], belt: [belt.id] },
    snapshot: mixedSnapshot,
    resolveItems: (target) => ({
      ok: true,
      value: {
        name: target.row.name,
        items: [
          {
            id: "preview-tool",
            kind: "tool",
            name: "Preview tool",
            provider: "Example Team",
            trust: "Trust not known",
            tokens: 500,
          },
        ],
      },
    }),
    previewScore: () => ({
      score: {
        itemCount: 1,
        tokensUsed: 500,
        totalContext: 10000,
        percentUsed: 5,
        score: 3,
        display: "3",
        level: "good",
      },
      estimate: false,
      personPresent: true,
    }),
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.target.kind, "belt");
  assert.match(renderNodes(preview.view.body), /Preview tool/);

  const returned = returnToSearchResults(
    mixedSnapshot,
    startSearchPreviewReturn(mixedSnapshot),
  );
  const returnedSnapshot = { ...mixedSnapshot, state: returned };
  const returnedView = renderComposed(
    returnedSnapshot,
    retained,
    resultToUsageIds,
  );
  const returnedHtml = renderNodes(returnedView.view.body);
  assert.match(returnedHtml, /id="result-retained-1"/);
  assert.match(returnedHtml, /id="pick-items-form"/);
  assert.equal((returnedHtml.match(/value="new-session"/g) ?? []).length, 1);
  assert.match(
    returnedView.view.announcement ?? "",
    /Still in the conversation/,
  );

  const noLongerRetained = renderComposed(
    returnedSnapshot,
    retainedSnapshot(false),
    resultToUsageIds,
  );
  const clearedHtml = renderNodes(noLongerRetained.view.body);
  assert.deepEqual(noLongerRetained.matched, []);
  assert.doesNotMatch(clearedHtml, /result-retained-/);
  assert.doesNotMatch(clearedHtml, /new-session/);
  assert.match(clearedHtml, /id="pick-items-form"/);
  assert.match(clearedHtml, /id="result-1"/);
  assert.match(clearedHtml, /id="result-2"/);
  assert.match(clearedHtml, /id="result-3"/);
  assert.equal(
    noLongerRetained.view.announcement,
    "4 results, 0 skipped sources.",
  );
});
