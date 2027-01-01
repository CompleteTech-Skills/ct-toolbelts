import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  REFRESH_LOADED_ITEMS_ACTION,
  unloadControlId,
} from "../packages/picker/src/loaded-items.ts";
import { createLoadedItemsUnloadHistory } from "../packages/picker/src/loaded-items-unload-history.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSnapshot(loaded, staying, estimate = false) {
  const score = calculateLoadScore({
    totalContext: 10_000,
    items: [
      ...loaded.map((row) => ({ ...row, loaded: true })),
      ...staying.map((row) => ({ ...row, loaded: false, inContext: true })),
    ],
  });
  return {
    loaded,
    staying,
    warning: describeScore(score, { estimate, personPresent: true }),
  };
}

function rowText(item) {
  return `${item.kind}: ${item.name} — about ${item.tokens} tokens (estimate)`;
}

function historyRowText(item) {
  return `${item.kind}: ${item.name} (item ${item.id}, about ${item.tokens} tokens)`;
}

function forms(html) {
  return Array.from(
    html.matchAll(/<form\b[^>]*>(.*?)<\/form>/gs),
    ([, body]) => {
      const values = {};
      for (const [, name, value] of body.matchAll(
        /<input\b[^>]*name="([^"]+)" value="([^"]*)"/g,
      )) {
        (values[name] ??= []).push(value);
      }
      assert.match(body, /<button type="submit"/);
      return values;
    },
  );
}

function splitSections(main) {
  const [beforeHistory, history = ""] = main.split("<h2>This session</h2>");
  const [beforeRetained, retained = ""] = beforeHistory.split(
    "<h2>Unloaded, but still counting</h2>",
  );
  return { mainPart: beforeRetained, retained, history };
}

function assertWarning(mainPart, warning) {
  const warningSection = mainPart.match(/<section>(.*?)<\/section>/s);
  assert.ok(warningSection, "warning section is rendered");
  const expectedLines = [
    `${warning.symbol} ${warning.label} ${warning.score}`,
    warning.message,
    warning.note,
  ].filter(Boolean);
  assert.deepEqual(
    Array.from(warningSection[1].matchAll(/<p>(.*?)<\/p>/gs), ([, line]) =>
      line.replace(/<[^>]+>/g, ""),
    ),
    expectedLines,
  );
}

function assertLoadedList(mainPart, ordered) {
  const items = Array.from(
    mainPart.matchAll(/<li>(.*?)<\/li>/gs),
    ([, body]) => body,
  );
  assert.deepEqual(
    items.map((item) =>
      item
        .replace(/<form\b.*?<\/form>/gs, "")
        .replace(/<[^>]+>/g, "")
        .trim(),
    ),
    ordered.map(rowText),
  );
  for (const [index, item] of items.entries()) {
    assert.deepEqual(forms(item), [
      { action: ["unload"], item: [ordered[index].id] },
    ]);
    assert.ok(
      item.includes(`id="${unloadControlId(ordered[index].id)}"`),
      `unload control id targets ${ordered[index].id}`,
    );
  }
  assert.equal(forms(mainPart).length, ordered.length);
}

function assertInterimUncertainty(
  view,
  { expectedOutcome, target, steady, retained, initialWarning },
) {
  const { main, announcement } = renderUpdate(view);
  const expectedAnnouncement = `${expectedOutcome} The updated size and score data are unavailable. Refresh to read the current state.`;
  assert.equal(announcement, expectedAnnouncement);
  assert.equal(view.announcement, expectedAnnouncement);

  const { mainPart, retained: retainedPart, history } = splitSections(main);
  assert.ok(mainPart.includes(expectedAnnouncement));
  assert.equal(retainedPart, "");
  assert.deepEqual(forms(mainPart), [
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
  ]);
  assert.match(mainPart, />Refresh loaded items and score<\/button>/);
  assert.doesNotMatch(mainPart, /name="item"|<strong>/);

  assert.match(
    history,
    /Unload succeeded; refresh is needed to confirm the current list and score\./,
  );
  assert.ok(history.includes(historyRowText(target)));
  assert.match(
    history,
    new RegExp(
      `Last known score \\(before pending unload\\): ${initialWarning.score}`,
    ),
  );
  assert.doesNotMatch(history, /Successfully unloaded/);
  assert.doesNotMatch(history, /Currently loaded/);

  const loadedMatch = history.match(
    /<h3>Last known loaded items<\/h3><ul>(.*?)<\/ul>/s,
  );
  assert.ok(loadedMatch, "last known loaded items list is rendered");
  assert.ok(loadedMatch[1].includes(historyRowText(steady)));
  assert.ok(!loadedMatch[1].includes(target.id));

  const retainedMatch = history.match(
    /<h3>Last known text still counts in context<\/h3><ul>(.*?)<\/ul>/s,
  );
  assert.ok(retainedMatch, "last known retained list is rendered");
  assert.ok(retainedMatch[1].includes(historyRowText(retained)));
  assert.ok(!retainedMatch[1].includes(target.id));
  assert.doesNotMatch(history, /<form|<input|<button/);
}

function assertRecoveredReloaded(
  view,
  { targetBefore, reloadedTarget, steady, retained, reloadedWarning },
) {
  const { main, announcement } = renderUpdate(view);
  const expectedAnnouncement = `Loaded items and score refreshed. ${scoreWarningText(reloadedWarning)} Still counting: ${retained.name}.`;
  assert.equal(announcement, expectedAnnouncement);
  assert.equal(view.announcement, expectedAnnouncement);

  const { mainPart, retained: retainedPart, history } = splitSections(main);
  assertWarning(mainPart, reloadedWarning);
  assert.ok(mainPart.includes(expectedAnnouncement));

  // Reversed sort order: returning item is now larger than steady.
  assertLoadedList(mainPart, [reloadedTarget, steady]);
  const targetMatches = forms(mainPart).filter(
    (form) => form.item?.[0] === reloadedTarget.id,
  );
  assert.equal(targetMatches.length, 1);
  assert.deepEqual(targetMatches[0], {
    action: ["unload"],
    item: [reloadedTarget.id],
  });
  assert.match(mainPart, />Unload alpha<\/button>/);

  assert.ok(retainedPart.includes(rowText(retained)));
  assert.doesNotMatch(retainedPart, /<form|<input|<button/);

  // Because the item reappeared instead of being confirmed absent, history
  // keeps it pending rather than marking it successfully unloaded.
  assert.match(
    history,
    /Unload succeeded; refresh is needed to confirm the current list and score\./,
  );
  assert.ok(history.includes(historyRowText(targetBefore)));
  assert.doesNotMatch(history, /Successfully unloaded/);
  assert.match(
    history,
    new RegExp(
      `Displayed score \\(before pending unload\\): ${reloadedWarning.score}`,
    ),
  );
  assert.doesNotMatch(history, /Last known score/);

  const loadedMatch = history.match(
    /<h3>Currently loaded<\/h3><ul>(.*?)<\/ul>/s,
  );
  assert.ok(loadedMatch, "currently loaded history list is rendered");
  assert.ok(loadedMatch[1].includes(historyRowText(steady)));
  assert.ok(!loadedMatch[1].includes(reloadedTarget.id));

  const retainedMatch = history.match(
    /<h3>Text still counts in context<\/h3><ul>(.*?)<\/ul>/s,
  );
  assert.ok(retainedMatch, "retained history list is rendered");
  assert.ok(retainedMatch[1].includes(historyRowText(retained)));
  assert.doesNotMatch(history, /<form|<input|<button/);
}

test("failed read after unload followed by reload reverses sort order and targets current row once", async () => {
  const target = {
    id: "skill:alpha",
    kind: "skill",
    name: "alpha",
    tokens: 100,
  };
  const steady = { id: "skill:beta", kind: "skill", name: "beta", tokens: 300 };
  const retained = {
    id: "skill:gamma",
    kind: "skill",
    name: "gamma",
    tokens: 150,
  };
  const reloadedTarget = { ...target, tokens: 600 };

  const initial = makeSnapshot([steady, target], [retained]);
  const reloaded = makeSnapshot([steady, reloadedTarget], [retained]);

  const readGates = [deferred(), deferred(), deferred()];
  const unloadGate = deferred();
  const events = [];
  const unloadCalls = [];
  let readIndex = 0;

  const history = createLoadedItemsUnloadHistory({
    async read() {
      const index = readIndex++;
      events.push(`read:${index}:start`);
      const value = await readGates[index].promise;
      events.push(`read:${index}:end`);
      return structuredClone(value);
    },
    async unload(id) {
      events.push(`unload:${id}:start`);
      unloadCalls.push(id);
      const result = await unloadGate.promise;
      events.push(`unload:${id}:end`);
      return result;
    },
  });

  const unloadPromise = history.handle({ item: [target.id] });
  readGates[0].resolve(initial);
  await Promise.resolve();
  await Promise.resolve();

  unloadGate.resolve({ ok: true });
  await Promise.resolve();
  await Promise.resolve();

  readGates[1].reject(new Error("post-unload read failed"));
  const interimView = await unloadPromise;

  assert.deepEqual(events, [
    "read:0:start",
    "read:0:end",
    "unload:skill:alpha:start",
    "unload:skill:alpha:end",
    "read:1:start",
  ]);
  assert.deepEqual(unloadCalls, [target.id]);
  assertInterimUncertainty(interimView, {
    expectedOutcome: "alpha unloaded.",
    target,
    steady,
    retained,
    initialWarning: initial.warning,
  });

  // Same item is loaded again at a larger size before refresh settles.
  const refreshPromise = history.handle({
    action: [REFRESH_LOADED_ITEMS_ACTION],
  });
  readGates[2].resolve(reloaded);
  const recoveredView = await refreshPromise;

  assert.deepEqual(unloadCalls, [target.id]);
  assertRecoveredReloaded(recoveredView, {
    targetBefore: target,
    reloadedTarget,
    steady,
    retained,
    reloadedWarning: reloaded.warning,
  });
});

test("second failed refresh preserves uncertainty before reload and eventual confirmed absence", async () => {
  const target = {
    id: "skill:alpha",
    kind: "skill",
    name: "alpha",
    tokens: 100,
  };
  const steady = { id: "skill:beta", kind: "skill", name: "beta", tokens: 300 };
  const retained = {
    id: "skill:gamma",
    kind: "skill",
    name: "gamma",
    tokens: 150,
  };
  const reloadedTarget = { ...target, tokens: 600 };

  const initial = makeSnapshot([target, steady], [retained]);
  const reloaded = makeSnapshot([steady, reloadedTarget], [retained]);
  const confirmedAbsent = makeSnapshot([steady], [retained]);

  const readGates = [
    deferred(),
    deferred(),
    deferred(),
    deferred(),
    deferred(),
  ];
  const unloadGate = deferred();
  const unloadCalls = [];
  let readIndex = 0;

  const history = createLoadedItemsUnloadHistory({
    async read() {
      const value = await readGates[readIndex++].promise;
      return structuredClone(value);
    },
    async unload(id) {
      unloadCalls.push(id);
      return unloadGate.promise;
    },
  });

  const unloadPromise = history.handle({ item: [target.id] });
  readGates[0].resolve(initial);
  await Promise.resolve();
  await Promise.resolve();
  unloadGate.resolve({ ok: true });
  await Promise.resolve();
  await Promise.resolve();
  readGates[1].reject(new Error("first read failure"));
  const firstInterim = await unloadPromise;

  assertInterimUncertainty(firstInterim, {
    expectedOutcome: "alpha unloaded.",
    target,
    steady,
    retained,
    initialWarning: initial.warning,
  });

  const secondFailurePromise = history.handle({
    action: [REFRESH_LOADED_ITEMS_ACTION],
  });
  readGates[2].reject(new Error("second read failure"));
  const secondInterim = await secondFailurePromise;

  assert.deepEqual(unloadCalls, [target.id]);
  assertInterimUncertainty(secondInterim, {
    expectedOutcome: "Refresh failed.",
    target,
    steady,
    retained,
    initialWarning: initial.warning,
  });

  const reloadedPromise = history.handle({
    action: [REFRESH_LOADED_ITEMS_ACTION],
  });
  readGates[3].resolve(reloaded);
  const reloadedView = await reloadedPromise;

  assert.deepEqual(unloadCalls, [target.id]);
  assertRecoveredReloaded(reloadedView, {
    targetBefore: target,
    reloadedTarget,
    steady,
    retained,
    reloadedWarning: reloaded.warning,
  });

  // Eventual confirmed absence resolves the pending history entry.
  const absentPromise = history.handle({
    action: [REFRESH_LOADED_ITEMS_ACTION],
  });
  readGates[4].resolve(confirmedAbsent);
  const absentView = await absentPromise;

  assert.deepEqual(unloadCalls, [target.id]);
  const { main, announcement } = renderUpdate(absentView);
  const expectedAnnouncement = `Loaded items and score refreshed. ${scoreWarningText(confirmedAbsent.warning)} Still counting: ${retained.name}.`;
  assert.equal(announcement, expectedAnnouncement);
  assert.equal(absentView.announcement, expectedAnnouncement);

  const {
    mainPart,
    retained: retainedPart,
    history: historyPart,
  } = splitSections(main);
  assertWarning(mainPart, confirmedAbsent.warning);
  assertLoadedList(mainPart, [steady]);
  assert.ok(!mainPart.includes(target.id));
  assert.ok(retainedPart.includes(rowText(retained)));
  assert.doesNotMatch(retainedPart, /<form|<input|<button/);

  assert.doesNotMatch(historyPart, /refresh is needed to confirm/);
  assert.match(historyPart, /Successfully unloaded/);
  assert.ok(historyPart.includes(historyRowText(target)));
  assert.match(
    historyPart,
    new RegExp(`Displayed score: ${confirmedAbsent.warning.score}`),
  );
  assert.doesNotMatch(historyPart, /Last known score|before pending unload/);
  assert.match(historyPart, /<h3>Currently loaded<\/h3>/);
  assert.ok(historyPart.includes(historyRowText(steady)));
  assert.match(historyPart, /<h3>Text still counts in context<\/h3>/);
  assert.ok(historyPart.includes(historyRowText(retained)));
  assert.doesNotMatch(historyPart, /<form|<input|<button/);
});
