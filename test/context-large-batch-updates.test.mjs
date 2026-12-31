import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const skill = (id, tokens) => ({ id, kind: "skill", tokens });
const tool = (id, tokens) => ({ id, kind: "tool", tokens });
const hidden = (id, tokens) => ({
  ...tool(id, tokens),
  definitionInContext: false,
});
const observation = (freeSpace) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace },
  userSetting: 100_000,
});

// For valid batches, walk the old list in order, then append any newcomers.
function referenceItems(before, change) {
  if (change.type === "unload") {
    return before.filter(({ id }) => !change.removedIds?.includes(id));
  }
  const updated = before.map((old) => {
    const next = change.items.find((item) => item.id === old.id);
    if (!next) return old;
    if (old.definitionInContext === false && next.definitionInContext !== false)
      return next;
    if (next.tokens <= old.tokens) return old;
    if (old.definitionInContext !== false && next.definitionInContext === false)
      return { ...next, definitionInContext: true };
    return next;
  });
  return updated.concat(
    change.items.filter(({ id }) => !before.some((item) => item.id === id)),
  );
}

test("mixed histories follow the ordered reference and measure the prior items", () => {
  for (const reverse of [false, true]) {
    const history = [
      { type: "load", items: [skill("s", 4), hidden("h", 30), tool("t", 8)] },
      {
        type: "load",
        items: [tool("b", 2), tool("t", 5), skill("a", 1), skill("s", 9)],
      },
      { type: "expand", items: [tool("h", 3), skill("s", 2), hidden("t", 12)] },
      { type: "unload", ids: ["t", "s", "b"], removedIds: ["t", "b"] },
      { type: "load", items: [hidden("t", 7), skill("s", 6), hidden("h", 1)] },
      { type: "expand", items: [tool("t", 7), skill("a", 11)] },
      { type: "unload", ids: ["a", "h"] },
    ];
    let state = startContext(observation(null));
    let expected = [];
    for (const change of history) {
      if (reverse) (change.items ?? change.ids).reverse();
      const residents = expected
        .filter((item) => item.definitionInContext !== false)
        .map(({ id, kind, tokens }) => ({ id, kind, tokens }));
      expected = referenceItems(expected, change);
      const before = structuredClone({ state, change });
      const next = changeContext(state, change, observation(100));
      assert.deepEqual({ state, change }, before);
      assert.deepEqual(next.items, expected);
      assert.deepEqual(next.measurement, {
        freeSpace: 100,
        residentItems: residents,
      });
      assert.equal(
        next.available.tokens,
        100 + residents.reduce((sum, item) => sum + item.tokens, 0),
      );
      state = next;
    }
  }
});

test("inconsistent batches preserve errors and leave inputs untouched", () => {
  const snapshot = [skill("s", 2), tool("t", 3)];
  const m = observation(100);
  const state = changeContext(
    startContext(m),
    { type: "load", items: snapshot },
    m,
  );
  const refresh = { type: "load", items: [] };
  assert.throws(
    () => changeContext(state, refresh, m, [...snapshot, skill("s", 1)]),
    { message: "duplicate ids in resident snapshot" },
  );
  assert.throws(
    () => changeContext(state, refresh, m, [...snapshot, hidden("x", -1)]),
    RangeError,
  );
  const duplicate = "duplicate ids in context change";
  for (const [change, message] of [
    [{ type: "load", items: [skill("x", -1), skill("x", 2)] }, duplicate],
    [{ type: "expand", items: [skill("s", 4), skill("s", 5)] }, duplicate],
    [
      { type: "expand", items: [skill("s", 8), tool("x", 3)] },
      "unknown item id: x",
    ],
    [{ type: "unload", ids: ["s", "s"] }, duplicate],
    [{ type: "unload", ids: ["t", "x"] }, "unknown item id: x"],
    [
      { type: "unload", ids: ["s"], removedIds: ["s", "s"] },
      "duplicate removed ids in context change",
    ],
    [
      { type: "unload", ids: ["s"], removedIds: ["t"] },
      "removed id not unloaded: t",
    ],
  ]) {
    const before = structuredClone({ state, change, snapshot });
    assert.throws(() => changeContext(state, change, m, snapshot), { message });
    assert.deepEqual({ state, change, snapshot }, before);
  }
});

test("reversed batches keep retained skills and revealed tools separate from measured text", () => {
  const count = 1024;
  const groups = Array.from({ length: count }, (_, i) => i);
  const snapshot = groups.flatMap((i) => [
    skill(`s${i}`, 2),
    tool(`t${i}`, 3),
    hidden(`h${i}`, 20),
  ]);
  const m = observation(50_000);
  const loaded = changeContext(
    startContext(m),
    { type: "load", items: snapshot },
    m,
  );
  const reloaded = changeContext(
    loaded,
    {
      type: "load",
      items: groups
        .flatMap((i) => [skill(`s${i}`, 4), tool(`t${i}`, 1)])
        .reverse(),
    },
    m,
    snapshot,
  );
  assert.deepEqual(
    reloaded.items,
    groups.flatMap((i) => [
      skill(`s${i}`, 4),
      tool(`t${i}`, 3),
      hidden(`h${i}`, 20),
    ]),
  );
  const expanded = changeContext(
    reloaded,
    {
      type: "expand",
      items: groups
        .flatMap((i) => [skill(`s${i}`, 6), tool(`h${i}`, 7)])
        .reverse(),
    },
    m,
    snapshot,
  );
  const retained = groups.flatMap((i) => [skill(`s${i}`, 6), tool(`h${i}`, 7)]);
  const partial = changeContext(
    expanded,
    {
      type: "unload",
      ids: snapshot.map(({ id }) => id).reverse(),
      removedIds: groups.map((i) => `t${i}`),
    },
    m,
    snapshot,
  );

  function check(state, expectedInput, capacity) {
    assert.deepEqual(state.items, retained);
    assert.equal(state.available.tokens, capacity);
    const input = toLoadScoreInput(state);
    assert.deepEqual(input, expectedInput);
    const score = calculateLoadScore(input);
    assert.equal(score.contextCapacity, capacity);
    assert.equal(score.itemCount, 2 * count);
    assert.equal(score.tokensUsed, 13 * count);
  }

  const current = retained.map(({ kind, tokens }) => ({
    kind,
    tokens,
    loaded: true,
  }));
  assert.deepEqual(partial.measurement, {
    freeSpace: 50_000,
    residentItems: snapshot.filter(
      (item) => item.definitionInContext !== false,
    ),
  });
  check(
    partial,
    {
      freeContext: 50_000,
      items: [
        ...current.map((item) =>
          item.kind === "skill"
            ? { ...item, resident: true, residentTokens: 2 }
            : item,
        ),
        ...groups.map(() => ({
          kind: "tool",
          tokens: 3,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 3,
        })),
      ],
    },
    50_000 + 5 * count,
  );

  const refresh = { type: "load", items: [] };
  const fresh = changeContext(partial, refresh, observation(40_000));
  assert.deepEqual(fresh.measurement, {
    freeSpace: 40_000,
    residentItems: retained,
  });
  check(
    fresh,
    {
      freeContext: 40_000,
      items: current.map((item) => ({
        ...item,
        resident: true,
        residentTokens: item.tokens,
      })),
    },
    40_000 + 13 * count,
  );

  const estimated = changeContext(fresh, refresh, observation(null));
  assert.deepEqual(estimated.available, {
    basis: "user-setting",
    estimate: true,
    tokens: 100_000,
  });
  assert.equal(estimated.measurement, undefined);
  check(estimated, { totalContext: 100_000, items: current }, 100_000);
});

for (const type of ["load", "expand", "unload"]) {
  test(`${type} reads a linear number of IDs in a reversed batch`, (t) => {
    const size = 256;
    const ids = Array.from({ length: size }, (_, i) => String(i));
    let reads = 0;
    const counted = (id) => ({
      kind: "skill",
      tokens: 1,
      get id() {
        reads++;
        return id;
      },
    });
    const m = observation(null);
    const state = { ...startContext(m), items: ids.map(counted) };
    const reversed = ids.toReversed();
    // Count accesses to the unload list too, including removal membership checks.
    const unloadIds = new Proxy(reversed, {
      get(target, key) {
        reads++;
        return target[key];
      },
    });
    const change =
      type === "unload"
        ? { type, ids: unloadIds, removedIds: ids }
        : { type, items: reversed.map(counted) };
    changeContext(state, change, m);
    t.diagnostic(`${reads} reads for ${size} IDs`);
    assert.ok(reads <= 16 * size);
  });
}
