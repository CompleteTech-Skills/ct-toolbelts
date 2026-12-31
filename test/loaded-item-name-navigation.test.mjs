import test from "node:test";
import assert from "node:assert/strict";
import {
  CLEAR_LOADED_ITEM_SEARCH_ACTION,
  FIND_LOADED_ITEM_ACTION,
  NEXT_LOADED_ITEM_MATCH_ACTION,
  PREVIOUS_LOADED_ITEM_MATCH_ACTION,
  createLoadedItemNameNavigation,
  findLoadedItemMatches,
} from "../packages/picker/src/loaded-item-name-navigation.ts";
import { REFRESH_LOADED_ITEMS_ACTION } from "../packages/picker/src/loaded-items.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const makeWarning = (overrides = {}) => ({
  score: "62",
  level: "slow-down",
  label: "Slow down",
  symbol: ">",
  message: "Hey bro, slow down. This may not perform as well as you think.",
  note: "Estimate: the agent did not report its context size.",
  confirm: "none",
  ...overrides,
});

const makeSnapshot = (overrides = {}) => ({
  loaded: [],
  staying: [],
  warning: makeWarning(),
  ...overrides,
});

function decodeHtml(value) {
  return value.replace(
    /&(#39|quot|gt|lt|amp);/g,
    (_, entity) =>
      ({
        amp: "&",
        lt: "<",
        gt: ">",
        quot: '"',
        "#39": "'",
      })[entity],
  );
}

function parseUnloadItemIds(html) {
  const ids = [];
  const formPattern = /<form\b[^>]*>([\s\S]*?)<\/form>/g;
  for (const match of html.matchAll(formPattern)) {
    const inner = match[1];
    const inputs = [];
    for (const input of inner.matchAll(/<input\b([^>]*)>/g)) {
      const attrs = input[1];
      const nameMatch = attrs.match(/\bname="([^"]*)"/);
      const valueMatch = attrs.match(/\bvalue="([^"]*)"/);
      if (nameMatch && valueMatch) {
        inputs.push([decodeHtml(nameMatch[1]), decodeHtml(valueMatch[1])]);
      }
    }
    const action = inputs.find(([name]) => name === "action")?.[1];
    if (action !== "unload") continue;
    const item = inputs.find(([name]) => name === "item")?.[1];
    if (item !== undefined) ids.push(item);
  }
  return ids;
}

function parseSectionText(html, heading) {
  const sectionPattern = /<section\b[^>]*>([\s\S]*?)<\/section>/g;
  for (const match of html.matchAll(sectionPattern)) {
    const inner = match[1];
    const h2 = inner.match(/<h2>([\s\S]*?)<\/h2>/);
    if (h2 && decodeHtml(h2[1]) === heading) {
      return inner;
    }
  }
  return null;
}

test("findLoadedItemMatches keeps largest-first order across loaded and retained sections", () => {
  const snapshot = makeSnapshot({
    loaded: [
      { id: "small-doc", kind: "tool", name: "Report", tokens: 120 },
      { id: "other-big", kind: "skill", name: "Audit", tokens: 900 },
      { id: "big-doc", kind: "skill", name: "Report", tokens: 500 },
    ],
    staying: [
      { id: "ret-small", kind: "tool", name: "Report", tokens: 80 },
      { id: "ret-big", kind: "skill", name: "report", tokens: 300 },
    ],
  });

  const matches = findLoadedItemMatches(snapshot, "  REPORT  ");
  assert.deepEqual(
    matches.map((m) => ({
      id: m.id,
      kind: m.kind,
      tokens: m.tokens,
      section: m.section,
      sectionPosition: m.sectionPosition,
      sectionTotal: m.sectionTotal,
      matchPosition: m.matchPosition,
      matchTotal: m.matchTotal,
    })),
    [
      {
        id: "big-doc",
        kind: "skill",
        tokens: 500,
        section: "loaded",
        sectionPosition: 2,
        sectionTotal: 3,
        matchPosition: 1,
        matchTotal: 4,
      },
      {
        id: "small-doc",
        kind: "tool",
        tokens: 120,
        section: "loaded",
        sectionPosition: 3,
        sectionTotal: 3,
        matchPosition: 2,
        matchTotal: 4,
      },
      {
        id: "ret-big",
        kind: "skill",
        tokens: 300,
        section: "retained",
        sectionPosition: 1,
        sectionTotal: 2,
        matchPosition: 3,
        matchTotal: 4,
      },
      {
        id: "ret-small",
        kind: "tool",
        tokens: 80,
        section: "retained",
        sectionPosition: 2,
        sectionTotal: 2,
        matchPosition: 4,
        matchTotal: 4,
      },
    ],
  );
});

test("duplicate labels at different sizes navigate previous/next without changing order or losing score", async () => {
  const snapshot = makeSnapshot({
    loaded: [
      { id: "r-small", kind: "tool", name: "Report", tokens: 150 },
      { id: "filler", kind: "skill", name: "Helper", tokens: 1000 },
      { id: "r-large", kind: "skill", name: "Report", tokens: 600 },
    ],
    staying: [{ id: "r-retained", kind: "skill", name: "Report", tokens: 400 }],
  });

  const unloaded = [];
  const nav = createLoadedItemNameNavigation({
    async read() {
      return snapshot;
    },
    async unload(id) {
      unloaded.push(id);
      return { ok: true };
    },
  });

  let state = await nav.handle({
    action: [FIND_LOADED_ITEM_ACTION],
    query: ["Report"],
  });
  assert.equal(state.matches.length, 3);
  assert.equal(state.currentMatch?.id, "r-large");
  assert.equal(state.currentMatch?.section, "loaded");
  assert.equal(state.currentMatch?.sectionPosition, 2);

  let html = renderPage(state.view);
  assert.match(html, /62/);
  assert.match(html, /Slow down/);
  assert.match(
    html,
    /Match 1 of 3: skill Report, about 600 tokens \(estimate\), position 2 of 3 in Loaded items\./,
  );
  // Order in Loaded items stays strictly largest-first (Helper, Report 600, Report 150).
  const loadedHtml = parseSectionText(html, "Loaded items");
  assert.ok(loadedHtml);
  assert.ok(loadedHtml.indexOf("Helper") < loadedHtml.indexOf("about 600"));
  assert.ok(loadedHtml.indexOf("about 600") < loadedHtml.indexOf("about 150"));
  assert.doesNotMatch(html, /Previous match/);
  assert.match(html, /Next match/);

  // Step to second match (still loaded, smaller size).
  state = await nav.handle({ action: [NEXT_LOADED_ITEM_MATCH_ACTION] });
  assert.equal(state.currentMatch?.id, "r-small");
  html = renderNodes(state.view.body);
  assert.match(
    html,
    /Match 2 of 3: tool Report, about 150 tokens \(estimate\), position 3 of 3 in Loaded items\./,
  );
  assert.match(html, /Previous match/);
  assert.match(html, /Next match/);

  // Step to third match (in separate retained section — no unload button for it).
  state = await nav.handle({ action: [NEXT_LOADED_ITEM_MATCH_ACTION] });
  assert.equal(state.currentMatch?.id, "r-retained");
  assert.equal(state.currentMatch?.section, "retained");
  html = renderNodes(state.view.body);
  assert.match(
    html,
    /Match 3 of 3: skill Report, about 400 tokens \(estimate\), position 1 of 1 in Unloaded, but still counting\./,
  );
  assert.doesNotMatch(html, /Unload current match/);
  assert.doesNotMatch(html, /Next match/);
  const retainedHtml = parseSectionText(html, "Unloaded, but still counting");
  assert.ok(retainedHtml);
  assert.doesNotMatch(retainedHtml, /<button\b/i);
  assert.doesNotMatch(retainedHtml, /<form\b/i);
  assert.ok(!parseUnloadItemIds(html).includes("r-retained"));

  // Boundary clamp at last match.
  state = await nav.handle({ action: [NEXT_LOADED_ITEM_MATCH_ACTION] });
  assert.equal(state.currentMatch?.id, "r-retained");
  assert.match(state.view.announcement ?? "", /Already at the last match\./);

  // Step back to second match.
  state = await nav.handle({ action: [PREVIOUS_LOADED_ITEM_MATCH_ACTION] });
  assert.equal(state.currentMatch?.id, "r-small");
  assert.equal(unloaded.length, 0);
});

test("ties across kinds preserve deterministic code-unit order and distinct unload identities", async () => {
  const snapshot = makeSnapshot({
    loaded: [
      { id: "tool-search-b", kind: "tool", name: "search", tokens: 300 },
      { id: "skill-search-a", kind: "skill", name: "search", tokens: 300 },
      { id: "tool-search-a", kind: "tool", name: "search", tokens: 300 },
    ],
    staying: [
      { id: "ret-tool-search", kind: "tool", name: "search", tokens: 300 },
    ],
  });

  const nav = createLoadedItemNameNavigation({
    async read() {
      return snapshot;
    },
    async unload() {
      return { ok: true };
    },
  });

  let state = await nav.handle({
    action: [FIND_LOADED_ITEM_ACTION],
    query: ["search"],
  });
  assert.deepEqual(
    state.matches.map((m) => [m.id, m.kind, m.section]),
    [
      ["skill-search-a", "skill", "loaded"],
      ["tool-search-a", "tool", "loaded"],
      ["tool-search-b", "tool", "loaded"],
      ["ret-tool-search", "tool", "retained"],
    ],
  );
  assert.match(
    state.view.announcement ?? "",
    /Match 1 of 4: skill search, about 300 tokens \(estimate\), position 1 of 3 in Loaded items\./,
  );

  state = await nav.handle({ action: [NEXT_LOADED_ITEM_MATCH_ACTION] });
  assert.equal(state.currentMatch?.id, "tool-search-a");
  assert.match(
    state.view.announcement ?? "",
    /Match 2 of 4: tool search, about 300 tokens \(estimate\), position 2 of 3 in Loaded items\./,
  );
});

test("after a simulated unload, refreshes full score and moves to the same item if it stayed in context", async () => {
  let snapshot = makeSnapshot({
    loaded: [
      { id: "skill-keep", kind: "skill", name: "Guide", tokens: 500 },
      { id: "tool-other", kind: "tool", name: "Guide", tokens: 200 },
    ],
    staying: [],
    warning: makeWarning({
      score: "70",
      level: "slow-down",
      label: "Slow down",
    }),
  });

  const unloadedIds = [];
  const nav = createLoadedItemNameNavigation({
    async read() {
      return snapshot;
    },
    async unload(id) {
      unloadedIds.push(id);
      const row = snapshot.loaded.find((item) => item.id === id);
      snapshot = makeSnapshot({
        loaded: snapshot.loaded.filter((item) => item.id !== id),
        staying: row ? [...snapshot.staying, row] : snapshot.staying,
        warning: makeWarning({
          score: "48",
          level: "warning",
          label: "Warning",
          symbol: "!",
          message: "Results may suffer with this much loaded.",
        }),
      });
      return { ok: true };
    },
  });

  let state = await nav.handle({
    action: [FIND_LOADED_ITEM_ACTION],
    query: ["Guide"],
  });
  assert.equal(state.currentMatch?.id, "skill-keep");
  assert.equal(state.currentMatch?.section, "loaded");

  state = await nav.handle({ action: ["unload"], item: ["skill-keep"] });
  assert.deepEqual(unloadedIds, ["skill-keep"]);
  assert.equal(state.currentMatch?.id, "skill-keep");
  assert.equal(state.currentMatch?.section, "retained");
  assert.equal(state.currentMatch?.sectionPosition, 1);
  assert.equal(state.currentMatch?.matchPosition, 2);
  assert.equal(state.currentMatch?.matchTotal, 2);

  const html = renderNodes(state.view.body);
  assert.match(html, /48/);
  assert.match(html, /Warning/);
  assert.match(
    state.view.announcement ?? "",
    /Guide unloaded\..*48 Warning.*Moved to the same item in Unloaded, but still counting\./,
  );
  assert.doesNotMatch(html, /Unload current match/);
  assert.ok(!parseUnloadItemIds(html).includes("skill-keep"));
  assert.ok(parseUnloadItemIds(html).includes("tool-other"));
});

test("failed unload and thrown unload preserve the item, score, and clear failure notice", async () => {
  const snapshot = makeSnapshot({
    loaded: [{ id: "sticky", kind: "tool", name: "Sticky", tokens: 350 }],
    staying: [],
    warning: makeWarning({ score: "55" }),
  });

  let mode = "fail";
  const nav = createLoadedItemNameNavigation({
    async read() {
      return snapshot;
    },
    async unload() {
      if (mode === "fail") {
        return { ok: false, message: "Still busy <script>x</script>" };
      }
      throw new Error("internal secret stack");
    },
  });

  await nav.handle({ action: [FIND_LOADED_ITEM_ACTION], query: ["Sticky"] });

  let state = await nav.handle({ action: ["unload"], item: ["sticky"] });
  assert.equal(state.currentMatch?.id, "sticky");
  assert.equal(state.currentMatch?.section, "loaded");
  let html = renderPage(state.view);
  assert.match(html, /Sticky was not unloaded/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.match(html, /55/);

  mode = "throw";
  state = await nav.handle({ action: ["unload"], item: ["sticky"] });
  assert.equal(state.currentMatch?.id, "sticky");
  html = renderPage(state.view);
  assert.match(
    html,
    /Sticky: the unload request failed, so its outcome could not be confirmed/,
  );
  assert.doesNotMatch(html, /internal secret stack/);
  assert.match(html, /55/);
});

test("refuses unloading retained or unknown identities with no side effects", async () => {
  const snapshot = makeSnapshot({
    loaded: [{ id: "live", kind: "tool", name: "Live", tokens: 200 }],
    staying: [{ id: "ret", kind: "skill", name: "Retained", tokens: 400 }],
  });

  let unloadCalls = 0;
  const nav = createLoadedItemNameNavigation({
    async read() {
      return snapshot;
    },
    async unload() {
      unloadCalls += 1;
      return { ok: true };
    },
  });

  await nav.handle({ action: [FIND_LOADED_ITEM_ACTION], query: ["Retained"] });
  for (const values of [
    { action: ["unload"], item: ["ret"] },
    { action: ["unload"], item: ["missing"] },
    { action: ["unload"], item: [""] },
    { action: ["unload"], item: ["live", "live"] },
    { action: ["unload"] },
  ]) {
    const state = await nav.handle(values);
    assert.ok(state.view.announcement);
  }
  assert.equal(unloadCalls, 0);
});

test("item disappearing during navigation reports disappearance and moves to remaining match or clears", async () => {
  let snapshot = makeSnapshot({
    loaded: [
      { id: "m-1", kind: "skill", name: "Notes", tokens: 500 },
      { id: "m-2", kind: "tool", name: "Notes", tokens: 300 },
    ],
    warning: makeWarning({ score: "60" }),
  });

  const nav = createLoadedItemNameNavigation({
    async read() {
      return snapshot;
    },
    async unload() {
      return { ok: true };
    },
  });

  let state = await nav.handle({
    action: [FIND_LOADED_ITEM_ACTION],
    query: ["Notes"],
  });
  assert.equal(state.currentMatch?.id, "m-1");

  // First match disappears externally before user clicks Next.
  snapshot = makeSnapshot({
    loaded: [{ id: "m-2", kind: "tool", name: "Notes", tokens: 300 }],
    warning: makeWarning({
      score: "30",
      level: "good",
      label: "Good",
      symbol: "+",
      message: null,
    }),
  });

  state = await nav.handle({ action: [NEXT_LOADED_ITEM_MATCH_ACTION] });
  assert.equal(state.matches.length, 1);
  assert.equal(state.currentMatch?.id, "m-2");
  assert.match(
    state.view.announcement ?? "",
    /The previously selected match is no longer present\./,
  );
  assert.match(renderNodes(state.view.body), /30/);
  assert.match(renderNodes(state.view.body), /Good/);

  // Last remaining match disappears before refresh.
  snapshot = makeSnapshot({
    loaded: [],
    warning: makeWarning({
      score: "0",
      level: "good",
      label: "Good",
      symbol: "+",
      message: null,
    }),
  });
  state = await nav.handle({ action: [REFRESH_LOADED_ITEMS_ACTION] });
  assert.equal(state.matches.length, 0);
  assert.equal(state.currentMatch, null);
  assert.match(
    state.view.announcement ?? "",
    /The previously selected match is no longer present\./,
  );
  assert.match(state.view.announcement ?? "", /No items match "Notes"\./);
});

test("empty search, whitespace search, clear search, and no-match query behave cleanly", async () => {
  const snapshot = makeSnapshot({
    loaded: [{ id: "a", kind: "tool", name: "Alpha", tokens: 200 }],
    warning: makeWarning({ score: "25" }),
  });

  const nav = createLoadedItemNameNavigation({
    async read() {
      return snapshot;
    },
    async unload() {
      return { ok: true };
    },
  });

  let state = await nav.handle({
    action: [FIND_LOADED_ITEM_ACTION],
    query: [""],
  });
  assert.equal(state.matches.length, 0);
  assert.equal(state.currentMatch, null);
  assert.match(state.view.announcement ?? "", /Enter an item name to search\./);
  assert.match(renderNodes(state.view.body), /25/);

  state = await nav.handle({
    action: [FIND_LOADED_ITEM_ACTION],
    query: ["   "],
  });
  assert.equal(state.matches.length, 0);
  assert.match(state.view.announcement ?? "", /Enter an item name to search\./);

  state = await nav.handle({
    action: [FIND_LOADED_ITEM_ACTION],
    query: ["missing"],
  });
  assert.equal(state.matches.length, 0);
  assert.match(state.view.announcement ?? "", /No items match "missing"\./);

  state = await nav.handle({
    action: [FIND_LOADED_ITEM_ACTION],
    query: ["Alpha"],
  });
  assert.equal(state.matches.length, 1);

  state = await nav.handle({ action: [CLEAR_LOADED_ITEM_SEARCH_ACTION] });
  assert.equal(state.query, "");
  assert.equal(state.matches.length, 0);
  assert.equal(state.currentMatch, null);
  assert.match(state.view.announcement ?? "", /Search cleared\./);
  assert.match(renderNodes(state.view.body), /Alpha/);
  assert.match(renderNodes(state.view.body), /25/);
});

test("clear search waits for an in-flight find and cannot be overwritten by it", async () => {
  const snapshot = makeSnapshot({
    loaded: [{ id: "alpha", kind: "tool", name: "Alpha", tokens: 200 }],
  });
  let startRead;
  let releaseRead;
  const readStarted = new Promise((resolve) => {
    startRead = resolve;
  });
  const heldRead = new Promise((resolve) => {
    releaseRead = resolve;
  });
  let holdNextRead = true;
  const nav = createLoadedItemNameNavigation({
    async read() {
      if (holdNextRead) {
        holdNextRead = false;
        startRead();
        await heldRead;
      }
      return snapshot;
    },
    async unload() {
      return { ok: true };
    },
  });

  const find = nav.handle({
    action: [FIND_LOADED_ITEM_ACTION],
    query: ["Alpha"],
  });
  await readStarted;
  const clear = nav.handle({ action: [CLEAR_LOADED_ITEM_SEARCH_ACTION] });
  releaseRead();
  await find;
  const state = await clear;

  assert.equal(state.query, "");
  assert.deepEqual(state.matches, []);
  assert.equal(state.currentMatch, null);
  assert.match(state.view.announcement ?? "", /Search cleared\./);
  const refreshed = await nav.refresh();
  assert.equal(refreshed.query, "");
  assert.deepEqual(refreshed.matches, []);
});

test("read failure returns unavailable snapshot view without leaking error details", async () => {
  const nav = createLoadedItemNameNavigation({
    async read() {
      throw new Error("secret backend error");
    },
    async unload() {
      return { ok: true };
    },
  });

  const state = await nav.refresh();
  const html = renderPage(state.view);
  assert.match(html, /Refresh failed\./);
  assert.match(html, /unavailable/i);
  assert.doesNotMatch(html, /secret backend error/);
});

test("unload and unknown-action snapshot failures show the unavailable view", async () => {
  const snapshot = makeSnapshot({
    loaded: [{ id: "item", kind: "tool", name: "Item", tokens: 200 }],
  });

  for (const values of [
    { action: ["unload"], item: ["item"] },
    { action: ["unknown-action"] },
  ]) {
    let failRead = false;
    let unloads = 0;
    const nav = createLoadedItemNameNavigation({
      async read() {
        if (failRead) throw new Error("secret snapshot error");
        return snapshot;
      },
      async unload() {
        unloads += 1;
        return { ok: true };
      },
    });

    await nav.handle({ action: [FIND_LOADED_ITEM_ACTION], query: ["Item"] });
    assert.match(renderPage(nav.state().view), /Item/);
    failRead = true;

    const state = await nav.handle(values);
    const html = renderPage(state.view);
    assert.match(html, /unload was not attempted/i);
    assert.match(state.view.announcement, /loaded items could not be read/);
    assert.match(html, /updated size and score data are unavailable/);
    assert.match(html, /Refresh loaded items and score/);
    assert.doesNotMatch(
      html,
      /secret snapshot error|200 tokens|62 Slow down|<strong>/,
    );
    assert.deepEqual(parseUnloadItemIds(html), []);

    failRead = false;
    const recovered = await nav.handle({
      action: [REFRESH_LOADED_ITEMS_ACTION],
    });
    assert.equal(recovered.currentMatch?.id, "item");
    assert.ok(parseUnloadItemIds(renderPage(recovered.view)).includes("item"));
    assert.equal(unloads, 0);
  }
});
