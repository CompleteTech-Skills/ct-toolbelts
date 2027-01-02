import assert from "node:assert/strict";
import test from "node:test";
import { pinBelt } from "../packages/adapters/src/adapter-contract.ts";

const unsupported = { supported: false, reason: "not available in this agent" };

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFakePinning({
  label,
  select,
  deliver,
  deliveries = [],
  selectCalls = [],
} = {}) {
  const implementation = {
    label,
    async select(pin) {
      selectCalls.push({ label: this.label, pin: { ...pin } });
      if (select) return select.call(this, pin);
      return { by: "server" };
    },
    async deliver(pin, destination) {
      if (deliver) {
        await deliver.call(this, pin, destination);
        return;
      }
      deliveries.push({
        label: this.label,
        pin: { ...pin },
        destination: { ...destination },
      });
    },
  };
  return {
    support: { supported: true, use: implementation },
    implementation,
    deliveries,
    selectCalls,
  };
}

function makeFakeAdapter(agent, pinning) {
  return {
    agent,
    openPicker: unsupported,
    contextSize: unsupported,
    rounds: unsupported,
    pinning,
    reload: unsupported,
    presence: unsupported,
  };
}

test("replacing pinning support during selection refuses the earlier pin without delivery", async () => {
  const gate = createDeferred();
  const oldDeliveries = [];
  const newDeliveries = [];
  const oldPinning = makeFakePinning({
    label: "old",
    deliveries: oldDeliveries,
    select: async () => gate.promise,
  });
  const newPinning = makeFakePinning({
    label: "new",
    deliveries: newDeliveries,
  });
  const adapter = makeFakeAdapter("claude-code", oldPinning.support);

  const pending = pinBelt(adapter, {
    belt: "team/belt-a",
    agent: "claude-code",
    project: "/work/project-a",
  });

  adapter.pinning = newPinning.support;
  gate.resolve({ by: "server" });

  assert.deepEqual(await pending, {
    by: "unavailable",
    reason: "pinning-changed",
  });
  assert.equal(oldDeliveries.length, 0);
  assert.equal(newDeliveries.length, 0);

  const retryPin = {
    belt: "team/belt-a",
    agent: "claude-code",
    project: "/work/project-a",
  };
  assert.deepEqual(await pinBelt(adapter, retryPin), { by: "server" });
  assert.equal(oldDeliveries.length, 0);
  assert.deepEqual(newDeliveries, [
    {
      label: "new",
      pin: retryPin,
      destination: { by: "server" },
    },
  ]);
});

test("replacing select or deliver method on the same implementation blocks delivery", async (t) => {
  for (const methodName of ["select", "deliver"]) {
    await t.test(`replace ${methodName} while pending`, async () => {
      const gate = createDeferred();
      const deliveries = [];
      const replacementDeliveries = [];
      const pinning = makeFakePinning({
        label: "initial",
        deliveries,
        select: async () => gate.promise,
      });
      const adapter = makeFakeAdapter("codex", pinning.support);

      const pending = pinBelt(adapter, {
        belt: "team/belt-b",
        agent: "codex",
        project: "/work/project-b",
      });

      if (methodName === "select") {
        pinning.implementation.select = async () => ({ by: "server" });
      } else {
        pinning.implementation.deliver = async (pin, destination) => {
          replacementDeliveries.push({
            pin: { ...pin },
            destination: { ...destination },
          });
        };
      }

      gate.resolve({ by: "server" });

      assert.deepEqual(await pending, {
        by: "unavailable",
        reason: "pinning-changed",
      });
      assert.equal(deliveries.length, 0);
      assert.equal(replacementDeliveries.length, 0);
    });
  }
});

test("withdrawing pinning support during selection returns unavailable reason before delivery", async () => {
  const gate = createDeferred();
  const deliveries = [];
  const pinning = makeFakePinning({
    label: "initial",
    deliveries,
    select: async () => gate.promise,
  });
  const adapter = makeFakeAdapter("claude-code", pinning.support);

  const pending = pinBelt(adapter, {
    belt: "team/belt-c",
    agent: "claude-code",
    project: null,
  });

  adapter.pinning = { supported: false, reason: "pinning-withdrawn" };
  gate.resolve({ by: "server" });

  assert.deepEqual(await pending, {
    by: "unavailable",
    reason: "pinning-withdrawn",
  });
  assert.equal(deliveries.length, 0);

  // Retry while still withdrawn stays unavailable.
  assert.deepEqual(
    await pinBelt(adapter, {
      belt: "team/belt-c",
      agent: "claude-code",
      project: null,
    }),
    { by: "unavailable", reason: "pinning-withdrawn" },
  );
  assert.equal(deliveries.length, 0);

  // Restoring support allows a clean retry using the restored capability.
  const restoredDeliveries = [];
  const restored = makeFakePinning({
    label: "restored",
    deliveries: restoredDeliveries,
  });
  adapter.pinning = restored.support;

  assert.deepEqual(
    await pinBelt(adapter, {
      belt: "team/belt-c",
      agent: "claude-code",
      project: null,
    }),
    { by: "server" },
  );
  assert.equal(deliveries.length, 0);
  assert.deepEqual(restoredDeliveries, [
    {
      label: "restored",
      pin: { belt: "team/belt-c", agent: "claude-code", project: null },
      destination: { by: "server" },
    },
  ]);
});

test("switching declared agent during selection refuses delivery with agent-mismatch", async () => {
  const gate = createDeferred();
  const deliveries = [];
  const pinning = makeFakePinning({
    label: "initial",
    deliveries,
    select: async () => gate.promise,
  });
  const adapter = makeFakeAdapter("claude-code", pinning.support);

  const pending = pinBelt(adapter, {
    belt: "team/belt-d",
    agent: "claude-code",
    project: "/work/project-d",
  });

  adapter.agent = "codex";
  gate.resolve({ by: "server" });

  assert.deepEqual(await pending, {
    by: "unavailable",
    reason: "agent-mismatch",
  });
  assert.equal(deliveries.length, 0);

  // Retry with the new declared agent succeeds on current support.
  assert.deepEqual(
    await pinBelt(adapter, {
      belt: "team/belt-d",
      agent: "codex",
      project: "/work/project-d",
    }),
    { by: "server" },
  );
  assert.deepEqual(deliveries, [
    {
      label: "initial",
      pin: {
        belt: "team/belt-d",
        agent: "codex",
        project: "/work/project-d",
      },
      destination: { by: "server" },
    },
  ]);
});

test("reverse-order resolution across turnover keeps unaffected adapter working and blocks stale pins", async () => {
  const gates = [createDeferred(), createDeferred(), createDeferred()];
  const oldDeliveries = [];
  const replacementDeliveries = [];
  const unaffectedDeliveries = [];

  const oldPinning = makeFakePinning({
    label: "old",
    deliveries: oldDeliveries,
    select: async () => gates[0].promise,
  });
  const replacementPinning = makeFakePinning({
    label: "replacement",
    deliveries: replacementDeliveries,
    select: async () => gates[1].promise,
  });
  const unaffectedPinning = makeFakePinning({
    label: "unaffected",
    deliveries: unaffectedDeliveries,
    select: async () => gates[2].promise,
  });

  const turningAdapter = makeFakeAdapter("claude-code", oldPinning.support);
  const unaffectedAdapter = makeFakeAdapter("codex", unaffectedPinning.support);

  const firstCall = pinBelt(turningAdapter, {
    belt: "team/old-belt",
    agent: "claude-code",
    project: "/work/old",
  });

  turningAdapter.pinning = replacementPinning.support;

  const secondCall = pinBelt(turningAdapter, {
    belt: "team/new-belt",
    agent: "claude-code",
    project: "/work/new",
  });

  const thirdCall = pinBelt(unaffectedAdapter, {
    belt: "team/codex-belt",
    agent: "codex",
    project: "/work/codex",
  });

  // Resolve in reverse order: unaffected -> replacement -> stale old.
  gates[2].resolve({ by: "server" });
  const thirdResult = await thirdCall;

  gates[1].resolve({ by: "server" });
  const secondResult = await secondCall;

  gates[0].resolve({ by: "server" });
  const firstResult = await firstCall;

  assert.deepEqual(thirdResult, { by: "server" });
  assert.deepEqual(secondResult, { by: "server" });
  assert.deepEqual(firstResult, {
    by: "unavailable",
    reason: "pinning-changed",
  });

  assert.equal(oldDeliveries.length, 0);
  assert.deepEqual(replacementDeliveries, [
    {
      label: "replacement",
      pin: {
        belt: "team/new-belt",
        agent: "claude-code",
        project: "/work/new",
      },
      destination: { by: "server" },
    },
  ]);
  assert.deepEqual(unaffectedDeliveries, [
    {
      label: "unaffected",
      pin: {
        belt: "team/codex-belt",
        agent: "codex",
        project: "/work/codex",
      },
      destination: { by: "server" },
    },
  ]);
});

test("selection and delivery stay bound to the same implementation object and preserve checks", async () => {
  const seenLabels = [];
  const pinning = makeFakePinning({
    label: "bound-impl",
    async select() {
      seenLabels.push(`select:${this.label}`);
      return { by: "server" };
    },
    async deliver() {
      seenLabels.push(`deliver:${this.label}`);
    },
  });
  const adapter = makeFakeAdapter("antigravity", pinning.support);

  assert.deepEqual(
    await pinBelt(adapter, {
      belt: "team/bound",
      agent: "antigravity",
      project: "/work/bound",
    }),
    { by: "server" },
  );
  assert.deepEqual(seenLabels, ["select:bound-impl", "deliver:bound-impl"]);

  // Existing mismatch check still runs before selection.
  assert.deepEqual(
    await pinBelt(adapter, {
      belt: "team/bound",
      agent: "pi",
      project: "/work/bound",
    }),
    { by: "unavailable", reason: "agent-mismatch" },
  );

  // Existing unverified folder check still refuses delivery.
  let folderDeliveries = 0;
  const folderPinning = makeFakePinning({
    label: "folder-impl",
    select: async () => ({
      by: "agent-folder",
      folder: "/work/.agents/skills",
    }),
    deliver: async () => {
      folderDeliveries += 1;
    },
  });
  const folderAdapter = makeFakeAdapter("antigravity", folderPinning.support);
  assert.deepEqual(
    await pinBelt(folderAdapter, {
      belt: "team/folder",
      agent: "antigravity",
      project: "/work/folder",
    }),
    { by: "unavailable", reason: "unverified-destination" },
  );
  assert.equal(folderDeliveries, 0);
});

test("delivery mutation and rejection do not corrupt caller result or subsequent retry", async () => {
  const deliveries = [];
  let attempt = 0;
  const pinning = makeFakePinning({
    label: "mutating-impl",
    deliver: async (pin, destination) => {
      attempt += 1;
      deliveries.push({ pin: { ...pin }, destination: { ...destination } });
      if (attempt === 1) {
        pin.belt = "mutated/belt";
        pin.agent = "pi";
        pin.project = "/mutated";
        destination.by = "agent-folder";
        destination.folder = "/mutated/folder";
        return;
      }
      if (attempt === 2) {
        throw new Error("delivery failed");
      }
    },
  });
  const adapter = makeFakeAdapter("claude-code", pinning.support);
  const request = {
    belt: "team/stable",
    agent: "claude-code",
    project: "/work/stable",
  };

  // Mutating delivered pin and destination cannot affect returned result or caller input.
  assert.deepEqual(await pinBelt(adapter, request), { by: "server" });
  assert.deepEqual(request, {
    belt: "team/stable",
    agent: "claude-code",
    project: "/work/stable",
  });

  // Rejection propagates cleanly.
  await assert.rejects(pinBelt(adapter, request), /delivery failed/);

  // Clean retry succeeds.
  assert.deepEqual(await pinBelt(adapter, request), { by: "server" });
  assert.equal(deliveries.length, 3);
  assert.deepEqual(deliveries[2], {
    pin: request,
    destination: { by: "server" },
  });
});
