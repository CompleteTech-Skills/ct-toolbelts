import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  handleUnload,
  REFRESH_LOADED_ITEMS_ACTION,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

const CONTEXT_CAPACITY = 10_000;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSnapshot(loaded, staying = []) {
  const score = calculateLoadScore({
    totalContext: CONTEXT_CAPACITY,
    items: [
      ...loaded.map((row) => ({
        kind: row.kind,
        tokens: row.tokens,
        loaded: true,
        inContext: true,
      })),
      ...staying.map((row) => ({
        kind: row.kind,
        tokens: row.tokens,
        loaded: false,
        inContext: true,
      })),
    ],
  });
  return {
    loaded: loaded.map((row) => ({ ...row })),
    staying: staying.map((row) => ({ ...row })),
    warning: describeScore(score, {
      estimate: false,
      personPresent: true,
    }),
  };
}

function viewHtml(view) {
  return renderNodes(view.body);
}

function unloadIds(view) {
  return [...viewHtml(view).matchAll(/name="item" value="([^"]+)"/g)].map(
    (match) => match[1].replaceAll("&quot;", '"'),
  );
}

function rowNamesInOrder(html) {
  return [
    ...html.matchAll(/<(?:li|span)>(?:skill|tool): ([^<]+?) — about/g),
  ].map((match) => match[1]);
}

function retainedSectionHtml(html) {
  const marker = "<h2>Unloaded, but still counting</h2>";
  const start = html.indexOf(marker);
  if (start === -1) return "";
  return html.slice(start);
}

function loadedSectionHtml(html) {
  const start = html.indexOf("<h2>Loaded items</h2>");
  const end = html.indexOf("<h2>Unloaded, but still counting</h2>");
  if (start === -1) return "";
  return end === -1 ? html.slice(start) : html.slice(start, end);
}

test("overlapping unloads for same-name tools with distinct IDs complete out of order with per-read views", async () => {
  const toolA = {
    id: "server-a/shared-tool",
    kind: "tool",
    name: "shared-tool",
    tokens: 600,
  };
  const toolB = {
    id: "server-b/shared-tool",
    kind: "tool",
    name: "shared-tool",
    tokens: 600,
  };
  const helper = {
    id: "skill:helper",
    kind: "skill",
    name: "helper",
    tokens: 250,
  };

  const initial = makeSnapshot([helper, toolB, toolA]);
  const readAfterB = makeSnapshot([helper, toolA]);
  const readAfterA = makeSnapshot([helper], [toolA]);
  const freshSnapshot = makeSnapshot([helper], [toolA]);

  const unloadA = deferred();
  const unloadB = deferred();
  const startedA = deferred();
  const startedB = deferred();
  const afterReadQueue = [deferred(), deferred(), deferred()];
  const afterReadStarted = [deferred(), deferred(), deferred()];
  const requestedIds = [];
  let readCount = 0;

  const deps = {
    read() {
      const index = readCount;
      readCount += 1;
      if (index < 2) {
        return Promise.resolve(initial);
      }
      const slot = index - 2;
      afterReadStarted[slot].resolve();
      return afterReadQueue[slot].promise;
    },
    unload(id) {
      requestedIds.push(id);
      if (id === toolA.id) {
        startedA.resolve();
        return unloadA.promise;
      }
      if (id === toolB.id) {
        startedB.resolve();
        return unloadB.promise;
      }
      throw new Error(`Unexpected unload id: ${id}`);
    },
  };

  const pendingA = handleUnload({ item: [toolA.id] }, deps);
  const pendingB = handleUnload({ item: [toolB.id] }, deps);

  assert.notEqual(pendingA, pendingB);
  await Promise.all([startedA.promise, startedB.promise]);
  assert.deepEqual(requestedIds, [toolA.id, toolB.id]);

  // Complete B first, then A, so resolution order is reversed.
  unloadB.resolve({ ok: true });
  await afterReadStarted[0].promise;
  afterReadQueue[0].resolve(readAfterB);
  const viewB = await pendingB;

  unloadA.resolve({ ok: true });
  await afterReadStarted[1].promise;
  afterReadQueue[1].resolve(readAfterA);
  const viewA = await pendingA;

  assert.deepEqual(requestedIds, [toolA.id, toolB.id]);

  const htmlB = viewHtml(viewB);
  assert.deepEqual(unloadIds(viewB), [toolA.id, helper.id]);
  assert.equal(retainedSectionHtml(htmlB), "");
  assert.ok(htmlB.includes(scoreWarningText(readAfterB.warning)));
  assert.match(viewB.announcement ?? "", /^shared-tool unloaded\./);
  assert.doesNotMatch(viewB.announcement ?? "", /Still counting:/);

  const htmlA = viewHtml(viewA);
  assert.deepEqual(unloadIds(viewA), [helper.id]);
  assert.match(retainedSectionHtml(htmlA), /Unloaded, but still counting/);
  assert.match(
    retainedSectionHtml(htmlA),
    /shared-tool — about 600 tokens \(estimate\)/,
  );
  assert.ok(htmlA.includes(scoreWarningText(readAfterA.warning)));
  assert.match(viewA.announcement ?? "", /Still counting: shared-tool\./);

  const refreshPromise = handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    deps,
  );
  await afterReadStarted[2].promise;
  afterReadQueue[2].resolve(freshSnapshot);
  const refreshed = await refreshPromise;
  const refreshedHtml = viewHtml(refreshed);

  assert.deepEqual(unloadIds(refreshed), [helper.id]);
  assert.deepEqual(rowNamesInOrder(loadedSectionHtml(refreshedHtml)), [
    "helper",
  ]);
  assert.deepEqual(rowNamesInOrder(retainedSectionHtml(refreshedHtml)), [
    "shared-tool",
  ]);
  assert.ok(refreshedHtml.includes(freshSnapshot.warning.score));
  assert.match(
    refreshed.announcement ?? "",
    /^Loaded items and score refreshed\./,
  );
  assert.match(refreshed.announcement ?? "", /Still counting: shared-tool\./);
  assert.deepEqual(requestedIds, [toolA.id, toolB.id]);
});

test("overlapping unloads in submission order keep refusal feedback separate from retained target", async () => {
  const toolA = {
    id: "server-a/dup-tool",
    kind: "tool",
    name: "dup-tool",
    tokens: 500,
  };
  const toolB = {
    id: "server-b/dup-tool",
    kind: "tool",
    name: "dup-tool",
    tokens: 500,
  };
  const largeSkill = {
    id: "skill:large",
    kind: "skill",
    name: "large",
    tokens: 900,
  };
  const smallSkill = {
    id: "skill:small",
    kind: "skill",
    name: "small",
    tokens: 150,
  };

  const initial = makeSnapshot([smallSkill, toolB, largeSkill, toolA]);
  const afterRefusalA = makeSnapshot([smallSkill, toolB, largeSkill, toolA]);
  const afterRetainedB = makeSnapshot([smallSkill, largeSkill, toolA], [toolB]);
  const freshSnapshot = makeSnapshot([smallSkill, largeSkill, toolA], [toolB]);

  const unloadA = deferred();
  const unloadB = deferred();
  const startedA = deferred();
  const startedB = deferred();
  const afterReadQueue = [deferred(), deferred(), deferred()];
  const afterReadStarted = [deferred(), deferred(), deferred()];
  const requestedIds = [];
  let readCount = 0;

  const deps = {
    read() {
      const index = readCount;
      readCount += 1;
      if (index < 2) {
        return Promise.resolve(initial);
      }
      const slot = index - 2;
      afterReadStarted[slot].resolve();
      return afterReadQueue[slot].promise;
    },
    unload(id) {
      requestedIds.push(id);
      if (id === toolA.id) {
        startedA.resolve();
        return unloadA.promise;
      }
      if (id === toolB.id) {
        startedB.resolve();
        return unloadB.promise;
      }
      throw new Error(`Unexpected unload id: ${id}`);
    },
  };

  const pendingA = handleUnload({ item: [toolA.id] }, deps);
  const pendingB = handleUnload({ item: [toolB.id] }, deps);

  assert.notEqual(pendingA, pendingB);
  await Promise.all([startedA.promise, startedB.promise]);
  assert.deepEqual(requestedIds, [toolA.id, toolB.id]);

  // Resolve A first with a refusal, then B with success and retained state.
  unloadA.resolve({ ok: false, message: "Server A refused unload." });
  await afterReadStarted[0].promise;
  afterReadQueue[0].resolve(afterRefusalA);
  const viewA = await pendingA;

  unloadB.resolve({ ok: true });
  await afterReadStarted[1].promise;
  afterReadQueue[1].resolve(afterRetainedB);
  const viewB = await pendingB;

  assert.deepEqual(requestedIds, [toolA.id, toolB.id]);

  const htmlA = viewHtml(viewA);
  assert.equal(
    viewA.announcement,
    "dup-tool was not unloaded. Server A refused unload.",
  );
  assert.match(htmlA, /dup-tool was not unloaded\. Server A refused unload\./);
  assert.equal(retainedSectionHtml(htmlA), "");
  assert.deepEqual(unloadIds(viewA), [
    largeSkill.id,
    toolA.id,
    toolB.id,
    smallSkill.id,
  ]);
  assert.ok(htmlA.includes(afterRefusalA.warning.score));

  const htmlB = viewHtml(viewB);
  assert.match(viewB.announcement ?? "", /^dup-tool unloaded\./);
  assert.match(viewB.announcement ?? "", /Still counting: dup-tool\./);
  assert.doesNotMatch(htmlB, /Server A refused unload\./);
  assert.deepEqual(unloadIds(viewB), [largeSkill.id, toolA.id, smallSkill.id]);
  assert.deepEqual(rowNamesInOrder(retainedSectionHtml(htmlB)), ["dup-tool"]);
  assert.ok(htmlB.includes(scoreWarningText(afterRetainedB.warning)));

  const refreshPromise = handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    deps,
  );
  await afterReadStarted[2].promise;
  afterReadQueue[2].resolve(freshSnapshot);
  const refreshed = await refreshPromise;
  const refreshedHtml = viewHtml(refreshed);

  assert.deepEqual(rowNamesInOrder(loadedSectionHtml(refreshedHtml)), [
    "large",
    "dup-tool",
    "small",
  ]);
  assert.deepEqual(rowNamesInOrder(retainedSectionHtml(refreshedHtml)), [
    "dup-tool",
  ]);
  assert.deepEqual(unloadIds(refreshed), [
    largeSkill.id,
    toolA.id,
    smallSkill.id,
  ]);
  assert.ok(refreshedHtml.includes(scoreWarningText(freshSnapshot.warning)));
  assert.match(refreshed.announcement ?? "", /Still counting: dup-tool\./);
  assert.deepEqual(requestedIds, [toolA.id, toolB.id]);
});

test("overlapping unloads isolate an independent refresh failure and recover on fresh snapshot", async () => {
  const toolA = {
    id: "server-a/report-tool",
    kind: "tool",
    name: "report-tool",
    tokens: 700,
  };
  const toolB = {
    id: "server-b/report-tool",
    kind: "tool",
    name: "report-tool",
    tokens: 700,
  };
  const midSkill = {
    id: "skill:mid",
    kind: "skill",
    name: "mid",
    tokens: 400,
  };

  const initial = makeSnapshot([midSkill, toolA, toolB]);
  const readAfterB = makeSnapshot([midSkill], [toolB]);
  const freshSnapshot = makeSnapshot([midSkill], [toolB]);

  const unloadA = deferred();
  const unloadB = deferred();
  const startedA = deferred();
  const startedB = deferred();
  const afterReadQueue = [deferred(), deferred(), deferred()];
  const afterReadStarted = [deferred(), deferred(), deferred()];
  const requestedIds = [];
  let readCount = 0;

  const deps = {
    read() {
      const index = readCount;
      readCount += 1;
      if (index < 2) {
        return Promise.resolve(initial);
      }
      const slot = index - 2;
      afterReadStarted[slot].resolve();
      return afterReadQueue[slot].promise;
    },
    unload(id) {
      requestedIds.push(id);
      if (id === toolA.id) {
        startedA.resolve();
        return unloadA.promise;
      }
      if (id === toolB.id) {
        startedB.resolve();
        return unloadB.promise;
      }
      throw new Error(`Unexpected unload id: ${id}`);
    },
  };

  const pendingA = handleUnload({ item: [toolA.id] }, deps);
  const pendingB = handleUnload({ item: [toolB.id] }, deps);

  assert.notEqual(pendingA, pendingB);
  await Promise.all([startedA.promise, startedB.promise]);
  assert.deepEqual(requestedIds, [toolA.id, toolB.id]);

  // A's post-unload read fails independently while B succeeds with a retained target.
  unloadA.resolve({ ok: true });
  await afterReadStarted[0].promise;
  unloadB.resolve({ ok: true });
  await afterReadStarted[1].promise;

  // Reject A's read and resolve B's read.
  afterReadQueue[1].resolve(readAfterB);
  afterReadQueue[0].reject(new Error("read failed"));

  const [viewA, viewB] = await Promise.all([pendingA, pendingB]);

  assert.deepEqual(requestedIds, [toolA.id, toolB.id]);

  const htmlA = viewHtml(viewA);
  assert.match(
    viewA.announcement ?? "",
    /^report-tool unloaded\. The updated size and score data are unavailable\./,
  );
  assert.match(htmlA, /Refresh loaded items and score/);
  assert.equal(unloadIds(viewA).length, 0);
  assert.equal(retainedSectionHtml(htmlA), "");

  const htmlB = viewHtml(viewB);
  assert.match(viewB.announcement ?? "", /^report-tool unloaded\./);
  assert.match(viewB.announcement ?? "", /Still counting: report-tool\./);
  assert.doesNotMatch(htmlB, /data are unavailable/);
  assert.deepEqual(unloadIds(viewB), [midSkill.id]);
  assert.deepEqual(rowNamesInOrder(retainedSectionHtml(htmlB)), [
    "report-tool",
  ]);
  assert.ok(htmlB.includes(scoreWarningText(readAfterB.warning)));

  const refreshPromise = handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    deps,
  );
  await afterReadStarted[2].promise;
  afterReadQueue[2].resolve(freshSnapshot);
  const refreshed = await refreshPromise;
  const refreshedHtml = viewHtml(refreshed);

  assert.deepEqual(rowNamesInOrder(loadedSectionHtml(refreshedHtml)), ["mid"]);
  assert.deepEqual(rowNamesInOrder(retainedSectionHtml(refreshedHtml)), [
    "report-tool",
  ]);
  assert.deepEqual(unloadIds(refreshed), [midSkill.id]);
  assert.ok(refreshedHtml.includes(scoreWarningText(freshSnapshot.warning)));
  assert.match(
    refreshed.announcement ?? "",
    /^Loaded items and score refreshed\./,
  );
  assert.match(refreshed.announcement ?? "", /Still counting: report-tool\./);
  assert.deepEqual(requestedIds, [toolA.id, toolB.id]);
});
