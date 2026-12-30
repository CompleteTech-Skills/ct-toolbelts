import assert from "node:assert/strict";
import test from "node:test";
import {
  checkPresenceDuringPickerOpen,
  createDeferred,
} from "../packages/adapters/src/picker-presence-contract.ts";

const unsupported = { supported: false, reason: "presence is unavailable" };

function makeAdapter({ open, presence }) {
  return {
    agent: "claude-code",
    openPicker: { supported: true, use: open },
    contextSize: unsupported,
    rounds: unsupported,
    pinning: unsupported,
    reload: unsupported,
    presence,
  };
}

test("a successful open does not replace current presence observations", async () => {
  const completion = createDeferred();
  const observed = ["absent", "present"];
  let calls = 0;
  const adapter = makeAdapter({
    open: () => completion.promise,
    presence: {
      supported: true,
      async use() {
        return observed[calls++];
      },
    },
  });

  const checking = checkPresenceDuringPickerOpen(
    adapter,
    "http://127.0.0.1:1/",
  );
  assert.equal(calls, 1);
  completion.resolve("opened");
  const result = await checking;

  assert.deepEqual(result, {
    open: { status: "opened" },
    whileOpening: { status: "observed", presence: "absent" },
    afterOpen: { status: "observed", presence: "present" },
  });
  assert.equal(calls, 2);
});

test("unsupported presence stays distinct from an absent person", async () => {
  const completion = createDeferred();
  const adapter = makeAdapter({
    open: () => completion.promise,
    presence: unsupported,
  });
  const checking = checkPresenceDuringPickerOpen(
    adapter,
    "http://127.0.0.1:2/",
  );
  completion.resolve("link-shown");

  assert.deepEqual(await checking, {
    open: { status: "link-shown" },
    whileOpening: { status: "unsupported", reason: "presence is unavailable" },
    afterOpen: { status: "unsupported", reason: "presence is unavailable" },
  });
});

test("presence remains usable after a failed picker open", async () => {
  let calls = 0;
  const adapter = makeAdapter({
    open: async () => {
      throw new Error("synthetic open failure");
    },
    presence: {
      supported: true,
      async use() {
        calls += 1;
        return calls === 1 ? "unknown" : "present";
      },
    },
  });

  assert.deepEqual(
    await checkPresenceDuringPickerOpen(adapter, "http://127.0.0.1:3/"),
    {
      open: { status: "rejected", error: "synthetic open failure" },
      whileOpening: { status: "observed", presence: "unknown" },
      afterOpen: { status: "observed", presence: "present" },
    },
  );
  assert.equal(calls, 2);
});

test("interleaved sessions keep opposite presence observations isolated", async () => {
  const leftOpen = createDeferred();
  const rightOpen = createDeferred();
  let leftCalls = 0;
  let rightCalls = 0;
  const left = makeAdapter({
    open: () => leftOpen.promise,
    presence: {
      supported: true,
      async use() {
        return leftCalls++ === 0 ? "present" : "absent";
      },
    },
  });
  const right = makeAdapter({
    open: () => rightOpen.promise,
    presence: {
      supported: true,
      async use() {
        return rightCalls++ === 0 ? "absent" : "present";
      },
    },
  });

  const leftChecking = checkPresenceDuringPickerOpen(
    left,
    "http://127.0.0.1:4/",
  );
  const rightChecking = checkPresenceDuringPickerOpen(
    right,
    "http://127.0.0.1:5/",
  );
  rightOpen.resolve("link-shown");
  leftOpen.resolve("opened");
  const [leftResult, rightResult] = await Promise.all([
    leftChecking,
    rightChecking,
  ]);

  assert.deepEqual(leftResult, {
    open: { status: "opened" },
    whileOpening: { status: "observed", presence: "present" },
    afterOpen: { status: "observed", presence: "absent" },
  });
  assert.deepEqual(rightResult, {
    open: { status: "link-shown" },
    whileOpening: { status: "observed", presence: "absent" },
    afterOpen: { status: "observed", presence: "present" },
  });
});
