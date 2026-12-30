import test from "node:test";
import assert from "node:assert/strict";
import { REFRESH_LOADED_ITEMS_ACTION } from "../packages/picker/src/loaded-items.ts";
import { handleUnloadWithOtherView } from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = (score = "12") => ({
  score,
  level: "good",
  label: "Good",
  symbol: "✓",
  message: null,
  note: null,
  confirm: "none",
});

const row = (id, kind, name, tokens = 10) => ({ id, kind, name, tokens });
const snapshot = (loaded, staying = [], score = "12") => ({
  loaded,
  staying,
  warning: warning(score),
});

function findSection(view, heading) {
  return view.body.find((node) =>
    node.children?.some(
      (child) => child.tag === "h2" && child.children[0] === heading,
    ),
  );
}

function sectionHtml(view, heading = "Not loaded by Tool Belts") {
  const section = findSection(view, heading);
  assert.ok(section, `Expected section: ${heading}`);
  return renderNodes([section]);
}

function formCount(view) {
  return renderNodes(view.body).match(/<form\b/g)?.length ?? 0;
}

function assertNoExternalControls(view) {
  const other = sectionHtml(view);
  assert.doesNotMatch(other, /<form\b|<button\b|Unload /);
}

test("backwards compatible separate report and omitted report still work", async () => {
  const before = snapshot([row("remove", "skill", "guide", 20)], [], "20");
  const after = snapshot([row("keep", "tool", "local-tool", 10)], [], "10");
  let reads = 0;

  const withoutOther = await handleUnloadWithOtherView(
    { item: ["remove"] },
    {
      async read() {
        reads += 1;
        return reads === 1 ? before : after;
      },
      async unload() {
        return { ok: true };
      },
    },
  );
  assert.equal(reads, 2);
  assert.equal(
    findSection(withoutOther, "Not loaded by Tool Belts"),
    undefined,
  );

  reads = 0;
  const withOther = await handleUnloadWithOtherView(
    { item: ["remove"] },
    {
      async read() {
        reads += 1;
        return reads === 1 ? before : after;
      },
      async unload() {
        return { ok: true };
      },
    },
    {
      supported: true,
      items: [
        { kind: "tool", name: "local-tool", tokens: 40 },
        { kind: "tool", name: "external", tokens: 25 },
      ],
    },
  );
  assert.equal(reads, 2);
  assert.match(renderNodes(withOther.body), /Good<\/strong> 10/);
  const other = sectionHtml(withOther);
  assert.doesNotMatch(other, /tool local-tool:/);
  assert.match(other, /tool external: about 25 tokens \(estimate\)/);
  assertNoExternalControls(withOther);
  assert.equal(formCount(withOther), 1);
});

test("paired read uses only the post-unload report and requires no extra read", async () => {
  const before = snapshot([row("remove", "skill", "guide", 20)], [], "20");
  const after = snapshot([], [], "0");
  const beforeReport = {
    supported: true,
    items: [{ kind: "tool", name: "old-external", tokens: 999 }],
  };
  const afterReport = {
    supported: true,
    items: [{ kind: "tool", name: "new-external", tokens: 35 }],
  };
  let reads = 0;

  const view = await handleUnloadWithOtherView(
    { item: ["remove"] },
    {
      async read() {
        reads += 1;
        if (reads === 1) return { snapshot: before, otherReport: beforeReport };
        return { snapshot: after, otherReport: afterReport };
      },
      async unload(id) {
        assert.equal(id, "remove");
        return { ok: true };
      },
    },
  );

  assert.equal(reads, 2);
  const html = renderNodes(view.body);
  assert.match(html, /guide unloaded\./);
  assert.match(html, /Good<\/strong> 0/);
  const other = sectionHtml(view);
  assert.doesNotMatch(other, /old-external|999/);
  assert.match(other, /tool new-external: about 35 tokens \(estimate\)/);
  assert.match(other, /1 item: about 35 tokens \(estimate\)/);
  assertNoExternalControls(view);
  assert.equal(formCount(view), 0);
});

test("paired read never falls back to a stale static report argument", async () => {
  const before = snapshot([row("remove", "tool", "inside", 10)], [], "10");
  const after = snapshot([], [], "0");
  let reads = 0;

  const view = await handleUnloadWithOtherView(
    { item: ["remove"] },
    {
      async read() {
        reads += 1;
        if (reads === 1) {
          return {
            snapshot: before,
            otherReport: {
              supported: true,
              items: [{ kind: "skill", name: "before-only", tokens: 500 }],
            },
          };
        }
        return { snapshot: after };
      },
      async unload() {
        return { ok: true };
      },
    },
    {
      supported: true,
      items: [{ kind: "skill", name: "stale-static", tokens: 777 }],
    },
  );

  assert.equal(reads, 2);
  assert.equal(findSection(view, "Not loaded by Tool Belts"), undefined);
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /before-only|stale-static|500|777/);
  assert.match(html, /Good<\/strong> 0/);
});

test("handles transition from reported to unsupported after unload", async () => {
  const before = snapshot([row("remove", "tool", "inside", 15)], [], "15");
  const after = snapshot([], [], "0");
  let reads = 0;

  const view = await handleUnloadWithOtherView(
    { item: ["remove"] },
    {
      async read() {
        reads += 1;
        if (reads === 1) {
          return {
            snapshot: before,
            otherReport: {
              supported: true,
              items: [{ kind: "tool", name: "stale-tool", tokens: 420 }],
            },
          };
        }
        return {
          snapshot: after,
          otherReport: { supported: false, reason: "agent stopped reporting" },
        };
      },
      async unload() {
        return { ok: true };
      },
    },
  );

  assert.equal(reads, 2);
  const html = renderNodes(view.body);
  assert.match(html, /inside unloaded\./);
  assert.match(html, /Good<\/strong> 0/);
  const other = sectionHtml(view);
  assert.match(
    other,
    /This agent does not report them: agent stopped reporting/,
  );
  assert.doesNotMatch(other, /stale-tool|420/);
  assertNoExternalControls(view);
  assert.equal(formCount(view), 0);
});

test("shows missing sizes and updated totals without leaking stale counts", async () => {
  const before = snapshot([row("remove", "skill", "guide", 25)], [], "25");
  const after = snapshot([], [], "0");
  let reads = 0;

  const view = await handleUnloadWithOtherView(
    { item: ["remove"] },
    {
      async read() {
        reads += 1;
        if (reads === 1) {
          return {
            snapshot: before,
            otherReport: {
              supported: true,
              items: [{ kind: "tool", name: "old-known", tokens: 300 }],
            },
          };
        }
        return {
          snapshot: after,
          otherReport: {
            supported: true,
            items: [
              { kind: "tool", name: "mystery-tool", tokens: null },
              { kind: "skill", name: "known-skill", tokens: 40 },
            ],
          },
        };
      },
      async unload() {
        return { ok: true };
      },
    },
  );

  assert.equal(reads, 2);
  const html = renderNodes(view.body);
  assert.match(html, /Good<\/strong> 0/);
  const other = sectionHtml(view);
  assert.doesNotMatch(other, /old-known|300/);
  assert.match(
    other,
    /2 items: about 40 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(other, /tool mystery-tool: Size not known/);
  assert.match(other, /skill known-skill: about 40 tokens \(estimate\)/);
  assertNoExternalControls(view);
  assert.equal(formCount(view), 0);
});

test("filters a retained item out of the paired post-unload report", async () => {
  const before = snapshot([row("remove", "skill", "guide", 30)], [], "30");
  const after = snapshot([], [row("stay", "skill", "guide", 30)], "30");
  let reads = 0;

  const view = await handleUnloadWithOtherView(
    { item: ["remove"] },
    {
      async read() {
        reads += 1;
        if (reads === 1) {
          return {
            snapshot: before,
            otherReport: {
              supported: true,
              items: [{ kind: "tool", name: "old-ext", tokens: 200 }],
            },
          };
        }
        return {
          snapshot: after,
          otherReport: {
            supported: true,
            items: [
              { kind: "skill", name: "guide", tokens: 90 },
              { kind: "tool", name: "new-ext", tokens: 15 },
            ],
          },
        };
      },
      async unload() {
        return { ok: true };
      },
      newSession: { supported: true },
    },
  );

  assert.equal(reads, 2);
  const html = renderNodes(view.body);
  assert.match(html, /Good<\/strong> 30/);
  assert.match(view.announcement, /guide unloaded\./);
  assert.match(view.announcement, /Still in the conversation: skill guide/);
  const retained = sectionHtml(view, "Still in the conversation");
  assert.match(retained, /skill: guide/);
  const other = sectionHtml(view);
  assert.doesNotMatch(other, /skill guide:|old-ext|200/);
  assert.match(other, /tool new-ext: about 15 tokens \(estimate\)/);
  assert.match(other, /1 item: about 15 tokens \(estimate\)/);
  assertNoExternalControls(view);
  assert.equal(formCount(view), 1);
});

test("refresh failure omits stale totals and recovery renders the fresh paired snapshot", async () => {
  const initial = snapshot([row("remove", "tool", "inside", 20)], [], "20");
  const recovered = snapshot([], [], "0");
  let mode = "post-unload-fail";
  let reads = 0;

  const deps = {
    async read() {
      reads += 1;
      if (mode === "post-unload-fail") {
        if (reads === 1) {
          return {
            snapshot: initial,
            otherReport: {
              supported: true,
              items: [{ kind: "tool", name: "stale-ext", tokens: 600 }],
            },
          };
        }
        throw new Error("read failed");
      }
      if (mode === "refresh-fail") {
        throw new Error("still down");
      }
      return {
        snapshot: recovered,
        otherReport: {
          supported: true,
          items: [{ kind: "tool", name: "fresh-ext", tokens: 45 }],
        },
      };
    },
    async unload() {
      return { ok: true };
    },
  };

  const failedUnloadRead = await handleUnloadWithOtherView(
    { item: ["remove"] },
    deps,
  );
  assert.equal(reads, 2);
  assert.equal(
    findSection(failedUnloadRead, "Not loaded by Tool Belts"),
    undefined,
  );
  assert.doesNotMatch(renderNodes(failedUnloadRead.body), /stale-ext|600/);
  assert.match(
    renderNodes(failedUnloadRead.body),
    /Refresh loaded items and score/,
  );

  mode = "refresh-fail";
  reads = 0;
  const failedRefresh = await handleUnloadWithOtherView(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    deps,
  );
  assert.equal(reads, 1);
  assert.equal(
    findSection(failedRefresh, "Not loaded by Tool Belts"),
    undefined,
  );
  assert.match(renderNodes(failedRefresh.body), /Refresh failed\./);
  assert.doesNotMatch(renderNodes(failedRefresh.body), /stale-ext|600/);

  mode = "recovered";
  reads = 0;
  const recoveredView = await handleUnloadWithOtherView(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    deps,
  );
  assert.equal(reads, 1);
  const html = renderNodes(recoveredView.body);
  assert.match(html, /Loaded items and score refreshed\./);
  assert.match(html, /Good<\/strong> 0/);
  const other = sectionHtml(recoveredView);
  assert.doesNotMatch(other, /stale-ext|600/);
  assert.match(other, /tool fresh-ext: about 45 tokens \(estimate\)/);
  assert.match(other, /1 item: about 45 tokens \(estimate\)/);
  assertNoExternalControls(recoveredView);
  assert.equal(formCount(recoveredView), 0);
});

test("missing target item uses a single paired read without calling unload", async () => {
  const current = snapshot([row("keep", "tool", "inside", 10)], [], "10");
  let reads = 0;
  let unloadCalls = 0;

  const view = await handleUnloadWithOtherView(
    { item: ["missing"] },
    {
      async read() {
        reads += 1;
        return {
          snapshot: current,
          otherReport: {
            supported: true,
            items: [{ kind: "skill", name: "external", tokens: null }],
          },
        };
      },
      async unload() {
        unloadCalls += 1;
        return { ok: true };
      },
    },
  );

  assert.equal(reads, 1);
  assert.equal(unloadCalls, 0);
  assert.match(view.announcement, /That item is not loaded\./);
  const other = sectionHtml(view);
  assert.match(other, /skill external: Size not known/);
  assertNoExternalControls(view);
  assert.equal(formCount(view), 1);
});
