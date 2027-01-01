import assert from "node:assert/strict";
import {
  link,
  lstat,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { nodeEventFiles } from "../packages/core/src/session-events.ts";

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "event-lock-")));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const path = join(root, "events.jsonl");
  const lock = `${path}.lock`;
  return { root, path, lock, gate: `${lock}.recovery` };
}

function errno(code) {
  return Object.assign(new Error(code), { code });
}

async function expectSetupFailure(t, files, path, failure) {
  const action = t.mock.fn();
  await assert.rejects(
    files.withLock(path, action),
    (error) => error === failure,
  );
  assert.equal(action.mock.callCount(), 0);
}

for (const code of ["EPERM", "EBUSY", "EACCES"]) {
  test(`Windows retries ${code} on each pending open without repeating publication`, async (t) => {
    const { root, path, gate, lock } = await fixture(t);
    const opens = [];
    const published = [];
    const files = nodeEventFiles(
      async (file, flags, mode) => {
        assert.equal(flags, "wx");
        opens.push(file);
        if (opens.length <= 2) throw errno(code);
        return open(file, flags, mode);
      },
      "win32",
      undefined,
      {
        async link(from, to) {
          assert.deepEqual(opens, [from, from, from]);
          opens.length = 0;
          published.push(to);
          await link(from, to);
        },
      },
    );
    const action = t.mock.fn(async () => readdir(root));
    assert.deepEqual(await files.withLock(path, action), [basename(lock)]);
    assert.equal(action.mock.callCount(), 1);
    assert.deepEqual(published, [gate, lock]);
    assert.deepEqual(await readdir(root), []);
  });
}

for (const stage of ["gate", "primary"]) {
  test(`Windows surfaces lasting EPERM opening the ${stage} within one second`, async (t) => {
    const { root, path } = await fixture(t);
    const denial = errno("EPERM");
    let opens = 0;
    const files = nodeEventFiles(async (...args) => {
      opens++;
      if (stage === "primary" && opens === 1) return open(...args);
      throw denial;
    }, "win32");
    const start = performance.now();
    await expectSetupFailure(t, files, path, denial);
    assert.ok(performance.now() - start < 1000);
    // One attempt and 20 retries, plus the successful gate open for the primary.
    assert.equal(opens, stage === "primary" ? 22 : 21);
    assert.deepEqual(await readdir(root), []);
  });
}

test("macOS reports a denied pending open on the first attempt", async (t) => {
  const { root, path } = await fixture(t);
  const denial = errno("EPERM");
  const deniedOpen = t.mock.fn(async () => {
    throw denial;
  });
  const files = nodeEventFiles(deniedOpen, "darwin");
  await expectSetupFailure(t, files, path, denial);
  assert.equal(deniedOpen.mock.callCount(), 1);
  assert.deepEqual(await readdir(root), []);
});

// The Linux adapter uses symlinks, which can require privileges on Windows.
const platforms =
  process.platform === "win32"
    ? ["win32", "darwin"]
    : ["win32", "darwin", "linux"];
for (const platform of platforms) {
  test(`${platform} rolls back the primary on gate release failure and a later contender can enter`, async (t) => {
    const { root, path, lock, gate } = await fixture(t);
    const denial = errno("EPERM");
    let attempts = 0;
    const files = nodeEventFiles(open, platform, undefined, {
      async unlink(file) {
        if (file === gate) {
          attempts++;
          await lstat(lock);
          throw denial;
        }
        await unlink(file);
      },
    });
    await expectSetupFailure(t, files, path, denial);
    assert.equal(attempts, platform === "win32" ? 21 : 1);
    assert.deepEqual(await readdir(root), [basename(gate)]);

    // Simulate recovery of the gate whose deletion was denied.
    await unlink(gate);
    const contender = nodeEventFiles(open, platform);
    const action = t.mock.fn(async () => "entered");
    assert.equal(await contender.withLock(path, action), "entered");
    assert.equal(action.mock.callCount(), 1);
    assert.deepEqual(await readdir(root), []);
  });
}

test("gate release failure leaves a replacement primary owner alone", async (t) => {
  const { path, lock, gate } = await fixture(t);
  const replacement = `${process.pid}:replacement`;
  const failure = errno("EIO");
  const files = nodeEventFiles(open, "win32", undefined, {
    async unlink(file) {
      if (file === gate) {
        await unlink(lock);
        await writeFile(lock, replacement, { flag: "wx" });
        throw failure;
      }
      await unlink(file);
    },
  });
  await expectSetupFailure(t, files, path, failure);
  assert.equal(await readFile(lock, "utf8"), replacement);
});

for (const step of ["gate", "pending file"]) {
  test(`a failed primary rollback preserves the error removing the ${step}`, async (t) => {
    const { path, lock, gate } = await fixture(t);
    const failure = errno("EIO");
    let rollbacks = 0;
    let pending;
    const files = nodeEventFiles(open, "win32", undefined, {
      async link(from, to) {
        if (to === lock) pending = from;
        await link(from, to);
      },
      async unlink(file) {
        if (file === (step === "gate" ? gate : pending)) throw failure;
        if (file === lock) {
          rollbacks++;
          throw errno("EROFS");
        }
        await unlink(file);
      },
    });
    await expectSetupFailure(t, files, path, failure);
    assert.equal(rollbacks, 1);
  });
}

test("a gate cleanup error does not mask a failed primary open", async (t) => {
  const { path, gate } = await fixture(t);
  const failure = errno("EIO");
  let opens = 0;
  const files = nodeEventFiles(
    async (...args) => {
      if (++opens === 1) return open(...args);
      throw failure;
    },
    "win32",
    undefined,
    {
      async unlink(file) {
        if (file === gate) throw errno("EROFS");
        await unlink(file);
      },
    },
  );
  await expectSetupFailure(t, files, path, failure);
  assert.equal(opens, 2);
});
