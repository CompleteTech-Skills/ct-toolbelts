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

function controls(view) {
  return renderNodes(view.body).match(/<form\b/g)?.length ?? 0;
}

test("repeated refresh failures preserve retry until a fresh snapshot recovers", async () => {
  let reads = 0;
  let unloads = 0;
  const before = snapshot([row("target", "Target", 700)], [], "91");
  const recovered = snapshot(
    [row("small", "Small", 450), row("large", "Large", 1_200)],
    [row("retained", "Retained text", 330)],
    "24",
  );
  const deps = {
    async read() {
      reads += 1;
      if (reads === 1) return before;
      if (reads < 5) throw new Error("snapshot temporarily unavailable");
      return recovered;
    },
    async unload(id) {
      unloads += 1;
      assert.equal(id, "target");
      return { ok: true };
    },
  };

  const unavailable = await handleUnload({ item: ["target"] }, deps);
  assert.equal(unloads, 1);
  assert.match(unavailable.announcement, /Target unloaded\./);
  assert.match(
    unavailable.announcement,
    /updated size and score data are unavailable/,
  );
  assert.equal(controls(unavailable), 1);
  assert.doesNotMatch(
    renderNodes(unavailable.body),
    /Good<\/strong> 91|Unload Target/,
  );

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const retry = await handleUnload(
      { action: [REFRESH_LOADED_ITEMS_ACTION] },
      deps,
    );
    const html = renderNodes(retry.body);
    assert.equal(unloads, 1);
    assert.equal(controls(retry), 1);
    assert.match(html, /updated size and score data are unavailable/);
    assert.match(html, /Refresh loaded items and score/);
    assert.doesNotMatch(html, /Good<\/strong> 91|Unload Target|Retained text/);
  }

  const refreshed = await handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    deps,
  );
  const html = renderNodes(refreshed.body);
  assert.equal(reads, 5);
  assert.equal(unloads, 1);
  assert.match(html, /Good<\/strong> 24/);
  assert.ok(html.indexOf("Large") < html.indexOf("Small"));
  assert.match(html, /Retained text/);
  assert.match(refreshed.announcement, /Loaded items and score refreshed/);
  assert.match(refreshed.announcement, /24/);
  assert.match(refreshed.announcement, /Still counting: Retained text\./);
});
