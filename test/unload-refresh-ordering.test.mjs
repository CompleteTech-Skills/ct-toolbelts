import assert from "node:assert/strict";
import test from "node:test";
import {
  createUnloadRefreshCoordinator,
  REFRESH_LOADED_ITEMS_ACTION,
} from "../packages/picker/src/unload-refresh-ordering.ts";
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
const row = (id, name, tokens) => ({ id, kind: "skill", name, tokens });
const snapshot = (loaded, staying = [], score = "18") => ({
  loaded,
  staying,
  warning: warning(score),
});
const initial = {
  title: "Loaded items",
  body: [],
  announcement: "Initial view",
};
const refresh = { action: [REFRESH_LOADED_ITEMS_ACTION] };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test("newer refresh and unload results win when reads resolve out of order", async () => {
  const reads = [deferred(), deferred(), deferred(), deferred()];
  let readIndex = 0;
  let unloads = 0;
  const published = [];
  const coordinator = createUnloadRefreshCoordinator(
    {
      read() {
        return reads[readIndex++].promise;
      },
      async unload(id) {
        unloads += 1;
        assert.equal(id, "target");
        return { ok: true };
      },
    },
    initial,
    (view) => published.push(view),
  );

  const olderRefresh = coordinator.handle(refresh);
  const newerRefresh = coordinator.handle(refresh);
  const userUnload = coordinator.handle({ item: ["target"] });
  assert.equal(readIndex, 3);

  reads[2].resolve(snapshot([row("target", "Target", 500)], [], "30"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(unloads, 1);
  assert.equal(readIndex, 4);
  reads[3].resolve(
    snapshot(
      [row("small", "Smallest", 100), row("large", "Largest", 900)],
      [row("retained", "Retained", 300)],
      "24",
    ),
  );

  const finalView = await userUnload;
  assert.match(finalView.announcement, /Target unloaded\./);
  assert.match(finalView.announcement, /24 Good/);
  const html = renderNodes(finalView.body);
  assert.ok(html.indexOf("Largest") < html.indexOf("Smallest"));
  assert.match(html, /Retained/);

  reads[1].resolve(snapshot([row("newer", "Newer stale row", 200)], [], "11"));
  reads[0].resolve(snapshot([row("older", "Older stale row", 100)], [], "8"));
  assert.equal(await newerRefresh, finalView);
  assert.equal(await olderRefresh, finalView);
  assert.equal(published.length, 1);
  assert.equal(published[0], finalView);
  assert.doesNotMatch(renderNodes(published[0].body), /stale row/);
  assert.equal(unloads, 1);
});

test("a refresh waits for an in-flight unload before reading", async () => {
  const unloadResult = deferred();
  const published = [];
  let loaded = true;
  let reads = 0;
  let unloadStarted;
  const started = new Promise((resolve) => {
    unloadStarted = resolve;
  });
  const coordinator = createUnloadRefreshCoordinator(
    {
      async read() {
        reads += 1;
        return snapshot(
          loaded ? [row("target", "Target", 500)] : [],
          [],
          loaded ? "30" : "18",
        );
      },
      async unload() {
        unloadStarted();
        await unloadResult.promise;
        loaded = false;
        return { ok: true };
      },
    },
    initial,
    (view) => published.push(view),
  );

  const unload = coordinator.handle({ item: ["target"] });
  await started;
  const refreshPending = coordinator.handle(refresh);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 1);

  unloadResult.resolve();
  const [unloadView, refreshedView] = await Promise.all([
    unload,
    refreshPending,
  ]);
  assert.equal(unloadView, refreshedView);
  assert.match(unloadView.announcement, /Target unloaded\./);
  assert.match(refreshedView.announcement, /Loaded items and score refreshed/);
  const rendered = renderNodes(refreshedView.body);
  assert.match(rendered, /No loaded items\./);
  assert.match(rendered, /18/);
  assert.doesNotMatch(rendered, /30/);
  assert.doesNotMatch(rendered, /Unload Target/);
  assert.equal(reads, 3);
  assert.equal(published.length, 1);
  assert.equal(published[0], refreshedView);
});

test("a discarded refresh cannot consume an unload confirmation", async () => {
  const firstRefreshRead = deferred();
  const unloadRead = deferred();
  const newerRefreshRead = deferred();
  let reads = 0;
  let loaded = true;
  const coordinator = createUnloadRefreshCoordinator(
    {
      read() {
        const index = reads++;
        if (index === 0) return firstRefreshRead.promise;
        if (index === 2) return unloadRead.promise;
        if (index === 3) return newerRefreshRead.promise;
        return Promise.resolve(
          snapshot(loaded ? [row("target", "Target", 500)] : [], [], "30"),
        );
      },
      async unload() {
        loaded = false;
        return { ok: true };
      },
    },
    initial,
  );

  const olderRefresh = coordinator.handle(refresh);
  const unload = coordinator.handle({ item: ["target"] });
  await new Promise((resolve) => setImmediate(resolve));
  const newerRefresh = coordinator.handle(refresh);

  unloadRead.resolve(snapshot([], [], "18"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 4);

  firstRefreshRead.resolve(snapshot([row("stale", "Stale", 100)], [], "8"));
  newerRefreshRead.resolve(snapshot([], [], "18"));
  const [unloadView, olderView, newerView] = await Promise.all([
    unload,
    olderRefresh,
    newerRefresh,
  ]);
  assert.equal(unloadView, newerView);
  assert.equal(olderView, newerView);
  assert.match(newerView.announcement, /Target unloaded\./);
  assert.match(newerView.announcement, /Loaded items and score refreshed/);
});

test("a refresh after a published unload announces only the refresh", async () => {
  let loaded = true;
  const coordinator = createUnloadRefreshCoordinator(
    {
      async read() {
        return snapshot(loaded ? [row("target", "Target", 500)] : [], [], "40");
      },
      async unload() {
        loaded = false;
        return { ok: true };
      },
    },
    initial,
  );

  const unloaded = await coordinator.handle({ item: ["target"] });
  assert.match(unloaded.announcement, /Target unloaded\./);
  const refreshed = await coordinator.handle(refresh);
  assert.match(refreshed.announcement, /^Loaded items and score refreshed/);
  assert.doesNotMatch(refreshed.announcement, /Target unloaded\./);
});

test("overlapping unloads run in order so neither committed result is lost", async () => {
  const firstUnloadResult = deferred();
  const unloadCalls = [];
  let loaded = [row("alpha", "Alpha", 400), row("beta", "Beta", 300)];
  const coordinator = createUnloadRefreshCoordinator(
    {
      async read() {
        return snapshot(loaded, [], loaded.length === 0 ? "18" : "30");
      },
      async unload(id) {
        unloadCalls.push(id);
        if (id === "alpha") await firstUnloadResult.promise;
        loaded = loaded.filter((item) => item.id !== id);
        return { ok: true };
      },
    },
    initial,
  );

  const alpha = coordinator.handle({ item: ["alpha"] });
  await new Promise((resolve) => setImmediate(resolve));
  const beta = coordinator.handle({ item: ["beta"] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(unloadCalls, ["alpha"]);

  firstUnloadResult.resolve();
  const [alphaView, betaView] = await Promise.all([alpha, beta]);
  assert.deepEqual(unloadCalls, ["alpha", "beta"]);
  assert.equal(alphaView, betaView);
  assert.match(betaView.announcement, /Alpha unloaded\./);
  assert.match(betaView.announcement, /Beta unloaded\./);
  assert.match(renderNodes(betaView.body), /No loaded items\./);
});

function queueTwoUnloads(readForBeta) {
  const published = [];
  const unloadCalls = [];
  let loaded = [row("alpha", "Alpha", 400), row("beta", "Beta", 300)];
  let reads = 0;
  const coordinator = createUnloadRefreshCoordinator(
    {
      async read() {
        reads += 1;
        if (reads === 3) return readForBeta();
        return reads === 4
          ? snapshot([row("beta", "Beta", 100)], [], "12")
          : snapshot(loaded, [row("old", "Old", 500)], "18");
      },
      async unload(id) {
        unloadCalls.push(id);
        loaded = loaded.filter((item) => item.id !== id);
        return { ok: true };
      },
    },
    initial,
    (view) => published.push(view),
  );

  const alpha = coordinator.handle({ item: ["alpha"] });
  const beta = coordinator.handle({ item: ["beta"] });

  return {
    alpha,
    beta,
    coordinator,
    published,
    unloadCalls,
    readCount: () => reads,
  };
}

test("a queued read failure keeps the first confirmation and offers only refresh", async () => {
  const { alpha, beta, coordinator, published, unloadCalls, readCount } =
    queueTwoUnloads(() => {
      throw new Error("temporary read failure");
    });
  const [alphaView, betaView] = await Promise.all([alpha, beta]);
  assert.equal(alphaView, betaView);
  assert.deepEqual(published, [betaView]);
  assert.equal(readCount(), 3);
  assert.deepEqual(unloadCalls, ["alpha"]);
  assert.match(
    betaView.announcement,
    /Alpha unloaded\. The unload was not attempted/,
  );
  assert.doesNotMatch(
    betaView.announcement,
    /18 Good|Old|temporary read failure/,
  );
  const html = renderNodes(betaView.body);
  assert.match(html, /unload was not attempted/);
  assert.match(html, /Refresh loaded items and score/);
  assert.doesNotMatch(
    html,
    /temporary read failure|tokens|<strong>|name="item"/,
  );

  const refreshed = await coordinator.handle(refresh);
  assert.equal(readCount(), 4);
  assert.deepEqual(unloadCalls, ["alpha"]);
  assert.match(
    refreshed.announcement,
    /^Loaded items and score refreshed\. 12 Good$/,
  );
  assert.match(renderNodes(refreshed.body), /Beta — about 100 tokens/);
});

test("a queued rendering error preserves and publishes an earlier committed unload", async () => {
  const { alpha, beta, published, unloadCalls } = queueTwoUnloads(() =>
    snapshot([row("other", "Other", -1)]),
  );
  await assert.rejects(beta, RangeError);
  const alphaView = await alpha;
  assert.deepEqual(unloadCalls, ["alpha"]);
  assert.match(alphaView.announcement, /Alpha unloaded\./);
  assert.doesNotMatch(renderNodes(alphaView.body), /skill: Alpha|Unload Alpha/);
  assert.equal(published.length, 1);
  assert.equal(published[0], alphaView);
});

test("a refresh queued behind a failed first read announces only the current snapshot", async () => {
  let reads = 0;
  let unloads = 0;
  const coordinator = createUnloadRefreshCoordinator(
    {
      async read() {
        if (++reads === 1) throw new Error("temporary read failure");
        return snapshot([row("alpha", "Alpha", 300)]);
      },
      async unload() {
        unloads += 1;
        return { ok: true };
      },
    },
    initial,
  );
  const [unloaded, refreshed] = await Promise.all([
    coordinator.handle({ item: ["alpha"] }),
    coordinator.handle(refresh),
  ]);
  assert.equal(unloaded, refreshed);
  assert.equal(reads, 2);
  assert.equal(unloads, 0);
  assert.match(refreshed.announcement, /unload was not attempted/i);
  assert.match(refreshed.announcement, /refreshed\. 18 Good/);
  assert.doesNotMatch(refreshed.announcement, /unavailable|Refresh to read/);
  assert.match(renderNodes(refreshed.body), /Unload Alpha/);
});

test("a rejected post-unload read keeps recovery available and refresh never unloads", async () => {
  const recovered = deferred();
  let reads = 0;
  let unloads = 0;
  const coordinator = createUnloadRefreshCoordinator(
    {
      async read() {
        reads += 1;
        if (reads === 1) return snapshot([row("target", "Target", 600)]);
        if (reads === 2) throw new Error("temporary read failure");
        return recovered.promise;
      },
      async unload() {
        unloads += 1;
        return { ok: true };
      },
    },
    initial,
  );

  const unavailable = await coordinator.handle({ item: ["target"] });
  assert.match(
    unavailable.announcement,
    /updated size and score data are unavailable/,
  );
  assert.match(renderNodes(unavailable.body), /Refresh loaded items and score/);
  assert.equal(unloads, 1);

  const recovery = coordinator.handle(refresh);
  recovered.resolve(snapshot([row("largest", "Largest", 900)], [], "20"));
  const refreshed = await recovery;
  assert.match(refreshed.announcement, /Loaded items and score refreshed/);
  assert.match(renderNodes(refreshed.body), /Largest/);
  assert.equal(unloads, 1);
});

test("ordering state is local to each open warning view", async () => {
  const firstRead = deferred();
  const secondRead = deferred();
  const firstPublished = [];
  const secondPublished = [];
  const first = createUnloadRefreshCoordinator(
    {
      read: () => firstRead.promise,
      async unload() {
        return { ok: true };
      },
    },
    initial,
    (view) => firstPublished.push(view),
  );
  const second = createUnloadRefreshCoordinator(
    {
      read: () => secondRead.promise,
      async unload() {
        return { ok: true };
      },
    },
    initial,
    (view) => secondPublished.push(view),
  );

  const firstPending = first.handle(refresh);
  const secondPending = second.handle(refresh);
  secondRead.resolve(snapshot([row("two", "Second view", 200)], [], "22"));
  const secondView = await secondPending;
  firstRead.resolve(snapshot([row("one", "First view", 100)], [], "11"));
  const firstView = await firstPending;

  assert.match(renderNodes(firstView.body), /First view/);
  assert.match(renderNodes(secondView.body), /Second view/);
  assert.equal(firstPublished[0], firstView);
  assert.equal(secondPublished[0], secondView);
});
