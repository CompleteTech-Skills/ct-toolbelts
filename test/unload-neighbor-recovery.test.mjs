import test from "node:test";
import assert from "node:assert/strict";
import { handleLoadedItemsSizeNavigation } from "../packages/picker/src/loaded-items-size-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const row = (id, name, tokens, kind = "skill") => ({ id, kind, name, tokens });

const makeWarning = (score = "42%", message = "Current warning") => ({
  score,
  level: "warning",
  label: "Warning",
  symbol: "!",
  message,
  note: null,
  confirm: "none",
});

const snapshot = (loaded, staying = [], scoreWarning = makeWarning()) => ({
  loaded,
  staying,
  warning: scoreWarning,
});

function createInMemoryBackend(initial, options = {}) {
  let current = initial;
  const unloadedIds = [];
  let onUnload = options.onUnload;
  let readHook = options.onRead;
  let readCount = 0;

  return {
    unloadedIds,
    get readCount() {
      return readCount;
    },
    setSnapshot(next) {
      current = next;
    },
    deps: {
      ...(options.pageSize === undefined ? {} : { pageSize: options.pageSize }),
      ...(options.newSession === undefined
        ? {}
        : { newSession: options.newSession }),
      async read() {
        readCount += 1;
        if (readHook) return readHook(readCount, current);
        return current;
      },
      async unload(id) {
        unloadedIds.push(id);
        if (onUnload) return onUnload(id, current, (next) => (current = next));
        current = snapshot(
          current.loaded.filter((item) => item.id !== id),
          current.staying,
          current.warning,
        );
        return { ok: true };
      },
    },
  };
}

test("adjacent pages disappearing prefers the next surviving neighbor over previous", async () => {
  const initialRows = [
    row("p1-a", "alpha", 90),
    row("p1-b", "bravo", 80),
    row("p2-a", "charlie", 70),
    row("target", "delta", 60),
    row("p3-a", "echo", 50),
    row("p3-b", "foxtrot", 40),
    row("p4-a", "golf", 30),
    row("p4-b", "hotel", 20),
    row("p5-a", "india", 10),
  ];
  const backend = createInMemoryBackend(
    snapshot(initialRows, [], makeWarning("65%", "Before unload")),
    {
      pageSize: 2,
      onUnload(id, current, set) {
        const surviving = current.loaded.filter(
          (item) =>
            !["p2-a", "target", "p3-a", "p3-b", "p4-a"].includes(item.id),
        );
        set(snapshot(surviving, [], makeWarning("28%", "After block removal")));
        return { ok: true };
      },
    },
  );

  const result = await handleLoadedItemsSizeNavigation(
    { action: ["unload"], item: ["target"], anchor: ["target"] },
    backend.deps,
  );
  const html = renderNodes(result.view.body);

  assert.deepEqual(backend.unloadedIds, ["target"]);
  assert.equal(result.anchorId, "p4-b");
  assert.deepEqual([result.first, result.last, result.total], [3, 4, 4]);
  assert.match(html, /28%/);
  assert.match(html, /After block removal/);
  assert.match(html, /name="item" value="p4-b"/);
  assert.match(html, /name="item" value="p5-a"/);
  assert.ok(html.indexOf("hotel") < html.indexOf("india"));
});

test("when target and all following rows disappear, recovery falls back to nearest previous survivor", async () => {
  const initialRows = [
    row("first", "first", 100),
    row("prev-kept", "prev-kept", 90),
    row("prev-gone", "prev-gone", 80),
    row("target", "target", 70),
    row("next-gone-1", "next-gone-1", 60),
    row("next-gone-2", "next-gone-2", 50),
  ];
  const backend = createInMemoryBackend(
    snapshot(initialRows, [], makeWarning("55%", "High load")),
    {
      pageSize: 2,
      onUnload(id, current, set) {
        const surviving = current.loaded.filter((item) =>
          ["first", "prev-kept"].includes(item.id),
        );
        set(snapshot(surviving, [], makeWarning("22%", "Low load")));
        return { ok: true };
      },
    },
  );

  const result = await handleLoadedItemsSizeNavigation(
    { action: ["unload"], item: ["target"], anchor: ["target"] },
    backend.deps,
  );
  const html = renderNodes(result.view.body);

  assert.equal(result.anchorId, "prev-kept");
  assert.deepEqual([result.first, result.last, result.total], [1, 2, 2]);
  assert.match(html, /22%/);
  assert.match(html, /Low load/);
  assert.ok(html.indexOf("first") < html.indexOf("prev-kept"));
});

test("equal-size namesakes recover by exact ID order after target and adjacent namesake disappear", async () => {
  const initialRows = [
    row("twin-a", "same", 50),
    row("twin-b", "same", 50),
    row("twin-c", "same", 50),
    row("twin-d", "same", 50),
    row("twin-e", "same", 50),
  ];
  const backend = createInMemoryBackend(
    snapshot(initialRows, [], makeWarning("70%", "Crowded")),
    {
      pageSize: 2,
      onUnload(id, current, set) {
        const surviving = current.loaded.filter(
          (item) => item.id !== "twin-b" && item.id !== "twin-c",
        );
        set(snapshot(surviving, [], makeWarning("40%", "Trimmed")));
        return { ok: true };
      },
    },
  );

  const result = await handleLoadedItemsSizeNavigation(
    { action: ["unload"], item: ["twin-b"], anchor: ["twin-b"] },
    backend.deps,
  );
  const html = renderNodes(result.view.body);

  assert.deepEqual(backend.unloadedIds, ["twin-b"]);
  assert.equal(result.anchorId, "twin-d");
  assert.deepEqual([result.first, result.last, result.total], [1, 2, 3]);
  assert.match(html, /name="item" value="twin-a"/);
  assert.match(html, /name="item" value="twin-d"/);
  assert.match(html, /40%/);
});

test("new arrivals are sorted largest-first without stealing neighbor recovery anchor", async () => {
  const initialRows = [
    row("old-large", "old-large", 80),
    row("target", "target", 60),
    row("gone-next", "gone-next", 50),
    row("kept-next", "kept-next", 40),
  ];
  const backend = createInMemoryBackend(
    snapshot(initialRows, [], makeWarning("50%", "Initial")),
    {
      pageSize: 2,
      onUnload(id, current, set) {
        const refreshed = [
          row("new-huge", "new-huge", 200),
          row("old-large", "old-large", 80),
          row("kept-next", "kept-next", 40),
          row("new-small", "new-small", 10),
        ];
        set(snapshot(refreshed, [], makeWarning("88%", "New arrivals added")));
        return { ok: true };
      },
    },
  );

  const result = await handleLoadedItemsSizeNavigation(
    { action: ["unload"], item: ["target"], anchor: ["target"] },
    backend.deps,
  );
  const html = renderNodes(result.view.body);

  assert.equal(result.anchorId, "kept-next");
  assert.deepEqual([result.first, result.last, result.total], [3, 4, 4]);
  assert.match(html, /88%/);
  assert.match(html, /New arrivals added/);
  assert.ok(
    html.indexOf("skill: kept-next") < html.indexOf("skill: new-small"),
  );
  assert.doesNotMatch(html, /Unload new-huge/);
  assert.match(html, /name="anchor" value="new-huge"/);
});

test("anchor is preserved and follows the target when the target survives with a changed size", async () => {
  const initialRows = [
    row("target", "shifter", 100),
    row("b", "bravo", 80),
    row("c", "charlie", 60),
    row("d", "delta", 40),
  ];
  const backend = createInMemoryBackend(
    snapshot(initialRows, [], makeWarning("60%", "Before resize")),
    {
      pageSize: 2,
      onUnload(id, current, set) {
        const refreshed = [
          row("b", "bravo", 80),
          row("c", "charlie", 60),
          row("d", "delta", 40),
          row("target", "shifter", 15),
        ];
        set(snapshot(refreshed, [], makeWarning("35%", "Resized")));
        return { ok: true };
      },
    },
  );

  const result = await handleLoadedItemsSizeNavigation(
    { action: ["unload"], item: ["target"], anchor: ["target"] },
    backend.deps,
  );
  const html = renderNodes(result.view.body);

  assert.equal(result.anchorId, "target");
  assert.deepEqual([result.first, result.last, result.total], [3, 4, 4]);
  assert.match(html, /35%/);
  assert.match(html, /Resized/);
  assert.ok(html.indexOf("skill: delta") < html.indexOf("skill: shifter"));
});

test("retained items display staying labels and score alongside neighbor recovery", async () => {
  const initialRows = [
    row("a", "alpha", 90),
    row("target", "target", 70),
    row("c", "charlie", 50),
  ];
  const stayingRows = [
    row("kept-1", "shared-name", 35, "tool"),
    row("kept-2", "shared-name", 25, "tool"),
  ];
  const backend = createInMemoryBackend(
    snapshot(initialRows, [], makeWarning("52%", "Before")),
    {
      pageSize: 2,
      newSession: { supported: true },
      onUnload(id, current, set) {
        set(
          snapshot(
            [row("a", "alpha", 90), row("c", "charlie", 50)],
            stayingRows,
            makeWarning("44%", "Still counting"),
          ),
        );
        return { ok: true };
      },
    },
  );

  const result = await handleLoadedItemsSizeNavigation(
    { action: ["unload"], item: ["target"], anchor: ["target"] },
    backend.deps,
  );
  const html = renderNodes(result.view.body);
  const retainedNote =
    "Still in the conversation: tool shared-name, tool shared-name. These unloaded items still use context and count in the load score.";

  assert.equal(result.anchorId, "c");
  assert.match(html, /44%/);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /tool: shared-name \(1 of 2\)/);
  assert.match(html, /tool: shared-name \(2 of 2\)/);
  assert.match(html, /Start a new session/);
  assert.equal(result.view.announcement.split(retainedNote).length - 1, 1);
});

test("empty refresh clears anchor and shows empty state with score and staying items", async () => {
  const initialRows = [row("only-1", "one", 30), row("only-2", "two", 20)];
  const stayingRows = [row("retained-1", "kept-skill", 12, "skill")];
  const backend = createInMemoryBackend(
    snapshot(initialRows, [], makeWarning("30%", "Initial")),
    {
      pageSize: 2,
      onUnload(id, current, set) {
        set(snapshot([], stayingRows, makeWarning("10%", "All unloaded")));
        return { ok: true };
      },
    },
  );

  const result = await handleLoadedItemsSizeNavigation(
    { action: ["unload"], item: ["only-1"], anchor: ["only-1"] },
    backend.deps,
  );
  const html = renderNodes(result.view.body);

  assert.equal(result.anchorId, null);
  assert.deepEqual([result.first, result.last, result.total], [0, 0, 0]);
  assert.match(html, /No loaded items\./);
  assert.match(html, /10%/);
  assert.match(html, /Unloaded, but still counting/);
  assert.match(html, /kept-skill/);
});

test("failed post-unload refresh returns recovery view with outcome and single unavailable notice", async () => {
  const initialRows = [row("a", "alpha", 40), row("b", "beta", 20)];
  const backend = createInMemoryBackend(
    snapshot(initialRows, [], makeWarning("40%", "Initial")),
    {
      pageSize: 2,
      onRead(count, current) {
        if (count >= 3) throw new Error("refresh failed");
        return current;
      },
    },
  );

  const result = await handleLoadedItemsSizeNavigation(
    { action: ["unload"], item: ["a"], anchor: ["a"] },
    backend.deps,
  );
  const html = renderNodes(result.view.body);
  const unavailable =
    "The updated size and score data are unavailable. Refresh to read the current state.";

  assert.equal(result.anchorId, null);
  assert.deepEqual([result.first, result.last, result.total], [0, 0, 0]);
  assert.match(result.view.announcement, /alpha unloaded\./);
  assert.equal(result.view.announcement.split(unavailable).length - 1, 1);
  assert.match(html, /name="action" value="refresh-loaded-items"/);
});

test("ID reads stay bounded on a long removed block around the target", async () => {
  const total = 2000;
  const removeStart = 250;
  const removeEnd = 1750;
  const targetIndex = 1000;

  const initialRows = Array.from({ length: total }, (_, i) =>
    row(`item-${String(i).padStart(4, "0")}`, `name-${i}`, total - i),
  );
  const targetId = initialRows[targetIndex].id;
  const expectedNextId = initialRows[removeEnd].id;

  let afterIdReads = 0;
  const survivingRows = initialRows
    .filter((_, i) => i < removeStart || i >= removeEnd)
    .map((item) => {
      const idValue = item.id;
      return {
        kind: item.kind,
        name: item.name,
        tokens: item.tokens,
        get id() {
          afterIdReads += 1;
          return idValue;
        },
      };
    });

  const backend = createInMemoryBackend(
    snapshot(initialRows, [], makeWarning("95%", "Overloaded")),
    {
      pageSize: 10,
      onRead(count, current) {
        if (count >= 4) {
          return snapshot(
            survivingRows,
            [],
            makeWarning("25%", "Block removed"),
          );
        }
        return current;
      },
    },
  );

  const result = await handleLoadedItemsSizeNavigation(
    { action: ["unload"], item: [targetId], anchor: [targetId] },
    backend.deps,
  );

  assert.equal(result.anchorId, expectedNextId);
  assert.equal(result.total, survivingRows.length);
  assert.ok(afterIdReads > 0);
  // With a single Set index, ID reads scale linearly with surviving rows
  // rather than multiplying by the 1,500-row removed block.
  assert.ok(
    afterIdReads <= survivingRows.length * 4,
    `expected <= ${survivingRows.length * 4} ID reads, got ${afterIdReads}`,
  );
});
