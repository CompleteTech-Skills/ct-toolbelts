import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  REFRESH_LOADED_ITEMS_ACTION,
  handleUnload,
  loadedItemsView,
  unloadControlId,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

function decodeHtml(value) {
  return value.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => {
    switch (entity) {
      case "&amp;":
        return "&";
      case "&lt;":
        return "<";
      case "&gt;":
        return ">";
      case "&quot;":
        return '"';
      default:
        return "'";
    }
  });
}

function stripTags(value) {
  return decodeHtml(value.replace(/<[^>]*>/g, ""));
}

function makeWarning(overrides = {}) {
  return {
    score: "55",
    level: "slow-down",
    label: "Slow down",
    symbol: ">",
    message: "Slow down.",
    note: "Estimate: the agent did not report its context size.",
    confirm: "none",
    ...overrides,
  };
}

function makeSnapshot(overrides = {}) {
  return {
    loaded: [],
    staying: [],
    warning: makeWarning(),
    ...overrides,
  };
}

function parseUnloadControls(html) {
  const controls = [];
  for (const match of html.matchAll(
    /<form method="post" action="\/action">([\s\S]*?)<\/form>/g,
  )) {
    const inner = match[1];
    const hidden = {};
    for (const input of inner.matchAll(
      /<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
    )) {
      const name = decodeHtml(input[1]);
      const value = decodeHtml(input[2]);
      (hidden[name] ??= []).push(value);
    }
    if (hidden.action?.[0] !== "unload") continue;
    const buttonMatch = /<button\b([^>]*)>([\s\S]*?)<\/button>/.exec(inner);
    assert.ok(buttonMatch, "unload form must contain a button");
    const attrs = buttonMatch[1];
    const idMatch = /\bid="([^"]*)"/.exec(attrs);
    const typeMatch = /\btype="([^"]*)"/.exec(attrs);
    const ariaLabelMatch = /\baria-label="([^"]*)"/.exec(attrs);
    const visibleText = stripTags(buttonMatch[2]).trim();
    const accessibleName = ariaLabelMatch
      ? decodeHtml(ariaLabelMatch[1]).trim()
      : visibleText;
    controls.push({
      item: hidden.item?.[0] ?? "",
      hidden,
      id: idMatch ? decodeHtml(idMatch[1]) : "",
      type: typeMatch ? decodeHtml(typeMatch[1]) : "",
      visibleText,
      accessibleName,
      attrs,
    });
  }
  return controls;
}

function sectionHtml(html, heading) {
  const marker = `<h2>${heading}</h2>`;
  const start = html.indexOf(marker);
  if (start === -1) return "";
  const sectionStart = html.lastIndexOf("<section>", start);
  const sectionEnd = html.indexOf("</section>", start);
  return sectionStart !== -1 && sectionEnd !== -1
    ? html.slice(sectionStart, sectionEnd + "</section>".length)
    : html.slice(start);
}

function assertDistinctNames(controls) {
  const normalized = controls.map((control) =>
    control.accessibleName.trim().replace(/\s+/g, " ").toLowerCase(),
  );
  assert.equal(
    new Set(normalized).size,
    controls.length,
    `expected distinct accessible names, got: ${JSON.stringify(
      controls.map((control) => control.accessibleName),
    )}`,
  );
}

function assertKeyboardReady(view, controls) {
  assert.deepEqual(accessibilityProblems(view), []);
  for (const control of controls) {
    assert.equal(control.type, "submit");
    assert.equal(control.id, unloadControlId(control.item));
    assert.doesNotMatch(control.attrs, /\bdisabled\b/i);
    assert.doesNotMatch(control.attrs, /\btabindex="-/i);
  }
}

test("unique loaded item names keep concise Unload <name> labels", () => {
  const view = loadedItemsView(
    makeSnapshot({
      loaded: [
        { id: "s-big", kind: "skill", name: "Big Skill", tokens: 850 },
        { id: "t-small", kind: "tool", name: "Small Tool", tokens: 120 },
      ],
    }),
  );
  const controls = parseUnloadControls(renderNodes(view.body));
  assert.deepEqual(
    controls.map((c) => [c.item, c.accessibleName]),
    [
      ["s-big", "Unload Big Skill"],
      ["t-small", "Unload Small Tool"],
    ],
  );
  assertKeyboardReady(view, controls);
});

test("skill and tool sharing a display name get distinct, understandable labels", () => {
  const view = loadedItemsView(
    makeSnapshot({
      loaded: [
        { id: "tool-search", kind: "tool", name: "search", tokens: 300 },
        { id: "skill-search", kind: "skill", name: "search", tokens: 500 },
      ],
    }),
  );
  const controls = parseUnloadControls(renderNodes(view.body));
  assert.equal(controls.length, 2);
  assert.deepEqual(
    controls.map((c) => c.item),
    ["skill-search", "tool-search"],
  );
  assertDistinctNames(controls);
  assert.match(controls[0].accessibleName, /skill/i);
  assert.match(controls[0].accessibleName, /search/);
  assert.match(controls[1].accessibleName, /tool/i);
  assert.match(controls[1].accessibleName, /search/);
  assert.deepEqual(controls[0].hidden, {
    action: ["unload"],
    item: ["skill-search"],
  });
  assert.deepEqual(controls[1].hidden, {
    action: ["unload"],
    item: ["tool-search"],
  });
  assertKeyboardReady(view, controls);
});

test("two tools with the same display name get distinct labels with row identity", () => {
  const view = loadedItemsView(
    makeSnapshot({
      loaded: [
        { id: "server-b/search", kind: "tool", name: "search", tokens: 400 },
        { id: "server-a/search", kind: "tool", name: "search", tokens: 400 },
      ],
    }),
  );
  const controls = parseUnloadControls(renderNodes(view.body));
  assert.deepEqual(
    controls.map((c) => c.item),
    ["server-a/search", "server-b/search"],
  );
  assertDistinctNames(controls);
  assert.match(controls[0].accessibleName, /tool/i);
  assert.match(controls[0].accessibleName, /search/);
  assert.match(controls[0].accessibleName, /server-a\/search/);
  assert.match(controls[1].accessibleName, /tool/i);
  assert.match(controls[1].accessibleName, /search/);
  assert.match(controls[1].accessibleName, /server-b\/search/);
  assertKeyboardReady(view, controls);
});

test("a display name matching a numbered unload label still identifies a separate item", () => {
  const view = loadedItemsView(
    makeSnapshot({
      loaded: [
        { id: "A", kind: "tool", name: "Search", tokens: 300 },
        { id: "a", kind: "tool", name: "search", tokens: 200 },
        {
          id: "s",
          kind: "skill",
          name: "tool search (a) (1 of 2)",
          tokens: 100,
        },
      ],
    }),
  );
  const controls = parseUnloadControls(renderNodes(view.body));
  assertDistinctNames(controls);
  assert.deepEqual(
    controls.map((c) => [c.item, c.accessibleName]),
    [
      ["A", "Unload tool Search (A) (1 of 2)"],
      ["a", "Unload tool search (a) (2 of 2)"],
      ["s", "Unload skill tool search (a) (1 of 2) (s)"],
    ],
  );
  assertKeyboardReady(view, controls);
});

test("mixed collision with a skill, two tools, and a similarly named tool stays distinct", () => {
  const view = loadedItemsView(
    makeSnapshot({
      loaded: [
        { id: "s1", kind: "skill", name: "search", tokens: 600 },
        { id: "t1", kind: "tool", name: "search", tokens: 500 },
        { id: "t2", kind: "tool", name: "search", tokens: 400 },
        { id: "t3", kind: "tool", name: "skill search", tokens: 300 },
      ],
    }),
  );
  const controls = parseUnloadControls(renderNodes(view.body));
  assert.deepEqual(
    controls.map((c) => c.item),
    ["s1", "t1", "t2", "t3"],
  );
  assertDistinctNames(controls);
  for (const control of controls) {
    assert.ok(
      control.accessibleName.includes("Unload"),
      "label should start with Unload",
    );
  }
  assert.match(controls[0].accessibleName, /s1/);
  assert.match(controls[1].accessibleName, /t1/);
  assert.match(controls[2].accessibleName, /t2/);
  assert.match(controls[3].accessibleName, /t3/);
  assertKeyboardReady(view, controls);
});

test("reordering after a size change preserves identity labels and updates visible order", () => {
  const before = loadedItemsView(
    makeSnapshot({
      loaded: [
        { id: "alpha-tool", kind: "tool", name: "lookup", tokens: 700 },
        { id: "beta-tool", kind: "tool", name: "lookup", tokens: 200 },
        { id: "gamma-skill", kind: "skill", name: "lookup", tokens: 100 },
      ],
    }),
  );
  const beforeControls = parseUnloadControls(renderNodes(before.body));
  assert.deepEqual(
    beforeControls.map((c) => c.item),
    ["alpha-tool", "beta-tool", "gamma-skill"],
  );
  assertDistinctNames(beforeControls);
  const labelByItemBefore = new Map(
    beforeControls.map((c) => [c.item, c.accessibleName]),
  );

  const after = loadedItemsView(
    makeSnapshot({
      loaded: [
        { id: "alpha-tool", kind: "tool", name: "lookup", tokens: 150 },
        { id: "beta-tool", kind: "tool", name: "lookup", tokens: 900 },
        { id: "gamma-skill", kind: "skill", name: "lookup", tokens: 500 },
      ],
    }),
  );
  const afterHtml = renderNodes(after.body);
  const afterControls = parseUnloadControls(afterHtml);
  assert.deepEqual(
    afterControls.map((c) => c.item),
    ["beta-tool", "gamma-skill", "alpha-tool"],
  );
  assertDistinctNames(afterControls);
  for (const control of afterControls) {
    assert.equal(control.accessibleName, labelByItemBefore.get(control.item));
  }
  assert.ok(
    afterHtml.indexOf("beta-tool") < afterHtml.indexOf("gamma-skill") &&
      afterHtml.indexOf("gamma-skill") < afterHtml.indexOf("alpha-tool"),
  );
  assertKeyboardReady(after, afterControls);
});

test("moving one colliding item into the retained section removes its unload control", async () => {
  const initial = makeSnapshot({
    loaded: [
      { id: "server-a/search", kind: "tool", name: "search", tokens: 500 },
      { id: "server-b/search", kind: "tool", name: "search", tokens: 300 },
      { id: "skill/search", kind: "skill", name: "search", tokens: 200 },
    ],
  });
  const afterMove = makeSnapshot({
    loaded: [
      { id: "server-b/search", kind: "tool", name: "search", tokens: 300 },
      { id: "skill/search", kind: "skill", name: "search", tokens: 200 },
    ],
    staying: [
      { id: "server-a/search", kind: "tool", name: "search", tokens: 500 },
    ],
    warning: makeWarning({ score: "35", label: "Watch it", symbol: "=" }),
  });

  let reads = 0;
  const unloaded = [];
  const deps = {
    async read() {
      reads += 1;
      return reads === 1 ? initial : afterMove;
    },
    async unload(id) {
      unloaded.push(id);
      return { ok: true };
    },
  };

  const view = await handleUnload(
    { action: ["unload"], item: ["server-a/search"] },
    deps,
  );
  assert.deepEqual(unloaded, ["server-a/search"]);

  const html = renderNodes(view.body);
  const loadedControls = parseUnloadControls(sectionHtml(html, "Loaded items"));
  assert.deepEqual(
    loadedControls.map((c) => c.item),
    ["server-b/search", "skill/search"],
  );
  assertDistinctNames(loadedControls);
  assert.match(loadedControls[0].accessibleName, /tool/i);
  assert.match(loadedControls[1].accessibleName, /skill/i);

  const retainedHtml = sectionHtml(html, "Unloaded, but still counting");
  assert.ok(retainedHtml.length > 0);
  assert.match(retainedHtml, /tool: search/);
  assert.doesNotMatch(retainedHtml, /<button\b/i);
  assert.doesNotMatch(retainedHtml, /<form\b/i);
  assertKeyboardReady(view, loadedControls);

  const retainedWithNewSession = loadedItemsView(afterMove, undefined, {
    supported: false,
    reason: "Manual restart required.",
  });
  const retainedWithSessionHtml = sectionHtml(
    renderNodes(retainedWithNewSession.body),
    "Still in the conversation",
  );
  assert.ok(retainedWithSessionHtml.length > 0);
  assert.doesNotMatch(retainedWithSessionHtml, /Unload /);
  assert.equal(
    parseUnloadControls(retainedWithSessionHtml).length,
    0,
    "retained rows must not have unload controls",
  );
});

test("refreshing after a refusal keeps distinct names, submitted ids, and size ordering", async () => {
  const initial = makeSnapshot({
    loaded: [
      { id: "tool-1", kind: "tool", name: "fetch", tokens: 600 },
      { id: "tool-2", kind: "tool", name: "fetch", tokens: 300 },
      { id: "skill-1", kind: "skill", name: "fetch", tokens: 200 },
    ],
  });
  const afterRefusal = makeSnapshot({
    loaded: [
      { id: "tool-1", kind: "tool", name: "fetch", tokens: 250 },
      { id: "tool-2", kind: "tool", name: "fetch", tokens: 650 },
      { id: "skill-1", kind: "skill", name: "fetch", tokens: 200 },
    ],
  });

  let phase = 0;
  const unloadCalls = [];
  const deps = {
    async read() {
      phase += 1;
      return phase <= 2 ? initial : afterRefusal;
    },
    async unload(id) {
      unloadCalls.push(id);
      return { ok: false, message: "Still active <script>x</script>" };
    },
  };

  const refusedView = await handleUnload(
    { action: ["unload"], item: ["tool-1"] },
    deps,
  );
  assert.deepEqual(unloadCalls, ["tool-1"]);
  assert.match(refusedView.announcement ?? "", /fetch was not unloaded/);
  const refusedControls = parseUnloadControls(renderNodes(refusedView.body));
  assert.deepEqual(
    refusedControls.map((c) => c.item),
    ["tool-1", "tool-2", "skill-1"],
  );
  assertDistinctNames(refusedControls);
  assert.doesNotMatch(renderNodes(refusedView.body), /<script>/i);
  assert.match(
    renderNodes(refusedView.body),
    /&lt;script&gt;x&lt;\/script&gt;/,
  );
  assertKeyboardReady(refusedView, refusedControls);

  const refreshedView = await handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    deps,
  );
  assert.deepEqual(unloadCalls, ["tool-1"]);
  const refreshedControls = parseUnloadControls(
    renderNodes(refreshedView.body),
  );
  assert.deepEqual(
    refreshedControls.map((c) => c.item),
    ["tool-2", "tool-1", "skill-1"],
  );
  assertDistinctNames(refreshedControls);
  assert.equal(
    refreshedControls[0].accessibleName,
    refusedControls[1].accessibleName,
  );
  assert.equal(
    refreshedControls[1].accessibleName,
    refusedControls[0].accessibleName,
  );
  assert.equal(
    refreshedControls[2].accessibleName,
    refusedControls[2].accessibleName,
  );
  assertKeyboardReady(refreshedView, refreshedControls);
});

test("hostile colliding names and ids are escaped in rendered controls", () => {
  const hostile = `<img src=x onerror="alert(1)"> & 'same'`;
  const view = loadedItemsView(
    makeSnapshot({
      loaded: [
        { id: "a&<b>", kind: "tool", name: hostile, tokens: 400 },
        { id: "c&<d>", kind: "tool", name: hostile, tokens: 200 },
      ],
    }),
  );
  const page = renderPage(view);
  assert.doesNotMatch(page, /<img\b/i);
  assert.doesNotMatch(page, /onerror="/i);
  const controls = parseUnloadControls(renderNodes(view.body));
  assertDistinctNames(controls);
  assert.equal(controls[0].item, "a&<b>");
  assert.equal(controls[1].item, "c&<d>");
  assert.match(controls[0].accessibleName, /a&<b>/);
  assert.match(controls[1].accessibleName, /c&<d>/);
  assertKeyboardReady(view, controls);
});
