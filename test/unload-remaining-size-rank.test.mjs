import test from "node:test";
import assert from "node:assert/strict";
import { handleUnload } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { unloadRemainingSizeRank } from "../packages/picker/src/unload-remaining-size-rank.ts";

const warning = (score) => ({
  score,
  level: "good",
  label: "Good",
  symbol: "+",
  message: null,
  note: null,
  confirm: "none",
});

const row = (id, name, tokens, kind = "skill") => ({
  id,
  kind,
  name,
  tokens,
});
const snapshot = (loaded, staying = [], score = "0") => ({
  loaded,
  staying,
  warning: warning(score),
});

async function unloadWith(before, after, targetId, result = { ok: true }) {
  const calls = [];
  let reads = 0;
  const view = await handleUnload(
    { item: [targetId] },
    {
      async read() {
        reads += 1;
        return reads === 1 ? before : after;
      },
      async unload(id) {
        calls.push(id);
        return result;
      },
    },
  );
  return { view, calls, reads };
}

test("successful unload announces the refreshed largest row, ties, and retained context", async () => {
  const removed = row("removed", "Guide", 900);
  const before = snapshot(
    [
      removed,
      row("runner", "Runner", 500),
      row("expanded", "Expanded skill", 300),
    ],
    [],
    "91",
  );
  const after = snapshot(
    [
      row("expanded", "Expanded skill", 700),
      row("tie", "Expanded skill", 700, "tool"),
      row("runner", "Runner", 500),
    ],
    [row("removed", "Guide", 120, "skill")],
    "42.7",
  );

  const { view, calls, reads } = await unloadWith(before, after, removed.id);
  assert.deepEqual(calls, [removed.id]);
  assert.equal(reads, 2);
  assert.match(view.announcement, /Guide unloaded\./);
  assert.match(view.announcement, /42\.7 Good/);
  const rank = unloadRemainingSizeRank(before, after, removed.id);
  assert.match(rank, /next largest.*Expanded skill.*700 tokens/i);
  assert.match(rank, /all 2 items tied/i);
  assert.match(rank, /Guide remains in context/i);
  assert.match(renderNodes(view.body), /Guide/);
  assert.match(view.announcement, /Still counting: Guide\./);
});

test("still-loaded target is reported as remaining in context", () => {
  const before = snapshot([row("target", "Guide", 900)]);
  const refreshed = snapshot([row("target", "Guide", 900)]);

  const rank = unloadRemainingSizeRank(before, refreshed, "target");

  assert.match(rank, /Guide remains in context/i);
  assert.match(rank, /Guide is still loaded after refresh/i);
  assert.doesNotMatch(rank, /Guide does not remain in context/i);
});

test("distinguishes no loaded rows with retained context from an empty context", async () => {
  const removed = row("removed", "Last", 900);
  const retained = await unloadWith(
    snapshot([removed], [], "90"),
    snapshot([], [row("removed", "Last", 250)], "25"),
    removed.id,
  );
  const retainedRank = unloadRemainingSizeRank(
    snapshot([removed], [], "90"),
    snapshot([], [row("removed", "Last", 250)], "25"),
    removed.id,
  );
  assert.match(retainedRank, /no loaded items remain/i);
  assert.match(retainedRank, /Last remains in context/i);

  const empty = await unloadWith(
    snapshot([removed], [], "90"),
    snapshot([], [], "0"),
    removed.id,
  );
  const emptyRank = unloadRemainingSizeRank(
    snapshot([removed], [], "90"),
    snapshot([], [], "0"),
    removed.id,
  );
  assert.match(emptyRank, /no loaded items remain/i);
  assert.match(emptyRank, /context is empty/i);
});

test("refusal does not announce a next item and failed refresh makes no ranking claim", async () => {
  const before = snapshot([
    row("target", "Target", 800),
    row("next", "Next", 400),
  ]);
  const refused = await unloadWith(
    before,
    snapshot(before.loaded, [], "80"),
    "target",
    { ok: false, message: "Still in use." },
  );
  assert.match(
    refused.view.announcement,
    /Target was not unloaded\. Still in use\./,
  );
  assert.doesNotMatch(refused.view.announcement, /next largest/i);
  assert.deepEqual(refused.calls, ["target"]);

  let reads = 0;
  let unloads = 0;
  const failed = await handleUnload(
    { item: ["target"] },
    {
      async read() {
        reads += 1;
        if (reads === 1) return before;
        throw new Error("refresh unavailable");
      },
      async unload() {
        unloads += 1;
        return { ok: true };
      },
    },
  );
  assert.equal(unloads, 1);
  assert.match(
    failed.announcement,
    /updated size and score data are unavailable/i,
  );
  assert.doesNotMatch(failed.announcement, /next largest/i);
});
