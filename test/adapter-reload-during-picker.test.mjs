import assert from "node:assert/strict";
import test from "node:test";
import {
  checkPairedReloadDuringPicker,
  checkReloadDuringPicker,
  createDeferred,
} from "../packages/adapters/src/adapter-reload-during-picker.ts";

const unsupported = (reason) => ({ supported: false, reason });

function makeControlledAdapter({
  agent = "claude-code",
  pickerDeferred = createDeferred(),
  reloadDeferred = createDeferred(),
  openPickerOverride,
  reloadOverride,
} = {}) {
  const calls = {
    openPicker: [],
    reload: 0,
  };
  const adapter = {
    agent,
    openPicker: openPickerOverride ?? {
      supported: true,
      use: (url) => {
        calls.openPicker.push(url);
        return pickerDeferred.promise;
      },
    },
    reload: reloadOverride ?? {
      supported: true,
      use: () => {
        calls.reload++;
        return reloadDeferred.promise;
      },
    },
  };
  return { adapter, calls, pickerDeferred, reloadDeferred };
}

test("both completion orders keep picker and reload outcomes distinct", async (t) => {
  for (const order of ["picker-first", "reload-first"]) {
    for (const pickerValue of ["opened", "link-shown"]) {
      for (const reloadValue of ["reloaded", "new-session-needed"]) {
        await t.test(`${order}: ${pickerValue} + ${reloadValue}`, async () => {
          const { adapter, calls, pickerDeferred, reloadDeferred } =
            makeControlledAdapter();

          const scenario = checkReloadDuringPicker(adapter, {
            pickerUrl: "http://127.0.0.1:9/picker",
            expectedOrder: order,
            expectedPicker: pickerValue,
            expectedReload: reloadValue,
            onBothStarted: async () => {
              assert.deepEqual(calls.openPicker, ["http://127.0.0.1:9/picker"]);
              assert.equal(calls.reload, 1);
              if (order === "picker-first") {
                pickerDeferred.resolve(pickerValue);
                await Promise.resolve();
                await Promise.resolve();
                reloadDeferred.resolve(reloadValue);
              } else {
                reloadDeferred.resolve(reloadValue);
                await Promise.resolve();
                await Promise.resolve();
                pickerDeferred.resolve(pickerValue);
              }
            },
          });

          const result = await scenario;
          assert.deepEqual(result.problems, []);
          assert.deepEqual(result.unsupported, []);
          assert.deepEqual(result.picker, {
            status: "fulfilled",
            value: pickerValue,
          });
          assert.deepEqual(result.reload, {
            status: "fulfilled",
            value: reloadValue,
          });
          assert.deepEqual(
            result.settlementOrder,
            order === "picker-first"
              ? ["picker", "reload"]
              : ["reload", "picker"],
          );
        });
      }
    }
  }
});

test("reports swapped picker and reload outcomes as invalid", async () => {
  const { adapter, pickerDeferred, reloadDeferred } = makeControlledAdapter();

  const scenario = checkReloadDuringPicker(adapter, {
    onBothStarted: () => {
      pickerDeferred.resolve("reloaded");
      reloadDeferred.resolve("opened");
    },
  });

  const result = await scenario;
  assert.ok(
    result.problems.some((problem) =>
      problem.includes(
        "openPicker returned a reload outcome (reloaded) instead of a picker outcome",
      ),
    ),
  );
  assert.ok(
    result.problems.some((problem) =>
      problem.includes(
        "reload returned a picker outcome (opened) instead of a reload outcome",
      ),
    ),
  );
  assert.equal(result.picker.status, "invalid");
  assert.equal(result.reload.status, "invalid");
});

test("preserves each unsupported reason independently without calling adapters", async () => {
  const calls = { openPicker: 0, reload: 0 };
  const adapter = {
    agent: "codex",
    openPicker: unsupported("picker UI is unavailable in headless mode"),
    reload: unsupported("reload requires restarting the session"),
  };

  const result = await checkReloadDuringPicker(adapter, {
    expectedPicker: "unsupported",
    expectedReload: "unsupported",
  });

  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.unsupported, [
    "openPicker unsupported (picker UI is unavailable in headless mode)",
    "reload unsupported (reload requires restarting the session)",
  ]);
  assert.deepEqual(result.picker, {
    status: "unsupported",
    reason: "picker UI is unavailable in headless mode",
  });
  assert.deepEqual(result.reload, {
    status: "unsupported",
    reason: "reload requires restarting the session",
  });
  assert.deepEqual(result.settlementOrder, []);
  assert.deepEqual(calls, { openPicker: 0, reload: 0 });
});

test("reports empty unsupported reasons as problems", async () => {
  const adapter = {
    agent: "pi",
    openPicker: unsupported("   "),
    reload: unsupported(""),
  };

  const result = await checkReloadDuringPicker(adapter);

  assert.deepEqual(result.problems, [
    "openPicker has an empty unsupported reason",
    "reload has an empty unsupported reason",
  ]);
  assert.equal(result.unsupported.length, 2);
});

test("rejection on one operation leaves the other observable", async (t) => {
  await t.test("picker rejects before reload resolves", async () => {
    const { adapter, pickerDeferred, reloadDeferred } = makeControlledAdapter();
    const result = await checkReloadDuringPicker(adapter, {
      expectedOrder: "picker-first",
      expectedPicker: "rejected",
      expectedReload: "new-session-needed",
      onBothStarted: async () => {
        pickerDeferred.reject(new Error("picker refused"));
        await Promise.resolve();
        await Promise.resolve();
        reloadDeferred.resolve("new-session-needed");
      },
    });

    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.picker, {
      status: "rejected",
      error: "picker refused",
    });
    assert.deepEqual(result.reload, {
      status: "fulfilled",
      value: "new-session-needed",
    });
    assert.deepEqual(result.settlementOrder, ["picker", "reload"]);
  });

  await t.test("reload rejects before picker resolves", async () => {
    const { adapter, pickerDeferred, reloadDeferred } = makeControlledAdapter();
    const result = await checkReloadDuringPicker(adapter, {
      expectedOrder: "reload-first",
      expectedPicker: "link-shown",
      expectedReload: "rejected",
      onBothStarted: async () => {
        reloadDeferred.reject(new Error("reload refused"));
        await Promise.resolve();
        await Promise.resolve();
        pickerDeferred.resolve("link-shown");
      },
    });

    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.picker, {
      status: "fulfilled",
      value: "link-shown",
    });
    assert.deepEqual(result.reload, {
      status: "rejected",
      error: "reload refused",
    });
    assert.deepEqual(result.settlementOrder, ["reload", "picker"]);
  });

  await t.test(
    "synchronous throw on reload leaves picker observable",
    async () => {
      const { adapter, pickerDeferred } = makeControlledAdapter({
        reloadOverride: {
          supported: true,
          use: () => {
            throw new Error("sync reload failure");
          },
        },
      });

      const scenario = checkReloadDuringPicker(adapter, {
        expectedOrder: "reload-first",
        expectedPicker: "opened",
        expectedReload: "rejected",
      });
      pickerDeferred.resolve("opened");
      const result = await scenario;

      assert.deepEqual(result.problems, []);
      assert.deepEqual(result.picker, {
        status: "fulfilled",
        value: "opened",
      });
      assert.deepEqual(result.reload, {
        status: "rejected",
        error: "sync reload failure",
      });
      assert.deepEqual(result.settlementOrder, ["reload", "picker"]);
    },
  );

  await t.test(
    "default expectations report rejections as problems",
    async () => {
      const { adapter, pickerDeferred, reloadDeferred } =
        makeControlledAdapter();
      const result = await checkReloadDuringPicker(adapter, {
        onBothStarted: () => {
          pickerDeferred.reject(new Error("picker boom"));
          reloadDeferred.resolve("reloaded");
        },
      });

      assert.deepEqual(result.problems, ["openPicker threw an error"]);
      assert.deepEqual(result.picker, {
        status: "rejected",
        error: "picker boom",
      });
      assert.deepEqual(result.reload, {
        status: "fulfilled",
        value: "reloaded",
      });
    },
  );
});

test("reports completion order mismatch when expectedOrder is specified", async () => {
  const { adapter, pickerDeferred, reloadDeferred } = makeControlledAdapter();
  const result = await checkReloadDuringPicker(adapter, {
    expectedOrder: "picker-first",
    onBothStarted: async () => {
      reloadDeferred.resolve("reloaded");
      await Promise.resolve();
      await Promise.resolve();
      pickerDeferred.resolve("opened");
    },
  });

  assert.deepEqual(result.settlementOrder, ["reload", "picker"]);
  assert.deepEqual(result.problems, [
    "expected completion order picker then reload but observed reload then picker",
  ]);
});

test("paired sessions with reversed capabilities stay isolated", async () => {
  const pickerA = createDeferred();
  const reloadB = createDeferred();
  const calls = { pickerA: 0, reloadB: 0 };

  const sessionA = {
    label: "session-a",
    adapter: {
      agent: "antigravity",
      openPicker: {
        supported: true,
        use: () => {
          calls.pickerA++;
          return pickerA.promise;
        },
      },
      reload: unsupported("reload disabled for session-a"),
    },
  };
  const sessionB = {
    label: "session-b",
    adapter: {
      agent: "antigravity",
      openPicker: unsupported("picker disabled for session-b"),
      reload: {
        supported: true,
        use: () => {
          calls.reloadB++;
          return reloadB.promise;
        },
      },
    },
  };

  const scenario = checkPairedReloadDuringPicker([sessionA, sessionB], {
    sessions: [
      { expectedPicker: "link-shown", expectedReload: "unsupported" },
      { expectedPicker: "unsupported", expectedReload: "new-session-needed" },
    ],
  });

  pickerA.resolve("link-shown");
  reloadB.resolve("new-session-needed");

  const result = await scenario;
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.unsupported, [
    "session-a: reload unsupported (reload disabled for session-a)",
    "session-b: openPicker unsupported (picker disabled for session-b)",
  ]);
  assert.deepEqual(calls, { pickerA: 1, reloadB: 1 });
  assert.deepEqual(result.sessions[0].result.picker, {
    status: "fulfilled",
    value: "link-shown",
  });
  assert.deepEqual(result.sessions[0].result.reload, {
    status: "unsupported",
    reason: "reload disabled for session-a",
  });
  assert.deepEqual(result.sessions[1].result.picker, {
    status: "unsupported",
    reason: "picker disabled for session-b",
  });
  assert.deepEqual(result.sessions[1].result.reload, {
    status: "fulfilled",
    value: "new-session-needed",
  });
});

test("paired sessions catch shared mutable state across reversed capabilities", async () => {
  const shared = {
    lastOutcome: null,
  };

  const sessionA = {
    label: "session-a",
    adapter: {
      agent: "claude-code",
      openPicker: {
        supported: true,
        use: async () => {
          shared.lastOutcome = "opened";
          await Promise.resolve();
          return shared.lastOutcome;
        },
      },
      reload: unsupported("reload unsupported on session-a"),
    },
  };
  const sessionB = {
    label: "session-b",
    adapter: {
      agent: "claude-code",
      openPicker: unsupported("picker unsupported on session-b"),
      reload: {
        supported: true,
        use: async () => {
          shared.lastOutcome = "reloaded";
          await Promise.resolve();
          return shared.lastOutcome;
        },
      },
    },
  };

  const result = await checkPairedReloadDuringPicker([sessionA, sessionB], {
    sessions: [
      { expectedPicker: "opened", expectedReload: "unsupported" },
      { expectedPicker: "unsupported", expectedReload: "reloaded" },
    ],
  });

  assert.ok(
    result.problems.some((problem) =>
      problem.includes(
        "session-a: openPicker returned a reload outcome (reloaded) instead of a picker outcome",
      ),
    ),
  );
  assert.deepEqual(result.sessions[1].result.reload, {
    status: "fulfilled",
    value: "reloaded",
  });
});

test("paired sessions validate distinct labels and matching agents", async () => {
  const makeSession = (label, agent) => ({
    label,
    adapter: {
      agent,
      openPicker: unsupported("not available"),
      reload: unsupported("not available"),
    },
  });

  const result = await checkPairedReloadDuringPicker([
    makeSession("same-label", "claude-code"),
    makeSession("same-label", "codex"),
  ]);

  assert.ok(result.problems.includes("instances need distinct labels"));
  assert.ok(result.problems.includes("instances use different agents"));
});
