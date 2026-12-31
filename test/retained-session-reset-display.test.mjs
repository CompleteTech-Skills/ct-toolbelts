import assert from "node:assert/strict";
import test from "node:test";
import {
  REFRESH_LOADED_ITEMS_ACTION,
  handleUnload,
  loadedItemsView,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  findRetained,
  isNewSessionRequest,
} from "../packages/picker/src/retained-items.ts";
import { composeRetainedBeforeAfterView } from "../packages/picker/src/retained-session-before-after.ts";

function decodeHtml(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function parseAttributes(raw) {
  const attrs = {};
  const attrPattern = /([a-zA-Z][a-zA-Z0-9:_-]*)="([^"]*)"/g;
  let match;
  while ((match = attrPattern.exec(raw)) !== null) {
    attrs[match[1]] = decodeHtml(match[2]);
  }
  return attrs;
}

function parseForms(html) {
  const forms = [];
  const formPattern = /<form\b([^>]*)>([\s\S]*?)<\/form>/g;
  let match;
  while ((match = formPattern.exec(html)) !== null) {
    const attrs = parseAttributes(match[1]);
    const inner = match[2];
    const inputs = {};
    const inputPattern = /<input\b([^>]*)>/g;
    let inputMatch;
    while ((inputMatch = inputPattern.exec(inner)) !== null) {
      const inputAttrs = parseAttributes(inputMatch[1]);
      if (inputAttrs.name !== undefined) {
        inputs[inputAttrs.name] ??= [];
        inputs[inputAttrs.name].push(inputAttrs.value ?? "");
      }
    }
    const buttons = [];
    const buttonPattern = /<button\b([^>]*)>([\s\S]*?)<\/button>/g;
    let buttonMatch;
    while ((buttonMatch = buttonPattern.exec(inner)) !== null) {
      buttons.push(decodeHtml(buttonMatch[2]));
    }
    forms.push({ attrs, inputs, buttons });
  }
  return forms;
}

function makeWarning(overrides = {}) {
  return {
    score: "0",
    level: "good",
    label: "Good",
    symbol: "+",
    message: null,
    note: null,
    confirm: "none",
    ...overrides,
  };
}

function makeSessionFixtures() {
  const sessionAlpha = {
    sessionId: "session-alpha",
    snapshot: {
      loaded: [
        {
          id: "session-alpha:skill:helper",
          kind: "skill",
          name: "helper",
          tokens: 250,
        },
      ],
      staying: [
        {
          id: "session-alpha:skill:guide",
          kind: "skill",
          name: "guide",
          tokens: 600,
        },
        {
          id: "session-alpha:tool:lookup",
          kind: "tool",
          name: "lookup",
          tokens: 450,
        },
      ],
      warning: makeWarning({
        score: "65",
        level: "slow-down",
        label: "Slow down",
        symbol: ">",
        message:
          "Hey bro, slow down. This may not perform as well as you think.",
        note: "Estimate: the agent did not report its context size.",
      }),
    },
  };

  const sessionBetaEmpty = {
    sessionId: "session-beta",
    snapshot: {
      loaded: [],
      staying: [],
      warning: makeWarning({
        score: "0",
        level: "good",
        label: "Good",
        symbol: "+",
      }),
    },
  };

  const sessionBetaReusedNames = {
    sessionId: "session-beta",
    snapshot: {
      loaded: [
        {
          id: "session-beta:skill:guide",
          kind: "skill",
          name: "guide",
          tokens: 180,
        },
        {
          id: "session-beta:tool:lookup",
          kind: "tool",
          name: "lookup",
          tokens: 120,
        },
        {
          id: "session-beta:skill:helper",
          kind: "skill",
          name: "helper",
          tokens: 90,
        },
      ],
      staying: [],
      warning: makeWarning({
        score: "20",
        level: "good",
        label: "Good",
        symbol: "+",
        note: "Estimate: the agent did not report its context size.",
      }),
    },
  };

  return { sessionAlpha, sessionBetaEmpty, sessionBetaReusedNames };
}

function createSyntheticStore(initial) {
  let current = initial;
  const unloaded = [];
  return {
    get sessionId() {
      return current.sessionId;
    },
    get unloaded() {
      return unloaded;
    },
    switchTo(next) {
      current = next;
    },
    read() {
      return structuredClone(current.snapshot);
    },
    deps(newSession) {
      return {
        newSession,
        async read() {
          return structuredClone(current.snapshot);
        },
        async unload(id) {
          unloaded.push({ sessionId: current.sessionId, id });
          return { ok: true };
        },
      };
    },
  };
}

function countOccurrences(text, needle) {
  let count = 0;
  let index = 0;
  while (true) {
    const found = text.indexOf(needle, index);
    if (found === -1) return count;
    count += 1;
    index = found + needle.length;
  }
}

test("traces picker views across session reset, reused names, and switching back to the original snapshot", async () => {
  const { sessionAlpha, sessionBetaEmpty, sessionBetaReusedNames } =
    makeSessionFixtures();
  const store = createSyntheticStore(sessionAlpha);
  const newSession = { supported: true };

  // 1. First session ends with a retained skill, a retained tool, and a still-loaded item.
  const alphaView = loadedItemsView(store.read(), undefined, newSession);
  const alphaPage = renderPage(alphaView);
  const alphaMain = renderNodes(alphaView.body);
  const alphaForms = parseForms(alphaMain);

  assert.equal(store.sessionId, "session-alpha");
  assert.match(alphaMain, /&gt; Slow down<\/strong> 65/);
  assert.match(alphaMain, /Still in the conversation/);
  assert.equal(countOccurrences(alphaMain, "Unloaded, still in context"), 2);
  assert.match(alphaMain, /skill: guide/);
  assert.match(alphaMain, /about 600 tokens \(estimate\)/);
  assert.match(alphaMain, /tool: lookup/);
  assert.match(alphaMain, /about 450 tokens \(estimate\)/);
  assert.ok(
    alphaMain.indexOf("skill: guide") < alphaMain.indexOf("tool: lookup"),
    "retained rows stay sorted by descending tokens",
  );
  assert.match(alphaMain, /skill: helper — about 250 tokens \(estimate\)/);
  assert.equal(
    alphaView.announcement,
    "Still in the conversation: skill guide, tool lookup. These unloaded items still use context and count in the load score.",
  );
  assert.match(alphaPage, /aria-live="polite"/);

  const alphaNewSessionForms = alphaForms.filter(
    (form) => form.inputs.action?.[0] === "new-session",
  );
  assert.equal(alphaNewSessionForms.length, 1);
  const offeredNewSession = alphaNewSessionForms[0];
  assert.equal(offeredNewSession.attrs.method, "post");
  assert.equal(offeredNewSession.attrs.action, "/action");
  assert.deepEqual(offeredNewSession.inputs, {
    action: ["new-session"],
    confirm: ["yes"],
  });
  assert.deepEqual(offeredNewSession.buttons, ["Start a new session"]);
  assert.equal(
    isNewSessionRequest({ confirm: offeredNewSession.inputs.confirm }),
    true,
  );
  assert.equal(store.sessionId, "session-alpha");
  assert.deepEqual(store.unloaded, []);

  const alphaUnloadForms = alphaForms.filter(
    (form) => form.inputs.action?.[0] === "unload",
  );
  assert.deepEqual(
    alphaUnloadForms.map((form) => form.inputs.item),
    [["session-alpha:skill:helper"]],
  );

  // 2. Switch synthetic session identity to an empty fresh session.
  store.switchTo(sessionBetaEmpty);
  assert.equal(store.sessionId, "session-beta");

  const betaEmptyView = loadedItemsView(store.read(), undefined, newSession);
  const betaEmptyMain = renderNodes(betaEmptyView.body);
  assert.match(betaEmptyMain, /\+ Good<\/strong> 0/);
  assert.match(betaEmptyMain, /No loaded items\./);
  assert.doesNotMatch(betaEmptyMain, /Still in the conversation/);
  assert.doesNotMatch(betaEmptyMain, /Unloaded, still in context/);
  assert.doesNotMatch(betaEmptyMain, /Unloaded, but still counting/);
  assert.doesNotMatch(betaEmptyMain, /Start a new session/);
  assert.doesNotMatch(betaEmptyMain, /guide|lookup|helper/);
  assert.deepEqual(parseForms(betaEmptyMain), []);
  assert.doesNotMatch(betaEmptyMain, /<button\b/i);
  assert.equal(betaEmptyView.announcement, null);

  const betaEmptyRefreshed = await handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    store.deps(newSession),
  );
  assert.equal(
    betaEmptyRefreshed.announcement,
    "Loaded items and score refreshed. 0 Good",
  );
  assert.deepEqual(parseForms(renderNodes(betaEmptyRefreshed.body)), []);

  // 3. Load different fixture items in the fresh session reusing the old names.
  store.switchTo(sessionBetaReusedNames);
  assert.equal(store.sessionId, "session-beta");

  const betaLoadedView = loadedItemsView(store.read(), undefined, newSession);
  const betaLoadedMain = renderNodes(betaLoadedView.body);
  const betaLoadedForms = parseForms(betaLoadedMain);

  assert.match(betaLoadedMain, /\+ Good<\/strong> 20/);
  assert.doesNotMatch(betaLoadedMain, /Slow down/);
  assert.doesNotMatch(betaLoadedMain, /65/);
  assert.doesNotMatch(betaLoadedMain, /Still in the conversation/);
  assert.doesNotMatch(betaLoadedMain, /Unloaded, still in context/);
  assert.doesNotMatch(betaLoadedMain, /Start a new session/);
  assert.doesNotMatch(betaLoadedMain, /session-alpha:/);
  assert.equal(betaLoadedView.announcement, null);

  assert.equal(
    betaLoadedForms.filter((form) => form.inputs.action?.[0] === "new-session")
      .length,
    0,
  );
  assert.deepEqual(
    betaLoadedForms.map((form) => ({
      action: form.inputs.action,
      item: form.inputs.item,
      buttons: form.buttons,
    })),
    [
      {
        action: ["unload"],
        item: ["session-beta:skill:guide"],
        buttons: ["Unload guide"],
      },
      {
        action: ["unload"],
        item: ["session-beta:tool:lookup"],
        buttons: ["Unload lookup"],
      },
      {
        action: ["unload"],
        item: ["session-beta:skill:helper"],
        buttons: ["Unload helper"],
      },
    ],
  );

  // 4. Switch back to the original snapshot and verify full restoration without beta leaks.
  store.switchTo(sessionAlpha);
  assert.equal(store.sessionId, "session-alpha");

  const alphaAgainView = await handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    store.deps(newSession),
  );
  const alphaAgainMain = renderNodes(alphaAgainView.body);
  const alphaAgainForms = parseForms(alphaAgainMain);

  assert.match(alphaAgainMain, /&gt; Slow down<\/strong> 65/);
  assert.match(alphaAgainMain, /Still in the conversation/);
  assert.equal(
    countOccurrences(alphaAgainMain, "Unloaded, still in context"),
    2,
  );
  assert.doesNotMatch(alphaAgainMain, /session-beta:/);
  assert.equal(
    alphaAgainView.announcement,
    "Loaded items and score refreshed. 65 Slow down Hey bro, slow down. This may not perform as well as you think. Estimate: the agent did not report its context size. Still in the conversation: skill guide, tool lookup. These unloaded items still use context and count in the load score.",
  );

  assert.deepEqual(
    alphaAgainForms
      .filter((form) => form.inputs.action?.[0] === "unload")
      .map((form) => form.inputs.item),
    [["session-alpha:skill:helper"]],
  );
  const restoredNewSessionForms = alphaAgainForms.filter(
    (form) => form.inputs.action?.[0] === "new-session",
  );
  assert.equal(restoredNewSessionForms.length, 1);
  assert.equal(
    isNewSessionRequest({ confirm: restoredNewSessionForms[0].inputs.confirm }),
    true,
  );
  assert.deepEqual(store.unloaded, []);
});

test("unsupported new-session offer clears on empty session and returns when switching back", () => {
  const { sessionAlpha, sessionBetaEmpty, sessionBetaReusedNames } =
    makeSessionFixtures();
  const unsupported = {
    supported: false,
    reason: "This agent cannot start a new session.",
  };

  const alphaView = loadedItemsView(
    sessionAlpha.snapshot,
    undefined,
    unsupported,
  );
  const alphaHtml = renderNodes(alphaView.body);
  assert.match(alphaHtml, /This agent cannot start a new session\./);
  assert.match(alphaHtml, /Start a new session in your agent\./);
  assert.equal(
    parseForms(alphaHtml).filter(
      (form) => form.inputs.action?.[0] === "new-session",
    ).length,
    0,
  );
  assert.match(alphaView.announcement ?? "", /Still in the conversation:/);

  const emptyView = loadedItemsView(
    sessionBetaEmpty.snapshot,
    undefined,
    unsupported,
  );
  const emptyHtml = renderNodes(emptyView.body);
  assert.doesNotMatch(emptyHtml, /This agent cannot start a new session\./);
  assert.doesNotMatch(emptyHtml, /Start a new session in your agent\./);
  assert.deepEqual(parseForms(emptyHtml), []);
  assert.equal(emptyView.announcement, null);

  const reusedView = loadedItemsView(
    sessionBetaReusedNames.snapshot,
    undefined,
    unsupported,
  );
  const reusedHtml = renderNodes(reusedView.body);
  assert.doesNotMatch(reusedHtml, /This agent cannot start a new session\./);
  assert.doesNotMatch(reusedHtml, /Still in the conversation/);
  assert.equal(reusedView.announcement, null);

  const restoredView = loadedItemsView(
    sessionAlpha.snapshot,
    undefined,
    unsupported,
  );
  const restoredHtml = renderNodes(restoredView.body);
  assert.match(restoredHtml, /This agent cannot start a new session\./);
  assert.match(restoredHtml, /Start a new session in your agent\./);
  assert.equal(restoredView.announcement, alphaView.announcement);
});

test("stale actions from the previous session are refused without side effects in the fresh session", async () => {
  const { sessionAlpha, sessionBetaReusedNames } = makeSessionFixtures();
  const store = createSyntheticStore(sessionAlpha);
  const newSession = { supported: true };

  // Capture form values from session-alpha before switching.
  const alphaForms = parseForms(
    renderNodes(loadedItemsView(store.read(), undefined, newSession).body),
  );
  const staleUnload = alphaForms.find(
    (form) => form.inputs.action?.[0] === "unload",
  );
  const staleNewSession = alphaForms.find(
    (form) => form.inputs.action?.[0] === "new-session",
  );
  assert.ok(staleUnload);
  assert.ok(staleNewSession);

  // Switch to session-beta where "helper" exists under a different id.
  store.switchTo(sessionBetaReusedNames);

  const refusedUnload = await handleUnload(
    staleUnload.inputs,
    store.deps(newSession),
  );
  const refusedUnloadHtml = renderNodes(refusedUnload.body);
  assert.deepEqual(store.unloaded, []);
  assert.equal(store.sessionId, "session-beta");
  assert.match(refusedUnloadHtml, /That item is not loaded\./);
  assert.match(refusedUnloadHtml, /\+ Good<\/strong> 20/);
  assert.doesNotMatch(refusedUnloadHtml, /Still in the conversation/);
  assert.doesNotMatch(refusedUnloadHtml, /Start a new session/);
  assert.doesNotMatch(refusedUnloadHtml, /session-alpha:/);
  assert.equal(refusedUnload.announcement, "That item is not loaded.");

  const refusedNewSession = await handleUnload(
    staleNewSession.inputs,
    store.deps(newSession),
  );
  const refusedNewSessionHtml = renderNodes(refusedNewSession.body);
  assert.deepEqual(store.unloaded, []);
  assert.equal(store.sessionId, "session-beta");
  assert.match(refusedNewSessionHtml, /Choose one loaded item to unload\./);
  assert.doesNotMatch(refusedNewSessionHtml, /Still in the conversation/);
  assert.doesNotMatch(refusedNewSessionHtml, /Start a new session/);
});

test("retained before/after view tracks departures on session reset, disambiguates reused names, and restores offer on switch back", () => {
  const sessionAlphaItems = [
    {
      id: "session-alpha:skill:guide",
      kind: "skill",
      name: "guide",
      tokens: 600,
      loaded: false,
      inContext: true,
    },
    {
      id: "session-alpha:tool:lookup",
      kind: "tool",
      name: "lookup",
      tokens: 450,
      loaded: false,
      inContext: true,
      definitionInContext: true,
    },
    {
      id: "session-alpha:skill:helper",
      kind: "skill",
      name: "helper",
      tokens: 250,
      loaded: true,
      inContext: true,
    },
  ];
  const sessionBetaReusedItems = [
    {
      id: "session-beta:skill:guide",
      kind: "skill",
      name: "guide",
      tokens: 180,
      loaded: true,
      inContext: true,
    },
    {
      id: "session-beta:tool:lookup",
      kind: "tool",
      name: "lookup",
      tokens: 120,
      loaded: true,
      inContext: true,
      definitionInContext: true,
    },
  ];

  const alphaRetained = findRetained(sessionAlphaItems);
  assert.deepEqual(
    alphaRetained.map(({ id, kind, name }) => ({ id, kind, name })),
    [
      { id: "session-alpha:skill:guide", kind: "skill", name: "guide" },
      { id: "session-alpha:tool:lookup", kind: "tool", name: "lookup" },
    ],
  );

  // Alpha -> empty Beta
  const emptyRetained = findRetained([]);
  const toEmpty = composeRetainedBeforeAfterView({
    before: alphaRetained,
    after: emptyRetained,
    newSession: { supported: true },
    currentSnapshot: [],
  });
  assert.equal(toEmpty.retained, null);
  assert.deepEqual(
    toEmpty.diff.departed.map(({ reason }) => reason),
    ["unknown", "unknown"],
  );
  assert.match(
    toEmpty.announcement ?? "",
    /Disappearance does not prove a restart\./,
  );
  assert.doesNotMatch(
    renderNodes(toEmpty.body),
    /name="action" value="new-session"/,
  );

  // Alpha -> Beta with reused names loaded under new ids
  const betaRetained = findRetained(sessionBetaReusedItems);
  assert.deepEqual(betaRetained, []);
  const toReused = composeRetainedBeforeAfterView({
    before: alphaRetained,
    after: betaRetained,
    newSession: { supported: true },
    currentSnapshot: sessionBetaReusedItems,
  });
  assert.equal(toReused.retained, null);
  assert.deepEqual(toReused.diff.added, []);
  assert.deepEqual(
    toReused.diff.departed.map(({ item, reason }) => ({
      id: item.id,
      reason,
    })),
    [
      { id: "session-alpha:skill:guide", reason: "unknown" },
      { id: "session-alpha:tool:lookup", reason: "unknown" },
    ],
  );
  assert.doesNotMatch(
    renderNodes(toReused.body),
    /name="action" value="new-session"/,
  );

  // Beta -> Alpha (switching back to the original snapshot)
  const backToAlpha = composeRetainedBeforeAfterView({
    before: betaRetained,
    after: alphaRetained,
    newSession: { supported: true },
    currentSnapshot: sessionAlphaItems,
  });
  assert.ok(backToAlpha.retained);
  assert.deepEqual(
    backToAlpha.diff.added.map(({ id }) => id),
    ["session-alpha:skill:guide", "session-alpha:tool:lookup"],
  );
  const backHtml = renderNodes(backToAlpha.body);
  const backForms = parseForms(backHtml);
  assert.equal(backForms.length, 1);
  assert.deepEqual(backForms[0].inputs, {
    action: ["new-session"],
    confirm: ["yes"],
  });
  assert.match(
    backToAlpha.announcement ?? "",
    /Newly retained: skill guide, tool lookup\./,
  );
  assert.match(
    backToAlpha.announcement ?? "",
    /Still in the conversation: skill guide, tool lookup\./,
  );
});
