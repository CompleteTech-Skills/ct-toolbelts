import assert from "node:assert/strict";
import test from "node:test";
import { createUnloadDoubleSubmissionController } from "../packages/picker/src/unload-double-submission.ts";
import { handleUnload } from "../packages/picker/src/loaded-items.ts";

const warning = (score) => ({
  symbol: "•",
  label: "Good",
  score,
  message: null,
  note: null,
});

const row = (id, name, tokens) => ({ id, kind: "skill", name, tokens });
const snapshot = (loaded, staying = [], score = "12") => ({
  loaded,
  staying,
  warning: warning(score),
});
const click = (id) => ({ action: ["unload"], item: [id] });

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("identical overlapping clicks share one request and render the latest snapshot", async () => {
  const removal = deferred();
  const target = row("selected", "selected", 600);
  let reads = 0;
  let unloads = 0;
  const deps = {
    async read() {
      reads += 1;
      return reads === 1
        ? snapshot([target, row("small", "small", 200)])
        : snapshot(
            [row("large", "large", 2_000), row("new", "new", 3_200)],
            [target],
            "41.5",
          );
    },
    unload() {
      unloads += 1;
      return removal.promise;
    },
  };
  const handle = createUnloadDoubleSubmissionController(deps);

  const first = handle(click("selected"));
  const overlapping = handle(click("selected"));
  assert.strictEqual(overlapping, first);
  await Promise.resolve();
  assert.equal(unloads, 1);

  removal.resolve({ ok: true });
  const [view, sharedView] = await Promise.all([first, overlapping]);
  assert.strictEqual(sharedView, view);
  assert.equal(reads, 2);
  assert.equal(unloads, 1);
  assert.match(view.announcement, /41\.5/);
  assert.match(view.announcement, /Still counting: selected\./);
  const text = JSON.stringify(view.body);
  assert.ok(text.indexOf("new") < text.indexOf("large"));
  assert.match(text, /Unloaded, but still counting/);
});

test("handleUnload shares overlapping requests for the same deps and item", async () => {
  const removal = deferred();
  let unloads = 0;
  let reads = 0;
  const deps = {
    async read() {
      reads += 1;
      return snapshot(reads === 1 ? [row("shared", "shared", 100)] : []);
    },
    unload() {
      unloads += 1;
      return removal.promise;
    },
  };

  const first = handleUnload(click("shared"), deps);
  const overlapping = handleUnload(click("shared"), deps);
  await Promise.resolve();
  assert.equal(unloads, 1);
  removal.resolve({ ok: true });
  await Promise.all([first, overlapping]);
  assert.equal(reads, 2);
});

test("a refusal settles the pending action so the user can retry", async () => {
  let attempts = 0;
  let reads = 0;
  const deps = {
    async read() {
      reads += 1;
      const loaded =
        reads === 4 || reads === 6 ? [] : [row("retry", "retry", 400)];
      return snapshot(loaded, [], `${reads}`);
    },
    async unload() {
      attempts += 1;
      return attempts === 1
        ? { ok: false, message: "Still busy." }
        : { ok: true };
    },
  };
  const handle = createUnloadDoubleSubmissionController(deps);

  const refused = await handle(click("retry"));
  assert.match(refused.announcement, /Still busy\./);
  const retried = await handle(click("retry"));
  assert.match(retried.announcement, /retry unloaded\./);
  const loadedAgain = await handle(click("retry"));
  assert.match(loadedAgain.announcement, /retry unloaded\./);
  assert.equal(attempts, 3);
  assert.equal(reads, 6);
});

test("controllers for independent picker screens do not share pending requests", async () => {
  const firstRemoval = deferred();
  const secondRemoval = deferred();
  const calls = [];
  const makeDeps = (removal, screen) => ({
    async read() {
      return snapshot([row("same", "same", 50)]);
    },
    unload(id) {
      calls.push([screen, id]);
      return removal.promise;
    },
  });
  const firstScreen = createUnloadDoubleSubmissionController(
    makeDeps(firstRemoval, "first"),
  );
  const secondScreen = createUnloadDoubleSubmissionController(
    makeDeps(secondRemoval, "second"),
  );

  const first = firstScreen(click("same"));
  const second = secondScreen(click("same"));
  await Promise.resolve();
  assert.deepEqual(calls, [
    ["first", "same"],
    ["second", "same"],
  ]);
  firstRemoval.resolve({ ok: true });
  secondRemoval.resolve({ ok: true });
  await Promise.all([first, second]);
});
