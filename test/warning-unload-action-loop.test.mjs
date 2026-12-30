import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { createWarningUnloadActionLoop } from "../packages/picker/src/warning-unload-action-loop.ts";

const warning = (score, level = "warning") => ({
  score: String(score),
  level,
  label: level === "strong-warning" ? "Strong warning" : "Warning",
  symbol: level === "strong-warning" ? "!!" : "!",
  message: "Results may suffer with this much loaded.",
  note: null,
  confirm: level === "strong-warning" ? "click" : "none",
});
const row = (id, name, tokens) => ({ id, kind: "skill", name, tokens });
const snapshot = (loaded, staying = [], score = "30", level = "warning") => ({
  loaded,
  staying,
  warning: warning(score, level),
});
function scoreProposal(current, proposal) {
  const display =
    current.staying.length > 0 ? "75" : current.loaded.length > 0 ? "80" : "40";
  return {
    itemCount:
      current.loaded.length + current.staying.length + proposal.items.length,
    tokensUsed:
      current.loaded.reduce((sum, item) => sum + item.tokens, 0) +
      current.staying.reduce((sum, item) => sum + item.tokens, 0),
    contextCapacity: 1000,
    percentUsed: 20,
    rawScore: Number(display),
    display,
    level: display === "75" || display === "80" ? "strong-warning" : "warning",
  };
}

const options = { estimate: false, personPresent: true };
const proposal = {
  proposalId: "proposal-a",
  items: [
    { id: "large", kind: "skill", name: "Large" },
    { id: "new", kind: "tool", name: "New item" },
  ],
};

test("unloading rebuilds proposal score from the returned snapshot and clears prior confirmation", async () => {
  let current = snapshot([row("large", "Large", 400)], [], "30", "warning");
  let unloads = 0;
  const loop = await createWarningUnloadActionLoop({
    proposal,
    options,
    scoreProposal,
    deps: {
      async read() {
        return current;
      },
      async unload(id) {
        unloads += 1;
        assert.equal(id, "large");
        current = snapshot([], [], "10", "good");
        return { ok: true };
      },
    },
  });
  assert.match(renderNodes(loop.view.body), /Current score: 30/);
  assert.match(renderNodes(loop.view.body), /Proposed score: 80/);
  assert.match(renderNodes(loop.view.body), /Strong warning/);
  const result = await loop.handle({ item: ["large"] });
  const html = renderNodes(result.body);
  assert.equal(unloads, 1);
  assert.match(html, /Current score: 10/);
  assert.match(html, /Proposed score: 40/);
  assert.match(html, /Warning/);
  assert.doesNotMatch(html, /Strong warning/);
  assert.match(html, /proposal-a:unload-review-1/);
  assert.doesNotMatch(html, /proposal-a:unload-review-0/);
});

test("retained text remains in the refreshed proposal score", async () => {
  let current = snapshot([row("large", "Large", 400)], [], "30", "warning");
  const loop = await createWarningUnloadActionLoop({
    proposal,
    options,
    scoreProposal,
    deps: {
      async read() {
        return current;
      },
      async unload() {
        current = snapshot(
          [],
          [row("retained", "Retained text", 600)],
          "30",
          "warning",
        );
        return { ok: true };
      },
    },
  });
  const result = await loop.handle({ item: ["large"] });
  const html = renderNodes(result.body);
  assert.match(html, /Retained text/);
  assert.match(html, /Proposed score: 75/);
  assert.match(html, /Still counting: Retained text/);
});

test("refused unload refreshes the proposal from current state without another unload", async () => {
  let reads = 0;
  let unloads = 0;
  const loop = await createWarningUnloadActionLoop({
    proposal,
    options,
    scoreProposal,
    deps: {
      async read() {
        reads += 1;
        return snapshot([row("large", "Large", 400)], [], "30");
      },
      async unload() {
        unloads += 1;
        return { ok: false, message: "Still busy." };
      },
    },
  });
  const result = await loop.handle({ item: ["large"] });
  assert.match(renderNodes(result.body), /was not unloaded\. Still busy\./);
  assert.equal(reads, 3);
  assert.equal(unloads, 1);
});

test("failed refresh exposes only a read-only retry and retry rebuilds the review", async () => {
  let reads = 0;
  let unloads = 0;
  const loop = await createWarningUnloadActionLoop({
    proposal,
    options,
    scoreProposal,
    deps: {
      async read() {
        reads += 1;
        if (reads === 3) throw new Error("temporary");
        return snapshot(
          [row("large", "Large", 400)],
          [],
          reads === 4 ? "20" : "30",
        );
      },
      async unload() {
        unloads += 1;
        return { ok: true };
      },
    },
  });
  const unavailable = await loop.handle({ item: ["large"] });
  assert.match(renderNodes(unavailable.body), /Refresh loaded items and score/);
  assert.doesNotMatch(renderNodes(unavailable.body), /Unload Large/);
  const retried = await loop.handle({ action: ["refresh-loaded-items"] });
  assert.match(renderNodes(retried.body), /Current score: 20/);
  assert.equal(unloads, 1);
});
