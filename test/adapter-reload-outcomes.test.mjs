import assert from "node:assert/strict";
import test from "node:test";
import { checkAdapter } from "../packages/adapters/src/adapter-test-kit.ts";

const unsupported = (reason) => ({ supported: false, reason });

function makeFixture({ openPicker, reload } = {}) {
  const calls = { openPicker: [], reload: 0 };
  const adapter = {
    agent: "claude-code",
    openPicker: {
      supported: true,
      use: async (url) => {
        calls.openPicker.push(url);
        return openPicker();
      },
    },
    contextSize: unsupported("context size is unavailable in this fixture"),
    rounds: unsupported("round events are unavailable in this fixture"),
    pinning: unsupported("pinning is unavailable in this fixture"),
    reload: {
      supported: true,
      use: async () => {
        calls.reload++;
        return reload();
      },
    },
    presence: unsupported("presence is unavailable in this fixture"),
  };
  return { adapter, calls };
}

test("accepts both picker and reload outcomes", async (t) => {
  for (const pickerResult of ["opened", "link-shown"]) {
    for (const reloadResult of ["reloaded", "new-session-needed"]) {
      await t.test(`${pickerResult} and ${reloadResult}`, async () => {
        const { adapter, calls } = makeFixture({
          openPicker: () => pickerResult,
          reload: () => reloadResult,
        });

        assert.deepEqual(await checkAdapter(adapter), []);
        assert.deepEqual(calls.openPicker, ["http://127.0.0.1:1/"]);
        assert.equal(calls.reload, 1);
      });
    }
  }
});

test("unsupported picker and reload keep their reasons and are not called", async () => {
  const { adapter, calls } = makeFixture();
  adapter.openPicker = unsupported("opening a page is unavailable");
  adapter.reload = unsupported("reload needs a new session here");

  assert.deepEqual(await checkAdapter(adapter), []);
  assert.equal(adapter.openPicker.reason, "opening a page is unavailable");
  assert.equal(adapter.reload.reason, "reload needs a new session here");
  assert.deepEqual(calls, { openPicker: [], reload: 0 });
});

test("reports unexpected picker and reload results against their capabilities", async () => {
  const { adapter, calls } = makeFixture({
    openPicker: () => "queued",
    reload: () => "unchanged",
  });

  assert.deepEqual(await checkAdapter(adapter), [
    "openPicker returned an invalid result",
    "reload returned an invalid result",
  ]);
  assert.deepEqual(calls.openPicker, ["http://127.0.0.1:1/"]);
  assert.equal(calls.reload, 1);
});

test("reports rejected picker and reload promises independently", async () => {
  const { adapter, calls } = makeFixture({
    openPicker: () => Promise.reject(new Error("picker failed")),
    reload: () => Promise.reject(new Error("reload failed")),
  });

  assert.deepEqual(await checkAdapter(adapter), [
    "openPicker threw an error",
    "reload threw an error",
  ]);
  assert.deepEqual(calls.openPicker, ["http://127.0.0.1:1/"]);
  assert.equal(calls.reload, 1);
});

test("a recovered reload passes on the same fixture and preserves picker outcome", async () => {
  let pickerResult = "link-shown";
  let reloadResult = "broken";
  const { adapter, calls } = makeFixture({
    openPicker: () => pickerResult,
    reload: () => reloadResult,
  });

  assert.deepEqual(await checkAdapter(adapter), [
    "reload returned an invalid result",
  ]);
  assert.deepEqual(calls.openPicker, ["http://127.0.0.1:1/"]);
  assert.equal(calls.reload, 1);

  reloadResult = "reloaded";
  assert.deepEqual(await checkAdapter(adapter), []);
  assert.deepEqual(calls.openPicker, [
    "http://127.0.0.1:1/",
    "http://127.0.0.1:1/",
  ]);
  assert.equal(calls.reload, 2);
  assert.equal(pickerResult, "link-shown");
});
