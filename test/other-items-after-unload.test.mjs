import test from "node:test";
import assert from "node:assert/strict";
import { handleUnloadWithOtherView } from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = {
  score: "12",
  level: "good",
  label: "Good",
  symbol: "✓",
  message: null,
  note: null,
  confirm: "none",
};

const row = (id, kind, name, tokens = 10) => ({ id, kind, name, tokens });
const snapshot = (loaded, staying = [], nextWarning = warning) => ({
  loaded,
  staying,
  warning: nextWarning,
});

function sectionHtml(view) {
  const section = view.body.find((node) =>
    node.children?.some(
      (child) =>
        child.tag === "h2" && child.children[0] === "Not loaded by Tool Belts",
    ),
  );
  assert.ok(section);
  return renderNodes([section]);
}

function controls(view) {
  return renderNodes(view.body).match(/<form\b/g)?.length ?? 0;
}

test("successful unload keeps current outside summary, retained controls, status, and score", async () => {
  const before = snapshot([row("remove", "skill", "guide")]);
  const after = snapshot([], [row("keep", "skill", "guide")]);
  let reads = 0;
  const deps = {
    async read() {
      reads += 1;
      return reads === 1 ? before : after;
    },
    async unload(id) {
      assert.equal(id, "remove");
      return { ok: true };
    },
  };
  const view = await handleUnloadWithOtherView({ item: ["remove"] }, deps, {
    supported: true,
    items: [
      { kind: "skill", name: "guide", tokens: 90 },
      { kind: "tool", name: "outside", tokens: null },
    ],
  });
  const html = renderNodes(view.body);
  assert.match(html, /guide unloaded\./);
  assert.match(html, /Good<\/strong> 12/);
  assert.match(html, /outside: Size not known/);
  assert.doesNotMatch(sectionHtml(view), /skill guide:/);
  assert.equal(controls(view), 0);
  assert.match(html, /outside/);
});

test("other usage unload actions share an overlapping request", async () => {
  let resolveUnload;
  let unloads = 0;
  let reads = 0;
  const deps = {
    async read() {
      reads += 1;
      return snapshot(reads === 1 ? [row("shared", "skill", "guide")] : []);
    },
    unload() {
      unloads += 1;
      return new Promise((resolve) => {
        resolveUnload = resolve;
      });
    },
  };
  const report = { supported: true, items: [] };
  const first = handleUnloadWithOtherView({ item: ["shared"] }, deps, report);
  const overlapping = handleUnloadWithOtherView(
    { item: ["shared"] },
    deps,
    report,
  );
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(unloads, 1);
  resolveUnload({ ok: true });
  await Promise.all([first, overlapping]);
  assert.equal(reads, 2);
});

test("overlapping unloads keep each request's outside-item snapshot", async () => {
  const unloadResolvers = new Map();
  const readResolvers = new Map();
  let reads = 0;
  let unloads = 0;
  const started = (count, getCount) =>
    new Promise((resolve) => {
      const check = () => {
        if (getCount() === count) resolve();
        else setImmediate(check);
      };
      check();
    });
  const deps = {
    async read() {
      reads += 1;
      const index = reads;
      if (index === 1) return snapshot([row("a", "skill", "alpha")]);
      if (index === 2) return snapshot([row("b", "tool", "beta")]);
      return new Promise((resolve) => readResolvers.set(index, resolve));
    },
    unload(id) {
      unloads += 1;
      return new Promise((resolve) => unloadResolvers.set(id, resolve));
    },
  };
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "alpha", tokens: 12 },
      { kind: "tool", name: "beta", tokens: 15 },
      { kind: "skill", name: "outside", tokens: 20 },
    ],
  };
  const first = handleUnloadWithOtherView({ item: ["a"] }, deps, report);
  const second = handleUnloadWithOtherView({ item: ["b"] }, deps, report);
  await started(2, () => unloads);
  unloadResolvers.get("a")({ ok: true });
  unloadResolvers.get("b")({ ok: true });
  await started(4, () => reads);
  readResolvers.get(3)(snapshot([row("a", "skill", "alpha")]));
  readResolvers.get(4)(snapshot([row("b", "tool", "beta")]));

  const [firstView, secondView] = await Promise.all([first, second]);
  assert.doesNotMatch(sectionHtml(firstView), /skill alpha:/);
  assert.match(sectionHtml(firstView), /tool beta:/);
  assert.doesNotMatch(sectionHtml(secondView), /tool beta:/);
  assert.match(sectionHtml(secondView), /skill alpha:/);
});

test("failed unload preserves its status and outside items never gain controls or score", async () => {
  const current = snapshot([row("stay", "tool", "inside")]);
  const view = await handleUnloadWithOtherView(
    { item: ["stay"] },
    {
      async read() {
        return current;
      },
      async unload() {
        return { ok: false, message: "Busy." };
      },
    },
    {
      supported: true,
      items: [{ kind: "skill", name: "outside", tokens: 25 }],
    },
  );
  const html = renderNodes(view.body);
  assert.match(html, /inside was not unloaded\. Busy\./);
  assert.match(html, /Good<\/strong> 12/);
  assert.match(sectionHtml(view), /1 item: about 25 tokens/);
  assert.equal(controls(view), 1);
  assert.doesNotMatch(sectionHtml(view), /Unload/);
});

test("unavailable report remains visible after unload", async () => {
  let reads = 0;
  const view = await handleUnloadWithOtherView(
    { item: ["remove"] },
    {
      async read() {
        reads += 1;
        return snapshot(reads === 1 ? [row("remove", "tool", "inside")] : []);
      },
      async unload() {
        return { ok: true };
      },
    },
    { supported: false, reason: "not available" },
  );
  assert.match(
    sectionHtml(view),
    /This agent does not report them: not available/,
  );
  assert.match(renderNodes(view.body), /inside unloaded\./);
});

test("keeps the refresh view when snapshots stay unavailable after unload", async () => {
  let reads = 0;
  const view = await handleUnloadWithOtherView(
    { item: ["remove"] },
    {
      async read() {
        reads += 1;
        if (reads === 1) return snapshot([row("remove", "tool", "inside")]);
        throw new Error("snapshot unavailable");
      },
      async unload() {
        return { ok: true };
      },
    },
    {
      supported: true,
      items: [{ kind: "skill", name: "outside", tokens: 25 }],
    },
  );

  const html = renderNodes(view.body);
  assert.equal(reads, 2);
  assert.match(view.announcement, /inside unloaded\./);
  assert.match(html, /updated size and score data are unavailable/);
  assert.match(html, /Refresh loaded items and score/);
  assert.doesNotMatch(html, /Good<\/strong> 12|Unload inside/);
});

test("uses refreshed outside report when a size changes from unknown to zero", async () => {
  const deps = {
    async read() {
      return snapshot([]);
    },
    async unload() {
      return { ok: false, message: "No item was loaded." };
    },
  };
  const unknown = await handleUnloadWithOtherView({ item: ["missing"] }, deps, {
    supported: true,
    items: [{ kind: "tool", name: "outside", tokens: null }],
  });
  const zero = await handleUnloadWithOtherView({ item: ["missing"] }, deps, {
    supported: true,
    items: [{ kind: "tool", name: "outside", tokens: 0 }],
  });
  assert.match(sectionHtml(unknown), /Size not known/);
  assert.match(sectionHtml(zero), /about 0 tokens \(estimate\)/);
  assert.equal(controls(unknown), 0);
  assert.equal(controls(zero), 0);
});
