import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { createSearchPickerActionLoop } from "../packages/picker/src/search-picker-action-loop.ts";

const item = {
  id: "skill-check",
  kind: "skill",
  name: "Link checker",
  description: "Checks links.",
  provider: "Example Org",
  sources: ["skills.sh"],
  trust: "Trust not known",
  scores: [{ source: "skills.sh", label: "Stars", value: 12 }],
};
const belt = {
  id: "belt-check",
  kind: "belt",
  name: "Website checks",
  description: "Checks a website.",
  provider: "Example Org",
  sources: ["saved"],
  trust: "Local",
  scores: [],
};

function snapshot(text, rows = [belt, item], skipped = [], state = "results") {
  const searchState =
    state === "offline"
      ? { state, text, rows, skipped }
      : { state: "results", text, rows, skipped };
  return {
    text,
    rows,
    skipped,
    state: searchState,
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

const resolved = (target) => ({
  ok: true,
  value: {
    name: target.kind === "belt" ? "Website checks" : "Link checker",
    items: [
      {
        id: "resolved-check",
        kind: "skill",
        name: "Link checker",
        provider: "Example Org",
        trust: "Trust not known",
        tokens: 40,
      },
    ],
  },
});
const previewScore = () => ({
  score: calculateLoadScore({
    items: [{ kind: "skill", tokens: 40, loaded: true }],
    totalContext: 10000,
  }),
  estimate: false,
  personPresent: true,
});

test("search action loop renders lifecycle states and recovers on a new query", async () => {
  let searches = 0;
  const loop = createSearchPickerActionLoop({
    search: async (text) => {
      searches += 1;
      if (text === "broken") throw new Error("offline now");
      return snapshot(
        text,
        [item],
        text === "mixed"
          ? [{ source: "catalog", reason: "timeout", message: "late" }]
          : [],
      );
    },
    resolveItems: resolved,
    previewScore,
  });

  assert.match(renderNodes(loop.currentView().body), /Enter a search term/);
  await loop.actions.search({ text: ["mixed"] });
  assert.match(renderNodes(loop.currentView().body), /Partial results/);
  assert.match(renderNodes(loop.currentView().body), /catalog: Timed out/);
  assert.match(renderNodes(loop.currentView().body), /Example Org/);
  assert.match(renderNodes(loop.currentView().body), /Checks links\./);
  assert.match(renderNodes(loop.currentView().body), /skills\.sh: Stars 12/);

  await loop.actions.search({ text: ["broken"] });
  assert.match(renderNodes(loop.currentView().body), /offline now/);
  await loop.actions.search({ text: ["recovered"] });
  assert.match(renderNodes(loop.currentView().body), /value="recovered"/);
  assert.equal(searches, 3);
});

test("search loop represents loading and offline states", async () => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const loop = createSearchPickerActionLoop({
    search: (text) =>
      text === "wait"
        ? pending
        : snapshot(
            text,
            [item],
            [{ source: "skills.sh", reason: "offline", message: "offline" }],
            "offline",
          ),
    resolveItems: resolved,
    previewScore,
  });
  const searching = loop.actions.search({ text: ["wait"] });
  assert.match(renderNodes(loop.currentView().body), /Searching for wait/);
  release(snapshot("wait", [item]));
  await searching;
  await loop.actions.search({ text: ["cached"] });
  assert.match(renderNodes(loop.currentView().body), /You are offline/);
  assert.match(renderNodes(loop.currentView().body), /Link checker/);
});

test("rendered belt and item controls preview and return to their query and picks", async () => {
  const loop = createSearchPickerActionLoop({
    search: (text) => snapshot(text),
    resolveItems: resolved,
    previewScore,
  });
  await loop.actions.search({ text: ["check websites"] });
  const html = renderNodes(loop.currentView().body);
  assert.match(html, /name="action" value="view-belt"/);
  assert.match(html, /name="action" value="pick-items"/);

  await loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-check"],
  });
  assert.match(renderNodes(loop.currentView().body), /Load score/);
  await loop.actions["search-picker-back"]({ action: ["search-picker-back"] });
  assert.match(renderNodes(loop.currentView().body), /value="check websites"/);
  assert.match(
    renderNodes(loop.currentView().body),
    /value="skill-check"[^>]*checked/,
  );

  await loop.actions["view-belt"]({
    action: ["view-belt"],
    belt: ["belt-check"],
  });
  assert.match(renderNodes(loop.currentView().body), /Website checks/);
  assert.match(renderNodes(loop.currentView().body), /Load score/);
  assert.doesNotMatch(
    renderNodes(loop.currentView().body),
    /name="action" value="load-items"/,
  );
  await loop.actions["search-picker-back"]({ action: ["search-picker-back"] });
  assert.match(renderNodes(loop.currentView().body), /value="check websites"/);
});

test("a pending selection cannot replace results from a newer search", async () => {
  let release;
  const pendingResolution = new Promise((resolve) => {
    release = resolve;
  });
  const loop = createSearchPickerActionLoop({
    search: (text) => snapshot(text),
    resolveItems: () => pendingResolution,
    previewScore,
  });
  await loop.actions.search({ text: ["alpha"] });
  const picking = loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-check"],
  });

  await loop.actions.search({ text: ["beta"] });
  release(resolved({ kind: "items" }));
  await picking;

  const html = renderNodes(loop.currentView().body);
  assert.match(html, /value="beta"/);
  assert.match(html, /Link checker/);
  assert.doesNotMatch(html, /Load score/);
});

test("Back stays on results when a pending selection later resolves", async () => {
  let release;
  const pendingResolution = new Promise((resolve) => {
    release = resolve;
  });
  const loop = createSearchPickerActionLoop({
    search: (text) => snapshot(text),
    resolveItems: () => pendingResolution,
    previewScore,
  });
  await loop.actions.search({ text: ["alpha"] });
  const picking = loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-check"],
  });

  await loop.actions["search-picker-back"]({
    action: ["search-picker-back"],
  });
  release(resolved({ kind: "items" }));
  await picking;

  const html = renderNodes(loop.currentView().body);
  assert.match(html, /value="alpha"/);
  assert.match(html, /Link checker/);
  assert.doesNotMatch(html, /Load score/);
});

test("a newer selection stays visible when an older selection resolves", async () => {
  let release;
  const pendingResolution = new Promise((resolve) => {
    release = resolve;
  });
  const loop = createSearchPickerActionLoop({
    search: (text) => snapshot(text),
    resolveItems: (target) =>
      target.kind === "belt" ? resolved(target) : pendingResolution,
    previewScore,
  });
  await loop.actions.search({ text: ["alpha"] });
  const pickingItem = loop.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-check"],
  });
  await loop.actions["view-belt"]({
    action: ["view-belt"],
    belt: ["belt-check"],
  });
  release(resolved({ kind: "items" }));
  await pickingItem;

  assert.match(renderNodes(loop.currentView().body), /Website checks/);
  assert.match(renderNodes(loop.currentView().body), /Load score/);
});
