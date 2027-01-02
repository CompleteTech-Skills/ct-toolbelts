import assert from "node:assert/strict";
import {
  link,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  unlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { nodeEventFiles } from "../packages/core/src/session-events.ts";

const WINDOWS_TRANSIENT_CODES = ["EPERM", "EBUSY", "EACCES"];
const DEFAULT_TRANSIENT_ATTEMPTS = 21; // 1 initial attempt + 20 retries

function errno(code, message = code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function withTempDir(run) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "event-lock-recovery-gate-")),
  );
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function createLockHarness({
  platform,
  onLink,
  onOpen,
  onReadFile,
  onUnlink,
  onRename,
}) {
  const ops = [];
  const files = nodeEventFiles(
    async (filePath, flags, mode) => {
      ops.push({ op: "open", path: filePath, flags, mode });
      if (onOpen) await onOpen(filePath, flags, mode);
      return open(filePath, flags, mode);
    },
    platform,
    async (from, to) => {
      ops.push({ op: "rename", from, to });
      if (onRename) await onRename(from, to);
      return rename(from, to);
    },
    {
      link: async (from, to) => {
        ops.push({ op: "link", from, to });
        if (onLink) await onLink(from, to);
        return link(from, to);
      },
      readFile: async (filePath, encoding) => {
        ops.push({ op: "readFile", path: filePath });
        if (onReadFile) await onReadFile(filePath, encoding);
        return readFile(filePath, encoding);
      },
      unlink: async (filePath) => {
        ops.push({ op: "unlink", path: filePath });
        if (onUnlink) await onUnlink(filePath);
        return unlink(filePath);
      },
    },
  );
  return { files, ops };
}

function isPendingFile(filePath) {
  return basename(filePath).endsWith(".tmp");
}

function pendingUnlinksFor(ops, pendingPath) {
  return ops.filter(
    (entry) => entry.op === "unlink" && entry.path === pendingPath,
  );
}

test("win32 queued writers recover after recovery gate sharing delays and main lock publish failure", async () => {
  await withTempDir(async (dir) => {
    const eventPath = join(dir, "session.jsonl");
    const lockPath = `${eventPath}.lock`;
    const recoveryPath = `${lockPath}.recovery`;
    const publishFailure = errno("EIO", "main lock publish failed");

    let recoveryLinks = 0;
    let mainLinks = 0;
    const { files, ops } = createLockHarness({
      platform: "win32",
      onLink: async (_from, to) => {
        if (to === recoveryPath) {
          recoveryLinks += 1;
          if (recoveryLinks === 1) throw errno("EPERM", "recovery delete wait");
          if (recoveryLinks === 2) throw errno("EBUSY", "recovery handle busy");
        }
        if (to === lockPath) {
          mainLinks += 1;
          if (mainLinks === 1) throw publishFailure;
        }
      },
    });

    let firstRuns = 0;
    let secondRuns = 0;
    const first = files.withLock(eventPath, async () => {
      firstRuns += 1;
      ops.push({ op: "action", writer: 1 });
      return "first";
    });
    const second = files.withLock(eventPath, async () => {
      secondRuns += 1;
      ops.push({ op: "action", writer: 2 });
      return "second";
    });

    const [firstResult, secondResult] = await Promise.allSettled([
      first,
      second,
    ]);

    assert.equal(firstResult.status, "rejected");
    assert.equal(firstResult.reason, publishFailure);
    assert.equal(firstRuns, 0);

    assert.equal(secondResult.status, "fulfilled");
    assert.equal(secondResult.value, "second");
    assert.equal(secondRuns, 1);

    // Every pending temp file opened was unlinked.
    const openedPending = ops
      .filter((entry) => entry.op === "open" && isPendingFile(entry.path))
      .map((entry) => entry.path);
    assert.equal(openedPending.length, 4);
    for (const pendingPath of openedPending) {
      assert.equal(
        pendingUnlinksFor(ops, pendingPath).length,
        1,
        `expected cleanup for ${basename(pendingPath)}`,
      );
    }

    // Check exact sequence for writer 1 failure, recovery release, and writer 2 success.
    const summary = ops.map((entry) => {
      if (entry.op === "action") return `action:${entry.writer}`;
      if (entry.op === "open") return "open:tmp";
      if (entry.op === "link") {
        return `link:${entry.to === recoveryPath ? "recovery" : "lock"}`;
      }
      if (entry.op === "unlink") {
        if (isPendingFile(entry.path)) return "unlink:tmp";
        return `unlink:${entry.path === recoveryPath ? "recovery" : "lock"}`;
      }
      if (entry.op === "readFile") {
        return `read:${entry.path === recoveryPath ? "recovery" : "lock"}`;
      }
      return entry.op;
    });

    assert.deepEqual(summary, [
      // Writer 1: transient recovery gate delays, then success
      "open:tmp",
      "link:recovery",
      "link:recovery",
      "link:recovery",
      "unlink:tmp",
      // Writer 1: main lock publish fails, pending file cleaned up
      "open:tmp",
      "link:lock",
      "unlink:tmp",
      // Writer 1: recovery gate released before writer 2 starts
      "read:recovery",
      "unlink:recovery",
      // Writer 2: acquires recovery gate and main lock, releases gate, runs once
      "open:tmp",
      "link:recovery",
      "unlink:tmp",
      "open:tmp",
      "link:lock",
      "unlink:tmp",
      "read:recovery",
      "unlink:recovery",
      "action:2",
      // Writer 2: releases main lock
      "read:lock",
      "unlink:lock",
    ]);

    assert.deepEqual(await readdir(dir), []);

    // Subsequent reopen succeeds cleanly.
    const reopened = nodeEventFiles(undefined, "win32");
    let reopenRuns = 0;
    const reopenValue = await reopened.withLock(eventPath, async () => {
      reopenRuns += 1;
      return "reopened";
    });
    assert.equal(reopenValue, "reopened");
    assert.equal(reopenRuns, 1);
    assert.deepEqual(await readdir(dir), []);
  });
});

test("win32 transient sharing delays on recovery gate and main lock succeed once cleared", async () => {
  await withTempDir(async (dir) => {
    const eventPath = join(dir, "session.jsonl");
    const lockPath = `${eventPath}.lock`;
    const recoveryPath = `${lockPath}.recovery`;

    let recoveryLinks = 0;
    let mainLinks = 0;
    const { files, ops } = createLockHarness({
      platform: "win32",
      onLink: async (_from, to) => {
        if (to === recoveryPath && recoveryLinks < 2) {
          recoveryLinks += 1;
          throw errno(recoveryLinks === 1 ? "EPERM" : "EBUSY");
        }
        if (to === lockPath && mainLinks < 1) {
          mainLinks += 1;
          throw errno("EACCES");
        }
        if (to === recoveryPath) recoveryLinks += 1;
        if (to === lockPath) mainLinks += 1;
      },
    });

    const runs = [];
    const results = await Promise.all([
      files.withLock(eventPath, async () => {
        runs.push(1);
        ops.push({ op: "action", writer: 1 });
        return "one";
      }),
      files.withLock(eventPath, async () => {
        runs.push(2);
        ops.push({ op: "action", writer: 2 });
        return "two";
      }),
    ]);

    assert.deepEqual(results, ["one", "two"]);
    assert.deepEqual(runs, [1, 2]);
    assert.equal(recoveryLinks, 4); // 2 failures + 1 success (w1) + 1 success (w2)
    assert.equal(mainLinks, 3); // 1 failure + 1 success (w1) + 1 success (w2)

    const openedPending = ops
      .filter((entry) => entry.op === "open" && isPendingFile(entry.path))
      .map((entry) => entry.path);
    assert.equal(openedPending.length, 4);
    for (const pendingPath of openedPending) {
      assert.equal(pendingUnlinksFor(ops, pendingPath).length, 1);
    }

    assert.deepEqual(await readdir(dir), []);

    const reopened = nodeEventFiles(undefined, "win32");
    assert.equal(await reopened.withLock(eventPath, async () => "ok"), "ok");
    assert.deepEqual(await readdir(dir), []);
  });
});

test("win32 lasting sharing failure on main lock publish stops after bounded retries and releases recovery gate", async () => {
  await withTempDir(async (dir) => {
    const eventPath = join(dir, "session.jsonl");
    const lockPath = `${eventPath}.lock`;
    const recoveryPath = `${lockPath}.recovery`;
    const persistent = errno("EBUSY", "persistent main lock sharing error");

    let recoveryLinks = 0;
    let firstWriterMainLinks = 0;
    let failMainPublish = true;
    const { files, ops } = createLockHarness({
      platform: "win32",
      onLink: async (_from, to) => {
        if (to === recoveryPath) {
          recoveryLinks += 1;
          if (recoveryLinks === 1) throw errno("EPERM");
        }
        if (to === lockPath && failMainPublish) {
          firstWriterMainLinks += 1;
          throw persistent;
        }
      },
      onUnlink: async (filePath) => {
        if (filePath === recoveryPath) {
          // Stop failing once writer 1 begins releasing its recovery gate.
          failMainPublish = false;
        }
      },
    });

    let firstRuns = 0;
    let secondRuns = 0;
    const first = files.withLock(eventPath, async () => {
      firstRuns += 1;
      ops.push({ op: "action", writer: 1 });
    });
    const second = files.withLock(eventPath, async () => {
      secondRuns += 1;
      ops.push({ op: "action", writer: 2 });
      return "recovered";
    });

    const [firstResult, secondResult] = await Promise.allSettled([
      first,
      second,
    ]);

    assert.equal(firstResult.status, "rejected");
    assert.equal(firstResult.reason, persistent);
    assert.equal(firstWriterMainLinks, DEFAULT_TRANSIENT_ATTEMPTS);
    assert.equal(firstRuns, 0);

    assert.equal(secondResult.status, "fulfilled");
    assert.equal(secondResult.value, "recovered");
    assert.equal(secondRuns, 1);

    const releaseIdx = ops.findIndex(
      (entry) => entry.op === "unlink" && entry.path === recoveryPath,
    );
    const secondActionIdx = ops.findIndex(
      (entry) => entry.op === "action" && entry.writer === 2,
    );
    assert.ok(releaseIdx !== -1 && secondActionIdx > releaseIdx);

    const openedPending = ops
      .filter((entry) => entry.op === "open" && isPendingFile(entry.path))
      .map((entry) => entry.path);
    assert.equal(openedPending.length, 4);
    for (const pendingPath of openedPending) {
      assert.equal(pendingUnlinksFor(ops, pendingPath).length, 1);
    }

    assert.deepEqual(await readdir(dir), []);

    const reopened = nodeEventFiles(undefined, "win32");
    assert.equal(
      await reopened.withLock(eventPath, async () => "reopened"),
      "reopened",
    );
    assert.deepEqual(await readdir(dir), []);
  });
});

test("win32 lasting sharing failure on recovery gate link stops after bounded retries and unblocks queued writer", async () => {
  await withTempDir(async (dir) => {
    const eventPath = join(dir, "session.jsonl");
    const recoveryPath = `${eventPath}.lock.recovery`;
    const persistent = errno("EPERM", "persistent recovery sharing error");

    let firstWriterRecoveryLinks = 0;
    let failRecovery = true;
    const { files, ops } = createLockHarness({
      platform: "win32",
      onLink: async (_from, to) => {
        if (to === recoveryPath && failRecovery) {
          firstWriterRecoveryLinks += 1;
          throw persistent;
        }
      },
      onUnlink: async (filePath) => {
        if (failRecovery && isPendingFile(filePath)) {
          // Stop failing after writer 1 cleans up its failed recovery pending file.
          failRecovery = false;
        }
      },
    });

    let firstRuns = 0;
    let secondRuns = 0;
    const first = files.withLock(eventPath, async () => {
      firstRuns += 1;
      ops.push({ op: "action", writer: 1 });
    });
    const second = files.withLock(eventPath, async () => {
      secondRuns += 1;
      ops.push({ op: "action", writer: 2 });
      return "second-ok";
    });

    const [firstResult, secondResult] = await Promise.allSettled([
      first,
      second,
    ]);

    assert.equal(firstResult.status, "rejected");
    assert.equal(firstResult.reason, persistent);
    assert.equal(firstWriterRecoveryLinks, DEFAULT_TRANSIENT_ATTEMPTS);
    assert.equal(firstRuns, 0);

    assert.equal(secondResult.status, "fulfilled");
    assert.equal(secondResult.value, "second-ok");
    assert.equal(secondRuns, 1);

    // Writer 1 never tried to publish or unlink the main lock.
    const openedPending = ops
      .filter((entry) => entry.op === "open" && isPendingFile(entry.path))
      .map((entry) => entry.path);
    assert.equal(openedPending.length, 3); // w1 recovery + w2 recovery + w2 lock
    for (const pendingPath of openedPending) {
      assert.equal(pendingUnlinksFor(ops, pendingPath).length, 1);
    }

    assert.deepEqual(await readdir(dir), []);

    const reopened = nodeEventFiles(undefined, "win32");
    assert.equal(
      await reopened.withLock(eventPath, async () => "reopened"),
      "reopened",
    );
    assert.deepEqual(await readdir(dir), []);
  });
});

test("darwin control does not retry EPERM, EBUSY, or EACCES on recovery gate or main lock", async (t) => {
  await t.test("fails immediately on recovery gate link", async () => {
    for (const code of WINDOWS_TRANSIENT_CODES) {
      await withTempDir(async (dir) => {
        const eventPath = join(dir, "session.jsonl");
        const recoveryPath = `${eventPath}.lock.recovery`;
        const original = errno(code, `darwin recovery ${code}`);
        let recoveryLinkAttempts = 0;
        let failFirst = true;

        const { files, ops } = createLockHarness({
          platform: "darwin",
          onLink: async (_from, to) => {
            if (to === recoveryPath && failFirst) {
              recoveryLinkAttempts += 1;
              failFirst = false;
              throw original;
            }
          },
        });

        let firstRuns = 0;
        let secondRuns = 0;
        const [firstResult, secondResult] = await Promise.allSettled([
          files.withLock(eventPath, async () => {
            firstRuns += 1;
          }),
          files.withLock(eventPath, async () => {
            secondRuns += 1;
            return "second";
          }),
        ]);

        assert.equal(firstResult.status, "rejected");
        assert.equal(firstResult.reason, original);
        assert.equal(recoveryLinkAttempts, 1);
        assert.equal(firstRuns, 0);

        assert.equal(secondResult.status, "fulfilled");
        assert.equal(secondResult.value, "second");
        assert.equal(secondRuns, 1);

        const openedPending = ops
          .filter((entry) => entry.op === "open" && isPendingFile(entry.path))
          .map((entry) => entry.path);
        assert.equal(openedPending.length, 3);
        for (const pendingPath of openedPending) {
          assert.equal(pendingUnlinksFor(ops, pendingPath).length, 1);
        }

        assert.deepEqual(await readdir(dir), []);

        const reopened = nodeEventFiles(undefined, "darwin");
        assert.equal(
          await reopened.withLock(eventPath, async () => "reopened"),
          "reopened",
        );
        assert.deepEqual(await readdir(dir), []);
      });
    }
  });

  await t.test(
    "fails immediately on main lock link and releases recovery gate",
    async () => {
      await withTempDir(async (dir) => {
        const eventPath = join(dir, "session.jsonl");
        const lockPath = `${eventPath}.lock`;
        const recoveryPath = `${lockPath}.recovery`;
        const original = errno("EPERM", "darwin main lock EPERM");
        let mainLinkAttempts = 0;
        let failFirst = true;

        const { files, ops } = createLockHarness({
          platform: "darwin",
          onLink: async (_from, to) => {
            if (to === lockPath && failFirst) {
              mainLinkAttempts += 1;
              failFirst = false;
              throw original;
            }
          },
        });

        let firstRuns = 0;
        let secondRuns = 0;
        const [firstResult, secondResult] = await Promise.allSettled([
          files.withLock(eventPath, async () => {
            firstRuns += 1;
            ops.push({ op: "action", writer: 1 });
          }),
          files.withLock(eventPath, async () => {
            secondRuns += 1;
            ops.push({ op: "action", writer: 2 });
            return "second";
          }),
        ]);

        assert.equal(firstResult.status, "rejected");
        assert.equal(firstResult.reason, original);
        assert.equal(mainLinkAttempts, 1);
        assert.equal(firstRuns, 0);

        assert.equal(secondResult.status, "fulfilled");
        assert.equal(secondResult.value, "second");
        assert.equal(secondRuns, 1);

        const releaseIdx = ops.findIndex(
          (entry) => entry.op === "unlink" && entry.path === recoveryPath,
        );
        const secondActionIdx = ops.findIndex(
          (entry) => entry.op === "action" && entry.writer === 2,
        );
        assert.ok(releaseIdx !== -1 && secondActionIdx > releaseIdx);

        const openedPending = ops
          .filter((entry) => entry.op === "open" && isPendingFile(entry.path))
          .map((entry) => entry.path);
        assert.equal(openedPending.length, 4);
        for (const pendingPath of openedPending) {
          assert.equal(pendingUnlinksFor(ops, pendingPath).length, 1);
        }

        assert.deepEqual(await readdir(dir), []);

        const reopened = nodeEventFiles(undefined, "darwin");
        assert.equal(
          await reopened.withLock(eventPath, async () => "reopened"),
          "reopened",
        );
        assert.deepEqual(await readdir(dir), []);
      });
    },
  );
});
