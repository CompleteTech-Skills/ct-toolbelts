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
