import assert from "node:assert/strict";
import test from "node:test";
import { createPiUnloadRefreshController } from "../packages/adapters/pi/src/pi-unload-refresh-controller.ts";

const warning = (score) => ({
  score,
  level: "good",
  label: "Good",
  symbol: "+",
  message: null,
  note: null,
  confirm: "none",
});

const row = (id, kind, name, tokens) => ({ id, kind, name, tokens });

function makeBackend(initial, { failNextRead = false } = {}) {
  let state = structuredClone(initial);
  let reads = 0;
  let unloads = 0;
  let failRead = failNextRead;
  return {
    deps: {
      async read() {
        reads += 1;
        if (failRead) {
          failRead = false;
          throw new Error("synthetic read failure");
        }
        return structuredClone(state);
      },
      async unload(id) {
        unloads += 1;
        const index = state.loaded.findIndex((item) => item.id === id);
        if (index === -1) return { ok: false, message: "Missing item." };
        const [removed] = state.loaded.splice(index, 1);
        state.staying.push(removed);
        state.warning = warning(String(10 + state.loaded.length));
        return { ok: true };
      },
    },
    counts: () => ({ reads, unloads }),
    set(next) {
      state = structuredClone(next);
    },
  };
}

async function key(controller, data) {
  await controller.handleInput(data);
}

async function unloadFocusedFirstRow(controller, fromActions = false) {
  await key(controller, fromActions ? "\x1b[Z" : "\t");
  if (fromActions) await key(controller, "\x1b[B");
  await key(controller, "\t");
  if (fromActions) await key(controller, "\x1b[A");
  await key(controller, "\r");
  await key(controller, "\r");
}

async function refreshFromActions(controller) {
  await key(controller, "\x1b[B");
  await key(controller, "\r");
}

test("keyboard unloads preserve identity, largest-first order, and refreshed snapshot", async () => {
  const backend = makeBackend({
    loaded: [
      row("skill:shared", "skill", "shared", 400),
      row("tool:server:shared", "tool", "shared", 900),
      row("skill:small", "skill", "small", 200),
    ],
    staying: [],
    warning: warning("80"),
  });
  const controller = createPiUnloadRefreshController(
    await backend.deps.read(),
    backend.deps,
  );

  assert.deepEqual(
    controller.snapshot().loaded.map((item) => item.id),
    ["tool:server:shared", "skill:shared", "skill:small"],
  );
  await unloadFocusedFirstRow(controller);
  assert.deepEqual(backend.counts(), { reads: 3, unloads: 1 });
  assert.deepEqual(
    controller.snapshot().staying.map((item) => item.id),
    ["tool:server:shared"],
  );
  assert.deepEqual(
    controller.snapshot().loaded.map((item) => item.id),
    ["skill:shared", "skill:small"],
  );

  backend.set({
    loaded: [
      row("skill:shared", "skill", "shared", 1000),
      row("skill:small", "skill", "small", 200),
    ],
    staying: [row("tool:server:shared", "tool", "shared", 900)],
    warning: warning("12"),
  });
  await refreshFromActions(controller);
  assert.equal(controller.snapshot().warning.score, "12");
  assert.deepEqual(
    controller.snapshot().loaded.map((item) => item.id),
    ["skill:shared", "skill:small"],
  );
  assert.match(controller.render(100).join("\n"), /Good 12/);
  assert.ok(
    controller.render(100).join("\n").indexOf("skill: shared") <
      controller.render(100).join("\n").indexOf("skill: small"),
  );

  await unloadFocusedFirstRow(controller, true);
  await unloadFocusedFirstRow(controller, true);
  assert.deepEqual(backend.counts(), { reads: 8, unloads: 3 });
  assert.deepEqual(controller.snapshot().loaded, []);
  const finalView = controller.render(100).join("\n");
  assert.doesNotMatch(finalView, /loaded:skill:/);
  assert.match(finalView, /Unload \(not available\)/);
  assert.match(finalView, /unloaded, still in context/);
});

test("failed post-unload read exposes refresh recovery without unloading twice", async () => {
  const backend = makeBackend({
    loaded: [row("skill:only", "skill", "only", 300)],
    staying: [],
    warning: warning("44"),
  });
  let failAfterUnload = true;
  const deps = {
    async read() {
      if (failAfterUnload && backend.counts().unloads > 0) {
        failAfterUnload = false;
        throw new Error("synthetic refresh failure");
      }
      return await backend.deps.read();
    },
    unload: backend.deps.unload,
  };
  const controller = createPiUnloadRefreshController(
    await backend.deps.read(),
    deps,
  );

  await unloadFocusedFirstRow(controller);
  assert.deepEqual(backend.counts(), { reads: 2, unloads: 1 });
  assert.deepEqual(controller.snapshot().loaded, []);
  assert.match(
    controller.render(100).join("\n"),
    /Refresh to read the current state/,
  );
  assert.match(controller.render(100).join("\n"), /Refresh/);

  await refreshFromActions(controller);
  assert.deepEqual(backend.counts(), { reads: 3, unloads: 1 });
  assert.deepEqual(controller.snapshot().loaded, []);
  assert.deepEqual(
    controller.snapshot().staying.map((item) => item.id),
    ["skill:only"],
  );
  assert.match(controller.render(100).join("\n"), /Unload \(not available\)/);
});

test("failed post-unload read removes only the unloaded row", async () => {
  const backend = makeBackend({
    loaded: [
      row("skill:first", "skill", "first", 300),
      row("skill:next", "skill", "next", 200),
    ],
    staying: [],
    warning: warning("44"),
  });
  let failAfterUnload = true;
  const deps = {
    async read() {
      if (failAfterUnload && backend.counts().unloads > 0) {
        failAfterUnload = false;
        throw new Error("synthetic refresh failure");
      }
      return await backend.deps.read();
    },
    unload: backend.deps.unload,
  };
  const controller = createPiUnloadRefreshController(
    await backend.deps.read(),
    deps,
  );

  await unloadFocusedFirstRow(controller);
  assert.deepEqual(
    controller.snapshot().loaded.map((item) => item.id),
    ["skill:next"],
  );
  assert.match(
    controller.render(100).join("\n"),
    /Refresh to read the current state/,
  );
  assert.match(controller.render(100).join("\n"), /Unload \(not available\)/);
  await unloadFocusedFirstRow(controller);
  assert.deepEqual(backend.counts(), { reads: 2, unloads: 1 });
  assert.deepEqual(
    controller.snapshot().loaded.map((item) => item.id),
    ["skill:next"],
  );
});

test("refused or thrown unload with a failed follow-up read keeps the item listed", async (t) => {
  for (const mode of ["refused", "thrown"]) {
    await t.test(mode, async () => {
      let reads = 0;
      const deps = {
        async read() {
          reads += 1;
          if (reads > 1) throw new Error("synthetic refresh failure");
          return {
            loaded: [row("skill:only", "skill", "only", 300)],
            staying: [],
            warning: warning("44"),
          };
        },
        async unload() {
          if (mode === "thrown") throw new Error("synthetic unload failure");
          return { ok: false, message: "Host refused the unload." };
        },
      };
      const controller = createPiUnloadRefreshController(
        {
          loaded: [row("skill:only", "skill", "only", 300)],
          staying: [],
          warning: warning("44"),
        },
        deps,
      );

      await unloadFocusedFirstRow(controller);

      assert.deepEqual(
        controller.snapshot().loaded.map((item) => item.id),
        ["skill:only"],
      );
      const view = controller.render(100).join("\n");
      assert.doesNotMatch(view, /\(no items\)/);
      assert.doesNotMatch(view, /Unload \(not available\)/);
      assert.match(
        view,
        mode === "refused" ? /was not unloaded/ : /request failed/,
      );
    });
  }
});

test("external snapshot refresh exits recovery-only mode and allows unload", async () => {
  const backend = makeBackend({
    loaded: [
      row("skill:first", "skill", "first", 300),
      row("skill:next", "skill", "next", 200),
    ],
    staying: [],
    warning: warning("44"),
  });
  let failAfterUnload = true;
  const deps = {
    async read() {
      if (failAfterUnload && backend.counts().unloads > 0) {
        failAfterUnload = false;
        throw new Error("synthetic refresh failure");
      }
      return await backend.deps.read();
    },
    unload: backend.deps.unload,
  };
  const controller = createPiUnloadRefreshController(
    await backend.deps.read(),
    deps,
  );
  await unloadFocusedFirstRow(controller);
  controller.refresh(await backend.deps.read());
  await unloadFocusedFirstRow(controller, true);
  assert.equal(backend.counts().unloads, 2);
  assert.deepEqual(controller.snapshot().loaded, []);
});
