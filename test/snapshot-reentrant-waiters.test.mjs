import test from "node:test";
import assert from "node:assert/strict";
import { createCoalescedSnapshotReader } from "../packages/core/src/folder-snapshot-coalescing.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function snapshot(identity, byte = 1) {
  return {
    ...identity,
    complete: true,
    git: { commit: "synthetic", trees: {} },
    entries: [
      {
        path: "SKILL.md",
        kind: "file",
        executable: false,
        bytes: new Uint8Array([byte]),
      },
    ],
  };
}

const base = {
  repository: "example-org/sample-skills",
  folder: "skills/Alpha",
  commit: "a".repeat(40),
};

test("reserves the pin before reader entry and preserves independent waiters", async (t) => {
  await t.test(
    "reentrant alias joins while folder case and commit stay distinct",
    async () => {
      const firstRead = deferred();
      let calls = 0;
      let reentrant;
      const reader = createCoalescedSnapshotReader((identity) => {
        calls += 1;
        if (
          identity.commit === base.commit &&
          identity.folder === base.folder
        ) {
          if (calls === 1) {
            reentrant = reader({
              ...base,
              repository: "github.com/Example-Org/Sample-Skills",
              commit: base.commit.toUpperCase(),
            });
          }
          return firstRead.promise;
        }
        return Promise.resolve(snapshot(identity, calls));
      });

      const first = reader(base);
      const differentFolder = reader({ ...base, folder: "skills/alpha" });
      const differentCommit = reader({ ...base, commit: "b".repeat(40) });
      assert.equal(calls, 3);
      assert.ok(reentrant);

      const folderResult = await differentFolder;
      const commitResult = await differentCommit;
      assert.equal(folderResult.folder, "skills/alpha");
      assert.equal(commitResult.commit, "b".repeat(40));

      firstRead.resolve(snapshot(base));
      const [firstResult, reentrantResult] = await Promise.all([
        first,
        reentrant,
      ]);
      assert.deepEqual(firstResult, reentrantResult);
      assert.notEqual(
        firstResult.entries[0].bytes.buffer,
        reentrantResult.entries[0].bytes.buffer,
      );
      firstResult.entries[0].bytes[0] = 99;
      assert.equal(reentrantResult.entries[0].bytes[0], 1);
    },
  );

  await t.test(
    "synchronous reader failure is removed and can retry",
    async () => {
      const failure = new Error("synthetic synchronous failure");
      let calls = 0;
      const reader = createCoalescedSnapshotReader((identity) => {
        calls += 1;
        if (calls === 1) throw failure;
        return Promise.resolve(snapshot(identity));
      });
      await assert.rejects(reader(base), (error) => error === failure);
      assert.deepEqual(await reader(base), snapshot(base));
      assert.equal(calls, 2);
    },
  );

  await t.test(
    "cancelling one reentrant waiter leaves the shared read alive",
    async () => {
      const gate = deferred();
      let calls = 0;
      let departing;
      const controller = new AbortController();
      const reader = createCoalescedSnapshotReader((identity) => {
        calls += 1;
        if (calls === 1) {
          departing = reader(identity, { signal: controller.signal });
        }
        return gate.promise;
      });
      const survivor = reader(base);
      controller.abort(new Error("synthetic waiter cancellation"));
      await assert.rejects(departing, /synthetic waiter cancellation/);
      const late = reader(base);
      assert.equal(calls, 1);

      gate.resolve(snapshot(base));
      const [survivorResult, lateResult] = await Promise.all([survivor, late]);
      assert.deepEqual(survivorResult, lateResult);
      assert.notEqual(
        survivorResult.entries[0].bytes.buffer,
        lateResult.entries[0].bytes.buffer,
      );
    },
  );
});
