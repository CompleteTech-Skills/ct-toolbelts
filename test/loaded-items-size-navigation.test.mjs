import test from "node:test";
import assert from "node:assert/strict";
import {
  handleLoadedItemsSizeNavigation,
  loadedItemsSizePage,
} from "../packages/picker/src/loaded-items-size-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const row = (id, name, tokens) => ({ id, kind: "skill", name, tokens });
const warning = {
  score: "42%",
  level: "warning",
  label: "Warning",
  symbol: "!",
  message: "Current warning",
  note: null,
  confirm: "none",
};
const snapshot = (loaded, staying = [], scoreWarning = warning) => ({
  loaded,
  staying,
  warning: scoreWarning,
});

test("pages sort by size, disambiguate duplicate names by real IDs, and expose full snapshot warning and retained items", () => {
  const rows = [
    row("same-b", "same", 20),
    row("large", "large", 30),
    row("same-a", "same", 20),
  ];
  const page = loadedItemsSizePage(
    snapshot(rows, [row("retained", "retained", 40)]),
    { pageSize: 2 },
  );
  const html = renderNodes(page.view.body);
  assert.deepEqual([page.first, page.last, page.total], [1, 2, 3]);
  assert.equal(page.anchorId, "large");
  assert.match(html, /Current warning/);
  assert.match(html, /large/);
  assert.match(html, /same/);
  assert.match(html, /name="item" value="same-a"/);
  assert.match(html, /retained/);
  assert.match(html, /Showing 1–2 of 3 loaded items/);
});

test("first page has no Previous control and later pages can return to it", () => {
  const rows = [row("a", "a", 30), row("b", "b", 20), row("c", "c", 10)];
  const first = loadedItemsSizePage(snapshot(rows), { pageSize: 2 });
  const second = loadedItemsSizePage(snapshot(rows), {
    pageSize: 2,
    anchorId: "c",
  });
  assert.doesNotMatch(renderNodes(first.view.body), /Previous page/);
  assert.match(renderNodes(second.view.body), /Previous page/);
});

test("paged retained rows use the shared support and disambiguation experience", () => {
  const items = [
    { ...row("tool-2", "same", 20), kind: "tool" },
    { ...row("tool-1", "same", 30), kind: "tool" },
  ];
  const supported = loadedItemsSizePage(snapshot([], items), {
    newSession: { supported: true },
  });
  const supportedHtml = renderNodes(supported.view.body);
  assert.match(supportedHtml, /Still in the conversation/);
  assert.match(supportedHtml, /tool: same \(1 of 2\)/);
  assert.match(supportedHtml, /tool: same \(2 of 2\)/);
  assert.match(supportedHtml, /Start a new session/);
  assert.match(supported.view.announcement, /tool same, tool same/);
  const unsupported = loadedItemsSizePage(snapshot([], items), {
    newSession: { supported: false, reason: "Unavailable here." },
  });
  const unsupportedHtml = renderNodes(unsupported.view.body);
  assert.match(unsupportedHtml, /Unavailable here\./);
  assert.match(unsupportedHtml, /Start a new session in your agent\./);
  assert.doesNotMatch(unsupportedHtml, /name="action" value="new-session"/);
});

test("stable item anchor follows refreshed ranking and every page includes current warning", async () => {
  const fresh = snapshot(
    [row("new", "new", 90), row("b", "b", 20), row("a", "a", 10)],
    [],
    { ...warning, message: "Refreshed warning" },
  );
  const page = await handleLoadedItemsSizeNavigation(
    { action: ["loaded-items-size-page"], anchor: ["a"] },
    {
      pageSize: 2,
      async read() {
        return fresh;
      },
      async unload() {
        throw new Error("not expected");
      },
    },
  );
  assert.deepEqual([page.first, page.last, page.total], [3, 3, 3]);
  assert.equal(page.anchorId, "a");
  assert.match(renderNodes(page.view.body), /Refreshed warning/);
});

test("unload uses the real row ID, refusal preserves the anchored page, removal selects nearest survivor and clamps empty page", async () => {
  let current = snapshot([
    row("a", "duplicate", 50),
    row("b", "duplicate", 40),
    row("c", "c", 30),
  ]);
  let attempted = null;
  const deps = {
    pageSize: 2,
    async read() {
      return current;
    },
    async unload(id) {
      attempted = id;
      if (id === "b") return { ok: false, message: "Denied" };
      current = snapshot(current.loaded.filter((item) => item.id !== id));
      return { ok: true };
    },
  };
  const refused = await handleLoadedItemsSizeNavigation(
    { action: ["unload"], item: ["b"], anchor: ["a"] },
    deps,
  );
  assert.equal(attempted, "b");
  assert.equal(refused.anchorId, "a");
  assert.match(refused.view.announcement, /not unloaded/i);
  const refusedHtml = renderNodes(refused.view.body);
  assert.match(refusedHtml, /id="unload-item-[0-9a-f]{64}"/);
  assert.match(refusedHtml, /name="item" value="b"/);
  const removed = await handleLoadedItemsSizeNavigation(
    { action: ["unload"], item: ["b"], anchor: ["b"] },
    {
      ...deps,
      unload: async (id) => {
        attempted = id;
        current = snapshot(current.loaded.filter((item) => item.id !== id));
        return { ok: true };
      },
    },
  );
  assert.equal(attempted, "b");
  assert.equal(removed.anchorId, "c");
  current = snapshot([row("last", "last", 1)]);
  const empty = await handleLoadedItemsSizeNavigation(
    { action: ["unload"], item: ["last"], anchor: ["last"] },
    {
      ...deps,
      async unload(id) {
        attempted = id;
        current = snapshot(current.loaded.filter((item) => item.id !== id));
        return { ok: true };
      },
    },
  );
  assert.equal(empty.anchorId, null);
  assert.deepEqual([empty.first, empty.last, empty.total], [0, 0, 0]);
});

test("post-unload snapshot read failure preserves the outcome and offers refresh", async () => {
  let reads = 0;
  const before = snapshot([row("a", "a", 10)]);
  const result = await handleLoadedItemsSizeNavigation(
    { action: ["unload"], item: ["a"], anchor: ["a"] },
    {
      async read() {
        reads += 1;
        if (reads === 4) throw new Error("snapshot unavailable");
        return before;
      },
      async unload() {
        return { ok: true };
      },
    },
  );
  const html = renderNodes(result.view.body);
  assert.match(result.view.announcement, /a unloaded\./);
  assert.match(html, /updated size and score data are unavailable/i);
  assert.match(html, /name="action" value="refresh-loaded-items"/);
  assert.equal(result.total, 0);
});

test("refresh remains a recovery view while reads keep failing", async () => {
  const result = await handleLoadedItemsSizeNavigation(
    { action: ["refresh-loaded-items"] },
    {
      async read() {
        throw new Error("snapshot unavailable");
      },
      async unload() {
        throw new Error("not expected");
      },
    },
  );
  assert.match(result.view.announcement, /Refresh failed/);
  assert.match(
    renderNodes(result.view.body),
    /name="action" value="refresh-loaded-items"/,
  );
});

test("successful refresh restores the current paged snapshot", async () => {
  const current = snapshot([row("a", "a", 20), row("b", "b", 10)]);
  const result = await handleLoadedItemsSizeNavigation(
    { action: ["refresh-loaded-items"], anchor: ["b"] },
    {
      pageSize: 1,
      async read() {
        return current;
      },
      async unload() {
        throw new Error("not expected");
      },
    },
  );
  assert.deepEqual([result.first, result.last, result.total], [2, 2, 2]);
  assert.match(result.view.announcement, /Loaded items and score refreshed/);
  assert.match(renderNodes(result.view.body), /name="item" value="b"/);
});

test("unavailable post-unload reads keep the recovery sentence once", async () => {
  let reads = 0;
  const before = snapshot([row("a", "a", 10)]);
  const result = await handleLoadedItemsSizeNavigation(
    { action: ["unload"], item: ["a"], anchor: ["a"] },
    {
      async read() {
        reads += 1;
        if (reads >= 3) throw new Error("snapshot unavailable");
        return before;
      },
      async unload() {
        return { ok: true };
      },
    },
  );
  const sentence =
    "The updated size and score data are unavailable. Refresh to read the current state.";
  assert.equal(result.view.announcement.split(sentence).length - 1, 1);
});

test("unload announcement includes the retained note only once", async () => {
  const staying = [row("kept", "kept", 42)];
  const current = snapshot([row("a", "a", 10)], staying);
  const result = await handleLoadedItemsSizeNavigation(
    { action: ["unload"], item: ["a"], anchor: ["a"] },
    {
      newSession: { supported: true },
      async read() {
        return current;
      },
      async unload() {
        return { ok: true };
      },
    },
  );
  const sentence =
    "Still in the conversation: skill kept. These unloaded items still use context and count in the load score.";
  assert.equal(result.view.announcement.split(sentence).length - 1, 1);
});
