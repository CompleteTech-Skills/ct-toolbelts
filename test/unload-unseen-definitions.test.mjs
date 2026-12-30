import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUsageContext,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { handleUnload } from "../packages/picker/src/loaded-items.ts";
import {
  buildLoadedSnapshot,
  createUsageUnloadDeps,
} from "../packages/picker/src/usage-unload-snapshot.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const totalWindow = 10_000;
const measure = {
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting: null,
};

const unseenId = usageItemId({
  kind: "tool",
  serverId: "code-server",
  name: "deferred_lookup",
});
const visibleId = usageItemId({
  kind: "tool",
  serverId: "visible-server",
  name: "search",
});
const retainedId = usageItemId({ kind: "skill", name: "guide" });

const initialEvents = [
  {
    kind: "tool",
    serverId: "code-server",
    name: "deferred_lookup",
    event: "loaded",
    codeMode: true,
  },
  {
    kind: "tool",
    serverId: "visible-server",
    name: "search",
    event: "loaded",
    text: "v".repeat(1_200),
  },
  {
    kind: "skill",
    name: "guide",
    event: "loaded",
    text: "g".repeat(800),
  },
  { kind: "skill", name: "guide", event: "unloaded" },
];

function makeObservationSource({
  definitionShown = false,
  removeText = false,
} = {}) {
  let events = [...initialEvents];
  if (definitionShown) {
    events.push({
      kind: "tool",
      serverId: "code-server",
      name: "deferred_lookup",
      event: "definition-shown",
      text: "d".repeat(2_400),
    });
  }
  const unloadCalls = [];

  return {
    unloadCalls,
    deps: createUsageUnloadDeps({
      readState() {
        const state = startUsageContext({
          report: { totalWindow, freeSpace: null },
          userSetting: null,
        });
        return applyUsageContext(state, { events }, measure);
      },
      async unload(id) {
        unloadCalls.push(id);
        const tool = id === unseenId;
        events.push({
          kind: "tool",
          serverId: "code-server",
          name: "deferred_lookup",
          event: "unloaded",
          ...(tool && removeText ? { text: "", textMode: "current" } : {}),
        });
        return { ok: true };
      },
    }),
  };
}

function ids(rows) {
  return rows.map(({ id }) => id);
}

test("unloading an unseen definition removes its control without reducing the score", async () => {
  const source = makeObservationSource();
  const before = await source.deps.read();

  assert.deepEqual(ids(before.loaded), [visibleId, unseenId]);
  assert.deepEqual(ids(before.staying), [retainedId]);
  assert.ok(before.loaded[0].tokens > before.loaded[1].tokens);
  assert.equal(
    before.warning.score,
    buildLoadedSnapshot(
      applyUsageContext(
        startUsageContext({
          report: { totalWindow, freeSpace: null },
          userSetting: null,
        }),
        { events: initialEvents },
        measure,
      ),
    ).warning.score,
  );

  const view = await handleUnload({ item: [unseenId] }, source.deps);
  const after = await source.deps.read();
  const html = renderNodes(view.body);

  assert.deepEqual(source.unloadCalls, [unseenId]);
  assert.equal(after.warning.score, before.warning.score);
  assert.deepEqual(ids(after.loaded), [visibleId]);
  assert.deepEqual(ids(after.staying), [retainedId]);
  assert.match(view.announcement, /code-server\/deferred_lookup unloaded\./);
  assert.match(view.announcement, new RegExp(after.warning.score));
  assert.match(html, /visible-server\/search/);
  assert.match(html, /Unload visible-server\/search/);
  assert.doesNotMatch(html, /Unload code-server\/deferred_lookup/);
  assert.match(html, /guide/);
  assert.match(html, /about 200 tokens \(estimate\)/);
});

test("after its definition appears, unload refreshes warning and distinguishes removed text from retained text", async (t) => {
  for (const removeText of [true, false]) {
    await t.test(
      removeText ? "removes definition text" : "retains definition text",
      async () => {
        const source = makeObservationSource({
          definitionShown: true,
          removeText,
        });
        const before = await source.deps.read();
        assert.deepEqual(ids(before.loaded), [unseenId, visibleId]);
        assert.ok(Number(before.warning.score) > 0);

        const view = await handleUnload({ item: [unseenId] }, source.deps);
        const after = await source.deps.read();
        const html = renderNodes(view.body);

        assert.deepEqual(source.unloadCalls, [unseenId]);
        assert.deepEqual(ids(after.loaded), [visibleId]);
        assert.match(
          view.announcement,
          /code-server\/deferred_lookup unloaded\./,
        );
        assert.match(view.announcement, new RegExp(after.warning.score));
        assert.match(html, /visible-server\/search/);
        assert.match(html, /Unload visible-server\/search/);
        assert.doesNotMatch(html, /Unload code-server\/deferred_lookup/);
        assert.match(html, /guide/);
        assert.match(html, /about 200 tokens \(estimate\)/);

        if (removeText) {
          assert.ok(Number(after.warning.score) < Number(before.warning.score));
          assert.deepEqual(ids(after.staying), [retainedId]);
          assert.doesNotMatch(html, /tool: code-server\/deferred_lookup/);
        } else {
          assert.equal(after.warning.score, before.warning.score);
          assert.deepEqual(ids(after.staying), [unseenId, retainedId]);
          assert.match(html, /Unloaded, but still counting/);
          assert.match(html, /code-server\/deferred_lookup/);
          assert.match(html, /about 600 tokens \(estimate\)/);
        }
      },
    );
  }
});
