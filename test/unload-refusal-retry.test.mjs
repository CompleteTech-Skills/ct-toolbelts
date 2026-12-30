import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUsageContext,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { handleUnload } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildLoadedSnapshot,
  createUsageUnloadDeps,
} from "../packages/picker/src/usage-unload-snapshot.ts";

const totalWindow = 10_000;
const measured = {
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting: null,
};

function collectElements(node, tag, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === tag) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectElements(child, tag, out);
  }
  return out;
}

function textContent(node) {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object" || !Array.isArray(node.children)) {
    return "";
  }
  return node.children.map(textContent).join("");
}

function loadedSection(view) {
  return view.body.find((node) =>
    collectElements(node, "h2").some(
      (heading) => textContent(heading) === "Loaded items",
    ),
  );
}

function rowActions(view) {
  return collectElements(loadedSection(view), "button").map(textContent);
}

function renderedItemId(view, buttonText) {
  const html = renderNodes(view.body);
  const row = html.match(
    new RegExp(
      `<li>(?:(?!<li>).)*?name="item" value="([^"]+)"(?:(?!<li>).)*?${buttonText}(?:(?!<li>).)*?<\\/li>`,
    ),
  );
  assert.ok(row, `rendered row includes ${buttonText}`);
  return row[1].replaceAll("&quot;", '"').replaceAll("&amp;", "&");
}

test("a refused largest unload stays actionable for retry, then retention and removal update the real warning", async () => {
  const largestId = usageItemId({ kind: "skill", name: "largest-guide" });
  const middleId = usageItemId({
    kind: "tool",
    serverId: "docs",
    name: "middle-lookup",
  });
  const smallId = usageItemId({ kind: "skill", name: "small-guide" });
  let state = startUsageContext({
    report: { totalWindow, freeSpace: null },
    userSetting: null,
  });
  let events = [
    {
      kind: "skill",
      name: "largest-guide",
      event: "loaded",
      text: "l".repeat(3_200),
    },
    {
      kind: "tool",
      serverId: "docs",
      name: "middle-lookup",
      event: "loaded",
      text: "m".repeat(1_600),
    },
    {
      kind: "skill",
      name: "small-guide",
      event: "loaded",
      text: "s".repeat(800),
    },
  ];
  const sync = () => {
    state = applyUsageContext(state, { events }, measured);
    return state;
  };
  sync();

  const unloadCalls = [];
  const deps = createUsageUnloadDeps({
    readState: sync,
    async unload(id) {
      unloadCalls.push(id);
      if (
        id === largestId &&
        unloadCalls.filter((call) => call === id).length === 1
      ) {
        return { ok: false, message: "The session is still using it." };
      }
      if (id === largestId) {
        events = [
          ...events,
          { kind: "skill", name: "largest-guide", event: "unloaded" },
        ];
        return { ok: true };
      }
      assert.equal(id, middleId);
      events = [
        ...events,
        {
          kind: "tool",
          serverId: "docs",
          name: "middle-lookup",
          event: "unloaded",
          text: "",
          textMode: "current",
        },
      ];
      return { ok: true };
    },
  });

  const initial = buildLoadedSnapshot(state);
  const refusal = await handleUnload({ item: [largestId] }, deps);
  const refusalSnapshot = buildLoadedSnapshot(state);
  assert.deepEqual(unloadCalls, [largestId]);
  assert.match(
    refusal.announcement ?? "",
    /largest-guide was not unloaded\. The session is still using it\./,
  );
  assert.equal(refusalSnapshot.warning.score, initial.warning.score);
  assert.deepEqual(rowActions(refusal), [
    "Unload largest-guide",
    "Unload docs/middle-lookup",
    "Unload small-guide",
  ]);
  assert.equal(renderedItemId(refusal, "Unload largest-guide"), largestId);

  const retryId = renderedItemId(refusal, "Unload largest-guide");
  const retried = await handleUnload({ item: [retryId] }, deps);
  const retainedSnapshot = buildLoadedSnapshot(state);
  const retainedHtml = renderNodes(retried.body);
  assert.deepEqual(unloadCalls, [largestId, largestId]);
  assert.equal(
    retainedSnapshot.loaded.some((item) => item.id === largestId),
    false,
  );
  assert.deepEqual(
    retainedSnapshot.staying.map(({ id, tokens }) => ({ id, tokens })),
    [{ id: largestId, tokens: 800 }],
  );
  assert.match(retainedHtml, /Unloaded, but still counting/);
  assert.match(retainedHtml, /largest-guide/);
  assert.match(retried.announcement ?? "", /Still counting: largest-guide\./);
  assert.match(
    retainedHtml,
    new RegExp(`${retainedSnapshot.warning.score}\\b`),
  );
  assert.equal(
    Number(retainedSnapshot.warning.score),
    Number(initial.warning.score),
  );
  assert.deepEqual(rowActions(retried), [
    "Unload docs/middle-lookup",
    "Unload small-guide",
  ]);

  const removeId = renderedItemId(retried, "Unload docs/middle-lookup");
  const removed = await handleUnload({ item: [removeId] }, deps);
  const removedSnapshot = buildLoadedSnapshot(state);
  const removedHtml = renderNodes(removed.body);
  assert.deepEqual(unloadCalls, [largestId, largestId, middleId]);
  assert.equal(
    removedSnapshot.loaded.some((item) => item.id === middleId),
    false,
  );
  assert.equal(
    removedSnapshot.staying.some((item) => item.id === middleId),
    false,
  );
  assert.equal(
    removedSnapshot.staying.some((item) => item.id === largestId),
    true,
  );
  assert.ok(
    Number(removedSnapshot.warning.score) <
      Number(retainedSnapshot.warning.score),
  );
  assert.match(removedHtml, new RegExp(`${removedSnapshot.warning.score}\\b`));
  assert.deepEqual(rowActions(removed), ["Unload small-guide"]);
  assert.match(removedHtml, /largest-guide/);
  assert.doesNotMatch(
    removedHtml,
    /Unload largest-guide|Unload docs\/middle-lookup/,
  );
  assert.match(removed.announcement ?? "", /docs\/middle-lookup unloaded\./);
  assert.match(removed.announcement ?? "", /Still counting: largest-guide\./);
});
