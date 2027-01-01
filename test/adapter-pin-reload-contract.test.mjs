import assert from "node:assert/strict";
import test from "node:test";
import { pinBelt } from "../packages/adapters/src/adapter-contract.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const projects = [
  {
    label: "alpha",
    pin: { belt: "design-review", agent: "codex", project: "/work/alpha" },
  },
  {
    label: "beta",
    pin: { belt: "release-check", agent: "codex", project: "/work/beta" },
  },
];

function makeAdapter(pin) {
  const selection = deferred();
  const selectionStarted = deferred();
  const reload = deferred();
  const calls = { selected: [], delivered: [], reloaded: 0 };
  const adapter = {
    agent: "codex",
    openPicker: { supported: false, reason: "not used" },
    contextSize: { supported: false, reason: "not used" },
    rounds: { supported: false, reason: "not used" },
    presence: { supported: false, reason: "not used" },
    pinning: {
      supported: true,
      use: {
        select(received) {
          calls.selected.push({ ...received });
          selectionStarted.resolve();
          return selection.promise;
        },
        async deliver(received, destination) {
          calls.delivered.push({
            pin: { ...received },
            destination: { ...destination },
          });
        },
      },
    },
    reload: {
      supported: true,
      async use() {
        calls.reloaded += 1;
        return reload.promise;
      },
    },
  };
  return { adapter, pin, selection, selectionStarted, reload, calls };
}

for (const order of ["reload-first", "selection-first"]) {
  test(`reload and pin keep their own outcomes when ${order} completes first`, async () => {
    const fixtures = projects.map(({ pin }) => makeAdapter(pin));
    const running = fixtures.map(({ adapter, pin, reload }) => ({
      pinning: pinBelt(adapter, pin),
      reloading: adapter.reload.use().then((value) => {
        return value;
      }),
      reload,
    }));

    await Promise.all(
      fixtures.map(({ selectionStarted }) => selectionStarted.promise),
    );
    for (const fixture of fixtures) {
      assert.deepEqual(fixture.calls.selected, [fixture.pin]);
      assert.equal(fixture.calls.reloaded, 1);
    }

    if (order === "reload-first") {
      for (const [index, run] of running.entries()) {
        run.reload.resolve(index === 0 ? "new-session-needed" : "reloaded");
      }
      assert.deepEqual(
        await Promise.all(running.map(({ reloading }) => reloading)),
        ["new-session-needed", "reloaded"],
      );
      assert.deepEqual(
        fixtures.map(({ calls }) => calls.delivered),
        [[], []],
      );
      fixtures.forEach(({ selection }, index) =>
        selection.resolve({ by: "server" }),
      );
    } else {
      fixtures.forEach(({ selection }) => selection.resolve({ by: "server" }));
      assert.deepEqual(
        await Promise.all(running.map(({ pinning }) => pinning)),
        [{ by: "server" }, { by: "server" }],
      );
      assert.deepEqual(
        fixtures.map(({ calls }) => calls.delivered),
        [
          [{ pin: projects[0].pin, destination: { by: "server" } }],
          [{ pin: projects[1].pin, destination: { by: "server" } }],
        ],
      );
      for (const [index, run] of running.entries()) {
        run.reload.resolve(index === 0 ? "new-session-needed" : "reloaded");
      }
    }

    assert.deepEqual(await Promise.all(running.map(({ pinning }) => pinning)), [
      { by: "server" },
      { by: "server" },
    ]);
    assert.deepEqual(
      await Promise.all(running.map(({ reloading }) => reloading)),
      ["new-session-needed", "reloaded"],
    );
    assert.deepEqual(
      fixtures.map(({ calls }) => calls.delivered),
      [
        [{ pin: projects[0].pin, destination: { by: "server" } }],
        [{ pin: projects[1].pin, destination: { by: "server" } }],
      ],
    );
  });
}

test("unsupported pinning and selection failure do not make reload deliver a pin", async (t) => {
  await t.test(
    "unsupported pinning returns its reason while reload needs a new session",
    async () => {
      const pin = projects[0].pin;
      const reload = deferred();
      const calls = [];
      const adapter = {
        agent: "codex",
        pinning: { supported: false, reason: "pinning unavailable" },
        reload: {
          supported: true,
          use: () => {
            calls.push("reload");
            return reload.promise;
          },
        },
      };

      const pinning = pinBelt(adapter, pin);
      const reloading = adapter.reload.use();
      assert.deepEqual(await pinning, {
        by: "unavailable",
        reason: "pinning unavailable",
      });
      assert.deepEqual(calls, ["reload"]);
      reload.resolve("new-session-needed");
      assert.equal(await reloading, "new-session-needed");
      assert.deepEqual(calls, ["reload"]);
    },
  );

  await t.test(
    "selection rejection remains a rejection and reload alone has no delivery",
    async () => {
      const pin = projects[1].pin;
      const selection = deferred();
      const reload = deferred();
      const calls = { delivered: [], reloaded: 0 };
      const adapter = {
        agent: "codex",
        pinning: {
          supported: true,
          use: {
            select: () => selection.promise,
            async deliver(received, destination) {
              calls.delivered.push({
                pin: { ...received },
                destination: { ...destination },
              });
            },
          },
        },
        reload: {
          supported: true,
          use: () => {
            calls.reloaded += 1;
            return reload.promise;
          },
        },
      };

      const pinning = pinBelt(adapter, pin);
      const reloading = adapter.reload.use();
      selection.reject(new Error("selection failed"));
      await assert.rejects(pinning, /selection failed/);
      assert.deepEqual(calls.delivered, []);
      reload.resolve("reloaded");
      assert.equal(await reloading, "reloaded");
      assert.equal(calls.reloaded, 1);
      assert.deepEqual(calls.delivered, []);
    },
  );
});
