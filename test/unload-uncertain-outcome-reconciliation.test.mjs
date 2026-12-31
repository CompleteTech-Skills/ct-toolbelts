import test from "node:test";
import assert from "node:assert/strict";
import {
  handleUnload,
  REFRESH_LOADED_ITEMS_ACTION,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = (score) => ({
  score,
  level: "good",
  label: "Good",
  symbol: "+",
  message: null,
  note: null,
  confirm: "none",
});

const snapshot = (loaded, staying = [], score = "18") => ({
  loaded,
  staying,
  warning: warning(score),
});

const row = (id, name, tokens) => ({ id, kind: "skill", name, tokens });

const initial = snapshot(
  [row("target", "Target", 700), row("old", "Old item", 250)],
  [],
  "91",
);
const afterUnload = snapshot(
  [row("next", "Next item", 420)],
  [row("target", "Retained target text", 310)],
  "24",
);

function forms(view) {
  return renderNodes(view.body).match(/<form\b/g)?.length ?? 0;
}

test("a lost reply reconciles to the fresh list while keeping the uncertain outcome clear", async () => {
  let reads = 0;
  const unloadCalls = [];
  const deps = {
    async read() {
      reads += 1;
      return reads === 1 ? initial : afterUnload;
    },
    async unload(id) {
      unloadCalls.push(id);
      assert.equal(id, "target");
      // The in-memory operation completes, but its reply is lost.
      throw new Error("reply lost after mutation");
    },
  };

  const view = await handleUnload({ item: ["target"] }, deps);
  const html = renderNodes(view.body);

  assert.deepEqual(unloadCalls, ["target"]);
  assert.equal(reads, 2);
  assert.match(
    view.announcement,
    /Target: the unload request failed, so its outcome could not be confirmed\./,
  );
  assert.match(html, /Good<\/strong> 24/);
  assert.match(html, /Next item/);
  assert.match(html, /Unloaded, but still counting/);
  assert.match(html, /Retained target text/);
  assert.doesNotMatch(html, /Good<\/strong> 91|Unload Target|Unload Old item/);
  assert.deepEqual(forms(view), 1);
});

test("an exception before mutation leaves the freshly observed target actionable", async () => {
  let reads = 0;
  const unloadCalls = [];
  const deps = {
    async read() {
      reads += 1;
      return initial;
    },
    async unload(id) {
      unloadCalls.push(id);
      throw new Error("failed before mutation");
    },
  };

  const view = await handleUnload({ item: ["target"] }, deps);
  const html = renderNodes(view.body);

  assert.deepEqual(unloadCalls, ["target"]);
  assert.equal(reads, 2);
  assert.match(view.announcement, /outcome could not be confirmed/);
  assert.match(html, /Good<\/strong> 91/);
  assert.match(html, /Unload Target/);
  assert.match(html, /Unload Old item/);
  assert.doesNotMatch(html, /Unloaded, but still counting/);
});

test("a failed refresh can be retried explicitly without submitting another unload", async () => {
  let reads = 0;
  const unloadCalls = [];
  const deps = {
    async read() {
      reads += 1;
      if (reads === 1) return initial;
      if (reads === 2) throw new Error("temporary read failure");
      return afterUnload;
    },
    async unload(id) {
      unloadCalls.push(id);
      assert.equal(id, "target");
      throw new Error("reply lost after mutation");
    },
  };

  const unavailable = await handleUnload({ item: ["target"] }, deps);
  const unavailableHtml = renderNodes(unavailable.body);
  assert.deepEqual(unloadCalls, ["target"]);
  assert.equal(reads, 2);
  assert.match(unavailable.announcement, /outcome could not be confirmed/);
  assert.match(unavailableHtml, /Refresh loaded items and score/);
  assert.doesNotMatch(unavailableHtml, /Unload Target|Good<\/strong> 91/);

  const refreshed = await handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    deps,
  );
  const refreshedHtml = renderNodes(refreshed.body);
  assert.deepEqual(unloadCalls, ["target"]);
  assert.equal(reads, 3);
  assert.match(refreshed.announcement, /Loaded items and score refreshed/);
  assert.match(refreshedHtml, /Good<\/strong> 24/);
  assert.match(refreshedHtml, /Next item/);
  assert.match(refreshedHtml, /Unloaded, but still counting/);
  assert.match(refreshedHtml, /Retained target text/);
  assert.doesNotMatch(refreshedHtml, /Unload Target|Unload Old item/);
  assert.equal(forms(refreshed), 1);
});
