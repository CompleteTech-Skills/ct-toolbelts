import test from "node:test";
import assert from "node:assert/strict";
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

test("filters other items using the same snapshot that built the page without a third read", async () => {
  const before = snapshot([row("remove", "skill", "guide", 20)], [], "20");
  const after = snapshot([row("keep", "tool", "local-tool", 10)], [], "10");
  const driftingNextRead = snapshot([], [], "0");
  let reads = 0;

  const view = await handleUnloadWithOtherView(
    { item: ["remove"] },
    {
      async read() {
        reads += 1;
        if (reads === 1) return before;
        if (reads === 2) return after;
        return driftingNextRead;
      },
      async unload(id) {
        assert.equal(id, "remove");
        return { ok: true };
      },
    },
    {
      supported: true,
      items: [
        { kind: "skill", name: "guide", tokens: 90 },
        { kind: "tool", name: "local-tool", tokens: 40 },
        { kind: "tool", name: "external", tokens: 25 },
      ],
    },
  );

  assert.equal(reads, 2);
  const html = renderNodes(view.body);
  assert.match(html, /guide unloaded\./);
  assert.match(html, /Good<\/strong> 10/);
  assert.match(view.announcement, /guide unloaded\./);

  const other = sectionHtml(view);
  assert.match(other, /skill guide: about 90 tokens \(estimate\)/);
  assert.doesNotMatch(other, /tool local-tool:/);
  assert.match(other, /tool external: about 25 tokens \(estimate\)/);
  assert.match(other, /2 items: about 115 tokens \(estimate\)/);
  assert.doesNotMatch(other, /<form\b|<button\b|Unload /);
  assert.equal(formCount(view), 1);
});

test("keeps a retained skill out of other items and preserves announcement and new-session offer", async () => {
  const before = snapshot([row("remove", "skill", "guide", 30)], [], "30");
  const after = snapshot([], [row("stay", "skill", "guide", 30)], "30");
  const driftingNextRead = snapshot([], [], "0");
  let reads = 0;

  const view = await handleUnloadWithOtherView(
    { item: ["remove"] },
    {
      async read() {
        reads += 1;
        if (reads === 1) return before;
        if (reads === 2) return after;
        return driftingNextRead;
      },
      async unload(id) {
        assert.equal(id, "remove");
        return { ok: true };
      },
      newSession: { supported: true },
    },
    {
      supported: true,
      items: [
        { kind: "skill", name: "guide", tokens: 90 },
        { kind: "tool", name: "external", tokens: 15 },
      ],
    },
  );

  assert.equal(reads, 2);
  const html = renderNodes(view.body);
  assert.match(html, /guide unloaded\./);
  assert.match(html, /Good<\/strong> 30/);
  assert.match(view.announcement, /guide unloaded\./);
  assert.match(view.announcement, /Still in the conversation: skill guide/);

  const retained = sectionHtml(view, "Still in the conversation");
  assert.match(retained, /skill: guide/);
  assert.match(retained, /Start a new session/);

  const other = sectionHtml(view);
  assert.doesNotMatch(other, /skill guide:/);
  assert.match(other, /tool external: about 15 tokens \(estimate\)/);
  assert.match(other, /1 item: about 15 tokens \(estimate\)/);
  assert.doesNotMatch(other, /<form\b|<button\b|Unload /);
  assert.equal(formCount(view), 1);
});

test("unsuccessful unload uses the post-action snapshot once without changing score or adding controls", async () => {
  const before = snapshot([row("stay", "tool", "inside", 12)], [], "12");
  const after = snapshot([row("stay", "tool", "inside", 12)], [], "12");
  const driftingNextRead = snapshot([], [], "0");
  let reads = 0;

  const view = await handleUnloadWithOtherView(
    { item: ["stay"] },
    {
      async read() {
        reads += 1;
        if (reads === 1) return before;
        if (reads === 2) return after;
        return driftingNextRead;
      },
      async unload() {
        return { ok: false, message: "Busy." };
      },
    },
    {
      supported: true,
      items: [
        { kind: "tool", name: "inside", tokens: 50 },
        { kind: "skill", name: "external", tokens: 25 },
      ],
    },
  );

  assert.equal(reads, 2);
  const html = renderNodes(view.body);
  assert.match(html, /inside was not unloaded\. Busy\./);
  assert.match(html, /Good<\/strong> 12/);
  assert.equal(view.announcement, "inside was not unloaded. Busy.");

  const other = sectionHtml(view);
  assert.doesNotMatch(other, /tool inside:/);
  assert.match(other, /skill external: about 25 tokens \(estimate\)/);
  assert.doesNotMatch(other, /<form\b|<button\b|Unload /);
  assert.equal(formCount(view), 1);
});

test("omits other-items breakdown when the updated snapshot read fails after unload", async () => {
  let reads = 0;
  const view = await handleUnloadWithOtherView(
    { item: ["remove"] },
    {
      async read() {
        reads += 1;
        if (reads === 1) {
          return snapshot([row("remove", "skill", "guide", 20)], [], "20");
        }
        throw new Error("snapshot unavailable");
      },
      async unload() {
        return { ok: true };
      },
      newSession: { supported: true },
    },
    {
      supported: true,
      items: [
        { kind: "skill", name: "guide", tokens: 20 },
        { kind: "tool", name: "external", tokens: 25 },
      ],
    },
  );

  assert.equal(reads, 2);
  assert.equal(findSection(view, "Not loaded by Tool Belts"), undefined);
  assert.match(view.announcement, /guide unloaded\./);
  const html = renderNodes(view.body);
  assert.match(html, /updated size and score data are unavailable/);
  assert.match(html, /Refresh loaded items and score/);
  assert.doesNotMatch(html, /external/);
  assert.equal(formCount(view), 1);
});

test("unsupported report stays visible with a single post-action read and no extra controls", async () => {
  const before = snapshot([row("remove", "tool", "inside", 10)], [], "10");
  const after = snapshot([], [], "0");
  const driftingNextRead = snapshot(
    [row("remove", "tool", "inside", 10)],
    [],
    "10",
  );
  let reads = 0;

  const view = await handleUnloadWithOtherView(
    { item: ["remove"] },
    {
      async read() {
        reads += 1;
        if (reads === 1) return before;
        if (reads === 2) return after;
        return driftingNextRead;
      },
      async unload() {
        return { ok: true };
      },
    },
    { supported: false, reason: "agent does not report" },
  );

  assert.equal(reads, 2);
  const html = renderNodes(view.body);
  assert.match(html, /inside unloaded\./);
  assert.match(html, /Good<\/strong> 0/);
  assert.match(view.announcement, /inside unloaded\./);

  const other = sectionHtml(view);
  assert.match(other, /This agent does not report them: agent does not report/);
  assert.doesNotMatch(other, /<form\b|<button\b|Unload /);
  assert.equal(formCount(view), 0);
});
