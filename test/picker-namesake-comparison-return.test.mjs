import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { createSearchPickerActionLoop } from "../packages/picker/src/search-picker-action-loop.ts";
import {
  pickerNamesakeComparisonReturn,
  PICKER_NAMESAKE_COMPARE_ACTION,
  PICKER_NAMESAKE_RETURN_ACTION,
} from "../packages/picker/src/picker-namesake-comparison-return.ts";

const rows = [
  {
    id: "skill-one",
    kind: "skill",
    name: "Shared label",
    description: "A skill",
    provider: "Skill provider",
    sources: ["catalog-a"],
    trust: "Reviewed",
    scores: [{ source: "catalog-a", label: "Match", value: 8, max: 10 }],
  },
  {
    id: "tool-one",
    kind: "tool",
    name: "Shared label",
    description: "A tool",
    provider: "Tool provider",
    sources: ["catalog-b"],
    trust: "Unknown",
    scores: [{ source: "catalog-b", label: "Match", value: 62, max: 100 }],
  },
];
function snapshot(text, currentRows = rows, stateName = "results") {
  const state = {
    state: stateName,
    text,
    rows: currentRows,
    skipped:
      stateName === "offline"
        ? [{ source: "catalog-c", reason: "offline", message: "Offline" }]
        : [],
  };
  return {
    text,
    rows: currentRows,
    skipped: state.skipped,
    state,
    view: { title: "Search", body: [], announcement: null },
    skillsById: new Map(
      currentRows
        .filter((row) => row.kind === "skill")
        .map((row) => [row.id, { id: row.id }]),
    ),
    beltsById: new Map(),
  };
}
const resolveItems = (target) => ({
  ok: true,
  value: {
    name: "Preview",
    items: [
      {
        id: target.id,
        kind: target.kind,
        name: target.id,
        provider: "Provider",
        trust: "Unknown",
        tokens: 10,
      },
    ],
  },
});
const previewScore = () => ({
  score: calculateLoadScore({
    items: [{ kind: "skill", tokens: 10, loaded: true }],
    totalContext: 10000,
  }),
  estimate: false,
  personPresent: true,
});
function makeLoop(search) {
  return pickerNamesakeComparisonReturn(
    createSearchPickerActionLoop({ search, resolveItems, previewScore }),
  );
}
const html = (loop) => renderNodes(loop.currentView().body);

test("opens the rendered same-name comparison and returns with the exact selection", async () => {
  const loop = makeLoop((text) => snapshot(text));
  await loop.actions.search({ text: ["shared"] });
  let output = html(loop);
  assert.match(output, /Compare same-name results for Shared label/);
  await loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["tool-one"],
  });
  await loop.actions["search-picker-back"]({ action: ["search-picker-back"] });
  await loop.actions[PICKER_NAMESAKE_COMPARE_ACTION]({
    action: [PICKER_NAMESAKE_COMPARE_ACTION],
    id: ["skill-one"],
  });
  output = html(loop);
  assert.match(output, /Skill provider/);
  assert.match(output, /Tool provider/);
  assert.match(output, /Match 8 \/ 10/);
  assert.match(output, /Match 62 \/ 100/);
  assert.match(output, /Selected/);
  await loop.actions[PICKER_NAMESAKE_RETURN_ACTION]({
    action: [PICKER_NAMESAKE_RETURN_ACTION],
  });
  output = html(loop);
  assert.match(output, /value="tool-one"[^>]*checked/);
  assert.doesNotMatch(output, /value="skill-one"[^>]*checked/);
});

test("uses refreshed reordered offline rows and reports a disappeared namesake without moving selection", async () => {
  let latest = snapshot("shared");
  const loop = makeLoop(() => latest);
  await loop.actions.search({ text: ["shared"] });
  await loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["tool-one"],
  });
  await loop.actions["search-picker-back"]({ action: ["search-picker-back"] });
  await loop.actions[PICKER_NAMESAKE_COMPARE_ACTION]({
    action: [PICKER_NAMESAKE_COMPARE_ACTION],
    id: ["skill-one"],
  });
  latest = snapshot(
    "shared",
    [
      rows[1],
      {
        ...rows[0],
        provider: "Updated skill provider",
        trust: "Community reviewed",
        sources: ["catalog-new"],
        scores: [{ source: "catalog-new", label: "Current", value: 3, max: 5 }],
      },
    ],
    "offline",
  );
  await loop.actions.search({ text: ["shared"] });
  let output = html(loop);
  assert.match(output, /Updated skill provider/);
  assert.match(output, /Current 3 \/ 5/);
  assert.match(output, /You are offline|Offline/);
  assert.match(output, /Selected/);

  latest = snapshot("shared", [rows[1]], "results");
  await loop.actions.search({ text: ["shared"] });
  output = html(loop);
  assert.match(output, /previously compared result is no longer/);
  assert.match(output, /Selection remains attached to its original result/);
  await loop.actions[PICKER_NAMESAKE_RETURN_ACTION]({
    action: [PICKER_NAMESAKE_RETURN_ACTION],
  });
  output = html(loop);
  assert.match(output, /value="tool-one"[^>]*checked/);
  assert.doesNotMatch(output, /value="skill-one"[^>]*checked/);
});

test("reports the transition to no results while comparing", async () => {
  let latest = snapshot("shared");
  const loop = makeLoop(() => latest);
  await loop.actions.search({ text: ["shared"] });
  await loop.actions[PICKER_NAMESAKE_COMPARE_ACTION]({
    action: [PICKER_NAMESAKE_COMPARE_ACTION],
    id: ["skill-one"],
  });
  latest = snapshot("shared", [], "results");
  await loop.actions.search({ text: ["shared"] });
  assert.match(html(loop), /No current results remain for Shared label/);
  assert.match(html(loop), /Selection remains attached to its original result/);
});
