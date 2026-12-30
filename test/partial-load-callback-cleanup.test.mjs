import test from "node:test";
import assert from "node:assert/strict";
import { loadBelt } from "../packages/server/src/belt-load.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const skill = (name) => ({
  kind: "skill",
  name,
  repo: "owner/repo",
  path: `skills/${name}`,
  commit: "a".repeat(40),
});

const tool = (server) => ({
  kind: "tool",
  server,
  package: `@scope/${server}`,
  tools: [{ name: "run", fingerprint: "b".repeat(64) }],
});

const warning = describeScore(
  { display: "80", level: "strong-warning" },
  { estimate: false, personPresent: true },
);

const goodScore = describeScore(
  { display: "10", level: "good" },
  { estimate: false, personPresent: true },
);

const failure = { label: "partial", status: "failed", reason: "fixture" };

const cases = [
  {
    name: "keepRest throws",
    callback: "keepRest",
    fail: (error) => {
      throw error;
    },
  },
  {
    name: "score rejects",
    callback: "score",
    fail: (error) => Promise.reject(error),
  },
  {
    name: "confirmScore throws",
    callback: "confirmScore",
    fail: (error) => {
      throw error;
    },
  },
];

for (const scenario of cases) {
  test(`${scenario.name} releases a partial preparation and permits a clean retry`, async () => {
    const items = [skill("first"), tool("middle"), skill("last")];
    const releaseLog = [];
    const preparedByAttempt = [[], []];
    const callbackError = new Error(`${scenario.callback} callback failed`);
    let attempt = 0;

    const deps = {
      async prepare(item) {
        const currentAttempt = attempt;
        const label = item.kind === "skill" ? item.name : item.server;
        const record = {
          kind: "skill",
          name: `${currentAttempt}:${label}`,
          shown: `inert ${currentAttempt}:${label}`,
        };
        const prepared = {
          ready: [record],
          failed: currentAttempt === 0 && label === "middle" ? [failure] : [],
          async release() {
            releaseLog.push(`${currentAttempt}:${label}`);
            if (currentAttempt === 0 && label === "middle") {
              throw new Error("fixture release failure");
            }
          },
        };
        preparedByAttempt[currentAttempt].push(prepared);
        return prepared;
      },
      async keepRest() {
        if (scenario.callback === "keepRest" && attempt === 0) {
          return scenario.fail(callbackError);
        }
        return true;
      },
      async score() {
        if (scenario.callback === "score" && attempt === 0) {
          return scenario.fail(callbackError);
        }
        return attempt === 0 ? warning : goodScore;
      },
      async confirmScore() {
        if (scenario.callback === "confirmScore" && attempt === 0) {
          return scenario.fail(callbackError);
        }
        return true;
      },
    };

    if (scenario.callback === "confirmScore") {
      deps.keepRest = async () => true;
      deps.score = async () => warning;
    }

    let failedResult;
    await assert.rejects(
      loadBelt(items, deps).then((result) => {
        failedResult = result;
        return result;
      }),
      (error) => error === callbackError,
    );
    assert.deepEqual(releaseLog, ["0:last", "0:middle", "0:first"]);
    assert.equal(new Set(releaseLog).size, 3);
    assert.equal(failedResult, undefined);
    assert.equal(preparedByAttempt[0].length, 3);

    attempt = 1;
    const retry = await loadBelt(items, {
      ...deps,
      async score() {
        return goodScore;
      },
    });
    assert.equal(retry.status, "loaded");
    assert.deepEqual(releaseLog, ["0:last", "0:middle", "0:first"]);
    assert.equal(preparedByAttempt[1].length, 3);
    assert.ok(retry.items.every((record) => record.name.startsWith("1:")));
    assert.ok(
      retry.items.every(
        (record) =>
          !preparedByAttempt[0].some(
            (prepared) => prepared.ready[0] === record,
          ),
      ),
    );
  });
}
