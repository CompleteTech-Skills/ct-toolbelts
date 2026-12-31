import test from "node:test";
import assert from "node:assert/strict";
import {
  explainUnloadSizeOrderMovement,
  renderUnloadSizeOrderMovementView,
  unloadSizeOrderMovementSection,
} from "../packages/picker/src/unload-size-order-movement.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

function row(id, kind, name, tokens) {
  return { id, kind, name, tokens };
}

function warning(overrides = {}) {
  return {
    score: "60%",
    level: "warning",
    label: "Warning",
    symbol: "!",
    message: "Results may suffer with this much loaded.",
    note: null,
    confirm: "none",
    ...overrides,
  };
}

function snapshot(loaded, staying = [], scoreWarning = warning()) {
  return { loaded, staying, warning: scoreWarning };
}

test("removal-only promotion explains disappearing leader and preserves refreshed score", () => {
  const before = snapshot([
    row('["skill","alpha"]', "skill", "alpha", 900),
    row('["skill","beta"]', "skill", "beta", 500),
    row('["skill","gamma"]', "skill", "gamma", 200),
  ]);
  const refreshedWarning = warning({
    score: "35%",
    level: "good",
    label: "Good",
    symbol: "+",
    message: null,
    note: "Estimate: item sizes are estimated.",
  });
  const after = snapshot(
    [
      row('["skill","beta"]', "skill", "beta", 500),
      row('["skill","gamma"]', "skill", "gamma", 200),
    ],
    [],
    refreshedWarning,
  );

  const movement = explainUnloadSizeOrderMovement(before, after);

  assert.equal(movement.kind, "removal-only");
  assert.deepEqual(movement.causes, ["removed-leader"]);
  assert.equal(movement.leaderSetChanged, true);
  assert.equal(movement.beforeTied, false);
  assert.equal(movement.afterTied, false);
  assert.deepEqual(
    movement.removedLeaders.map((item) => item.id),
    ['["skill","alpha"]'],
  );
  assert.deepEqual(movement.removedLeadersStillCounting, []);
  assert.deepEqual(
    movement.afterLeaders.map((item) => item.id),
    ['["skill","beta"]'],
  );
  assert.equal(movement.activeCount, 2);
  assert.equal(movement.stayingCount, 0);
  assert.deepEqual(movement.warning, refreshedWarning);
  assert.match(movement.scoreText, /35% Good/);
  assert.match(movement.summary, /solely because skill alpha was removed/i);
  assert.match(movement.summary, /35% Good/);
});

test("removed leader staying in context is distinguished from active largest item", () => {
  const alpha = row('["skill","alpha"]', "skill", "alpha", 900);
  const beta = row('["skill","beta"]', "skill", "beta", 400);
  const before = snapshot([alpha, beta]);
  const after = snapshot(
    [beta],
    [alpha],
    warning({ score: "55%", level: "warning", label: "Warning" }),
  );

  const movement = explainUnloadSizeOrderMovement(before, after);

  assert.equal(movement.kind, "removal-only");
  assert.deepEqual(movement.causes, ["removed-leader"]);
  assert.deepEqual(
    movement.afterLeaders.map((item) => item.id),
    [beta.id],
  );
  assert.deepEqual(
    movement.removedLeadersStillCounting.map((item) => item.id),
    [alpha.id],
  );
  assert.deepEqual(
    movement.stayingRows.map((item) => item.id),
    [alpha.id],
  );
  assert.match(movement.summary, /skill beta/i);
  assert.match(movement.summary, /Still counting in context after unload/i);
  assert.match(movement.summary, /skill alpha/i);
});

test("repeated names are compared and disambiguated by stable ID", () => {
  const skillSearch = row('["skill","search"]', "skill", "search", 800);
  const toolSearch = row('["tool","docs","search"]', "tool", "search", 500);
  const otherToolSearch = row(
    '["tool","code","search"]',
    "tool",
    "search",
    200,
  );

  const before = snapshot([skillSearch, toolSearch, otherToolSearch]);
  const after = snapshot([toolSearch, otherToolSearch]);

  const movement = explainUnloadSizeOrderMovement(before, after);

  assert.equal(movement.kind, "removal-only");
  assert.deepEqual(
    movement.removedLeaders.map((item) => item.id),
    [skillSearch.id],
  );
  assert.deepEqual(
    movement.afterLeaders.map((item) => item.id),
    [toolSearch.id],
  );
  assert.ok(movement.summary.includes(skillSearch.id));
  assert.ok(movement.summary.includes(toolSearch.id));
});

test("tied leaders are treated as equal size despite sortBySize presentation order", () => {
  const alpha = row('["skill","alpha"]', "skill", "alpha", 900);
  const beta = row('["skill","beta"]', "skill", "beta", 500);
  const gamma = row('["skill","gamma"]', "skill", "gamma", 500);

  const promotedIntoTie = explainUnloadSizeOrderMovement(
    snapshot([alpha, beta, gamma]),
    snapshot([beta, gamma]),
  );

  assert.equal(promotedIntoTie.kind, "removal-only");
  assert.equal(promotedIntoTie.beforeTied, false);
  assert.equal(promotedIntoTie.afterTied, true);
  assert.deepEqual(
    promotedIntoTie.afterLeaders.map((item) => item.id),
    [beta.id, gamma.id],
  );
  assert.match(promotedIntoTie.summary, /tied at about 500 tokens/i);

  const tieReducedByRemoval = explainUnloadSizeOrderMovement(
    snapshot([beta, gamma]),
    snapshot([gamma]),
  );

  assert.equal(tieReducedByRemoval.kind, "removal-only");
  assert.equal(tieReducedByRemoval.beforeTied, true);
  assert.equal(tieReducedByRemoval.afterTied, false);
  assert.deepEqual(
    tieReducedByRemoval.removedLeaders.map((item) => item.id),
    [beta.id],
  );
  assert.deepEqual(
    tieReducedByRemoval.afterLeaders.map((item) => item.id),
    [gamma.id],
  );
});

test("simultaneous skill expansion during unload is classified as size-change, not removal-only", () => {
  const alpha = row('["skill","alpha"]', "skill", "alpha", 900);
  const betaBefore = row('["skill","beta"]', "skill", "beta", 400);
  const betaAfter = row('["skill","beta"]', "skill", "beta", 1_200);
  const gamma = row('["skill","gamma"]', "skill", "gamma", 500);

  const movement = explainUnloadSizeOrderMovement(
    snapshot([alpha, gamma, betaBefore]),
    snapshot([betaAfter, gamma]),
  );

  assert.equal(movement.kind, "size-change");
  assert.deepEqual(movement.causes, ["removed-leader", "size-changed"]);
  assert.deepEqual(
    movement.expandedLeaders.map((delta) => ({
      id: delta.id,
      beforeTokens: delta.beforeTokens,
      afterTokens: delta.afterTokens,
      deltaTokens: delta.deltaTokens,
    })),
    [
      {
        id: betaAfter.id,
        beforeTokens: 400,
        afterTokens: 1_200,
        deltaTokens: 800,
      },
    ],
  );
  assert.match(movement.summary, /reported size increased/i);
  assert.match(movement.summary, /400 to 1200 tokens/);
  assert.match(movement.summary, /removed from active items/i);
  assert.doesNotMatch(movement.summary, /solely because/i);
});

test("previous leader shrinking while active explains takeover", () => {
  const alphaBefore = row('["skill","alpha"]', "skill", "alpha", 1_000);
  const alphaAfter = row('["skill","alpha"]', "skill", "alpha", 300);
  const beta = row('["skill","beta"]', "skill", "beta", 500);

  const movement = explainUnloadSizeOrderMovement(
    snapshot([alphaBefore, beta]),
    snapshot([beta, alphaAfter]),
  );

  assert.equal(movement.kind, "size-change");
  assert.deepEqual(movement.causes, ["size-changed"]);
  assert.deepEqual(movement.removedLeaders, []);
  assert.deepEqual(
    movement.shrunkPreviousLeaders.map((delta) => delta.id),
    [alphaAfter.id],
  );
  assert.match(movement.summary, /previous largest size decreased/i);
  assert.match(movement.summary, /1000 to 300 tokens/);
});

test("newly loaded item taking the lead is distinguished from removal-only and size-change", () => {
  const alpha = row('["skill","alpha"]', "skill", "alpha", 900);
  const beta = row('["skill","beta"]', "skill", "beta", 300);
  const delta = row('["skill","delta"]', "skill", "delta", 800);

  const movement = explainUnloadSizeOrderMovement(
    snapshot([alpha, beta]),
    snapshot([delta, beta]),
  );

  assert.equal(movement.kind, "newly-loaded");
  assert.deepEqual(movement.causes, ["removed-leader", "newly-loaded"]);
  assert.deepEqual(
    movement.newlyLoadedLeaders.map((item) => item.id),
    [delta.id],
  );
  assert.match(movement.summary, /newly loaded: skill delta/i);
  assert.doesNotMatch(movement.summary, /solely because/i);
});

test("mixed cause reports both newly loaded leader and size expansion", () => {
  const alpha = row('["skill","alpha"]', "skill", "alpha", 900);
  const betaBefore = row('["skill","beta"]', "skill", "beta", 300);
  const betaAfter = row('["skill","beta"]', "skill", "beta", 750);
  const delta = row('["skill","delta"]', "skill", "delta", 750);

  const movement = explainUnloadSizeOrderMovement(
    snapshot([alpha, betaBefore]),
    snapshot([betaAfter, delta]),
  );

  assert.equal(movement.kind, "mixed");
  assert.deepEqual(movement.causes, [
    "removed-leader",
    "size-changed",
    "newly-loaded",
  ]);
  assert.equal(movement.afterTied, true);
  assert.match(movement.summary, /newly loaded/i);
  assert.match(movement.summary, /reported size increased/i);
});

test("no active items handles empty list and staying rows distinctly", () => {
  const alpha = row('["skill","alpha"]', "skill", "alpha", 900);
  const unknownScore = warning({
    score: "unknown",
    level: null,
    label: "Unknown",
    symbol: "?",
    message: null,
    note: "The context size is not known, so there is no score.",
  });

  const allCleared = explainUnloadSizeOrderMovement(
    snapshot([alpha]),
    snapshot([], [], unknownScore),
  );
  assert.equal(allCleared.kind, "no-active-items");
  assert.equal(allCleared.activeCount, 0);
  assert.equal(allCleared.stayingCount, 0);
  assert.deepEqual(allCleared.afterLeaders, []);
  assert.deepEqual(allCleared.warning, unknownScore);
  assert.match(allCleared.summary, /No active loaded items remain\./);
  assert.match(allCleared.summary, /unknown Unknown/);

  const onlyStaying = explainUnloadSizeOrderMovement(
    snapshot([alpha]),
    snapshot([], [alpha]),
  );
  assert.equal(onlyStaying.kind, "no-active-items");
  assert.equal(onlyStaying.activeCount, 0);
  assert.equal(onlyStaying.stayingCount, 1);
  assert.deepEqual(onlyStaying.afterLeaders, []);
  assert.deepEqual(
    onlyStaying.stayingRows.map((item) => item.id),
    [alpha.id],
  );
  assert.match(onlyStaying.summary, /Still counting in context \(1\)/);
});

test("unchanged leader keeps stable summary and does not report removal", () => {
  const alpha = row('["skill","alpha"]', "skill", "alpha", 900);
  const beta = row('["skill","beta"]', "skill", "beta", 200);

  const movement = explainUnloadSizeOrderMovement(
    snapshot([alpha, beta]),
    snapshot([alpha]),
  );

  assert.equal(movement.kind, "unchanged");
  assert.deepEqual(movement.causes, []);
  assert.equal(movement.leaderSetChanged, false);
  assert.match(movement.summary, /unchanged/i);
});

test("accessible view renders semantic HTML, live announcement, and escapes untrusted names", () => {
  const before = snapshot([
    row('["skill","old"]', "skill", "old", 700),
    row(
      '["skill","<img src=x onerror=alert(1)>"]',
      "skill",
      "<img src=x onerror=alert(1)>",
      400,
    ),
  ]);
  const stayingRow = row('["skill","old"]', "skill", "old", 700);
  const after = snapshot(
    [
      row(
        '["skill","<img src=x onerror=alert(1)>"]',
        "skill",
        "<img src=x onerror=alert(1)>",
        400,
      ),
    ],
    [stayingRow],
  );

  const view = renderUnloadSizeOrderMovementView(before, after);
  const mainHtml = renderNodes(view.body);
  const pageHtml = renderPage(view);

  assert.equal(view.title, "Largest remaining item");
  assert.equal(typeof view.announcement, "string");
  assert.match(mainHtml, /role="status"/);
  assert.match(mainHtml, /<h2>Largest remaining item<\/h2>/);
  assert.match(mainHtml, /<h3>Active largest item<\/h3>/);
  assert.match(mainHtml, /<h3>Unloaded, still counting<\/h3>/);
  assert.doesNotMatch(mainHtml, /<img/);
  assert.match(mainHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(pageHtml, /aria-live="polite" aria-atomic="true"/);

  const section = unloadSizeOrderMovementSection(
    explainUnloadSizeOrderMovement(before, after),
  );
  assert.equal(section.tag, "section");
});

test("validates token counts and duplicate or conflicting IDs", () => {
  assert.throws(
    () =>
      explainUnloadSizeOrderMovement(
        snapshot([row("a", "skill", "a", -1)]),
        snapshot([]),
      ),
    RangeError,
  );
  assert.throws(
    () =>
      explainUnloadSizeOrderMovement(
        snapshot([row("a", "skill", "a", 10), row("a", "skill", "a", 20)]),
        snapshot([]),
      ),
    RangeError,
  );
  assert.throws(
    () =>
      explainUnloadSizeOrderMovement(
        snapshot([row("a", "skill", "a", 10)], [row("a", "skill", "a", 10)]),
        snapshot([]),
      ),
    RangeError,
  );
});

test("copied outputs are isolated from later input mutation", () => {
  const beforeRow = row('["skill","a"]', "skill", "a", 500);
  const afterRow = row('["skill","b"]', "skill", "b", 300);
  const before = snapshot([beforeRow, afterRow]);
  const after = snapshot([afterRow]);

  const movement = explainUnloadSizeOrderMovement(before, after);
  beforeRow.tokens = 9999;
  afterRow.name = "mutated";

  assert.equal(movement.beforeLeaders[0].tokens, 500);
  assert.equal(movement.afterLeaders[0].name, "b");
});
