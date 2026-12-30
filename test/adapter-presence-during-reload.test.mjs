import assert from "node:assert/strict";
import test from "node:test";
import { personIsPresent } from "../packages/adapters/src/adapter-contract.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

const unsupported = (reason) => ({ supported: false, reason });

function makeAdapter(
  session,
  { presence = [], presenceSupported = true } = {},
) {
  const calls = [];
  const reloadResult = deferred();
  let presenceIndex = 0;
  const adapter = {
    agent: "claude-code",
    openPicker: unsupported("not used in this fixture"),
    contextSize: unsupported("not used in this fixture"),
    rounds: unsupported("not used in this fixture"),
    pinning: unsupported("not used in this fixture"),
    reload: {
      supported: true,
      use() {
        calls.push(`${session}:reload`);
        return reloadResult.promise;
      },
    },
    presence: presenceSupported
      ? {
          supported: true,
          use() {
            calls.push(`${session}:presence:${presenceIndex}`);
            const observation = presence[presenceIndex++];
            assert.ok(observation, `unexpected presence call for ${session}`);
            return observation.promise;
          },
        }
      : unsupported("presence is unavailable in this fixture"),
  };
  return { adapter, calls, reloadResult };
}

const cases = [
  {
    name: "present to absent",
    observations: ["present", "absent"],
    expected: [true, false],
  },
  {
    name: "unknown to present",
    observations: ["unknown", "present"],
    expected: [false, true],
  },
  {
    name: "unsupported presence",
    presenceSupported: false,
    observations: [],
    expected: [false],
  },
  {
    name: "rejected observation",
    observations: [new Error("presence failed")],
    expected: [false],
  },
];

for (const reloadOutcome of ["reloaded", "new-session-needed"]) {
  for (const scenario of cases) {
    test(`${scenario.name} remains independent while reload returns ${reloadOutcome}`, async () => {
      const observationGates = scenario.observations.map(() => deferred());
      const first = makeAdapter("first", {
        presence: observationGates,
        presenceSupported: scenario.presenceSupported ?? true,
      });
      const secondObservation = deferred();
      const second = makeAdapter("second", { presence: [secondObservation] });

      const firstReload = first.adapter.reload.use();
      let firstReloadSettled = false;
      void firstReload.then(() => {
        firstReloadSettled = true;
      });
      assert.deepEqual(first.calls, ["first:reload"]);
      const firstChecks = scenario.expected.map(() =>
        personIsPresent(first.adapter),
      );

      // A separate session can observe presence and reload while the first
      // session's reload promise is still pending.
      const secondReload = second.adapter.reload.use();
      const secondCheck = personIsPresent(second.adapter);
      assert.deepEqual(first.calls, [
        "first:reload",
        ...scenario.observations.map((_, index) => `first:presence:${index}`),
      ]);
      assert.deepEqual(second.calls, ["second:reload", "second:presence:0"]);

      for (let index = 0; index < observationGates.length; index++) {
        const observation = scenario.observations[index];
        if (observation instanceof Error) {
          observationGates[index].reject(observation);
        } else {
          observationGates[index].resolve(observation);
        }
        assert.equal(await firstChecks[index], scenario.expected[index]);
        assert.equal(firstReloadSettled, false);
      }

      secondObservation.resolve("present");
      assert.equal(await secondCheck, true);
      second.reloadResult.resolve("new-session-needed");
      assert.equal(await secondReload, "new-session-needed");
      assert.deepEqual(second.calls, ["second:reload", "second:presence:0"]);

      first.reloadResult.resolve(reloadOutcome);
      assert.equal(await firstReload, reloadOutcome);
      assert.deepEqual(first.calls, [
        "first:reload",
        ...scenario.observations.map((_, index) => `first:presence:${index}`),
      ]);
      assert.deepEqual(second.calls, ["second:reload", "second:presence:0"]);
    });
  }
}
