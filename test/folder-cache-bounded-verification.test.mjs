import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdtemp,
  readFile as realReadFile,
  realpath,
  rm as realRm,
  writeFile as realWriteFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";

const repository = "example-org/bounded-verification";
const folder = "skills/many-files";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cacheKey(identity) {
  return createHash("sha256")
    .update(
      JSON.stringify([identity.repository, identity.folder, identity.commit]),
    )
    .digest("hex");
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function toPosixRelative(root, target) {
  const rel = relative(root, target);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel.split(sep).join("/");
}

function buildSnapshot(fileCount = 24) {
  const sourceFiles = [
    {
      path: `${folder}/SKILL.md`,
      executable: false,
      bytes: Buffer.from("# Bounded verification skill\n"),
    },
  ];
  for (let i = 1; i < fileCount; i++) {
    const label = String(i).padStart(2, "0");
    const subdir = i % 3 === 0 ? "scripts" : i % 3 === 1 ? "refs" : "data";
    sourceFiles.push({
      path: `${folder}/${subdir}/file-${label}.txt`,
      executable: i === 3,
      bytes: Buffer.from(`synthetic file ${label}\n`),
    });
  }

  const trees = {};
  const makeTree = (items) => {
    const body = Buffer.concat(
      [...items]
        .sort((a, b) => {
          const left = `${a.name}${a.mode === "40000" ? "/" : ""}`;
          const right = `${b.name}${b.mode === "40000" ? "/" : ""}`;
          return comparePaths(left, right);
        })
        .flatMap(({ mode, name, id }) => [
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(id, "hex"),
        ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const root = new Map();
  for (const file of sourceFiles) {
    let directory = root;
    const parts = file.path.split("/");
    for (const part of parts.slice(0, -1)) {
      if (!directory.has(part)) directory.set(part, new Map());
      directory = directory.get(part);
    }
    directory.set(parts.at(-1), {
      mode: file.executable ? "100755" : "100644",
      id: objectId("blob", file.bytes),
    });
  }

  const encodeTree = (directory) =>
    makeTree(
      [...directory].map(([name, value]) =>
        value instanceof Map
          ? { mode: "40000", name, id: encodeTree(value) }
          : { mode: value.mode, name, id: value.id },
      ),
    );

  const rootTree = encodeTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic bounded verification fixture\n`,
  );
  const commit = objectId("commit", commitBytes);
  const prefix = `${folder}/`;
  const entries = sourceFiles.map((file) => ({
    path: file.path.slice(prefix.length),
    kind: "file",
    executable: file.executable,
    bytes: Buffer.from(file.bytes),
  }));
  const sortedPaths = entries.map((entry) => entry.path).sort(comparePaths);
  return {
    commit,
    identity: { repository, folder, commit },
    sortedPaths,
    snapshot: {
      repository,
      folder,
      commit,
      complete: true,
      git: { commit: commitBytes.toString("base64"), trees },
      entries,
    },
  };
}

function getPayloadRelativePath(filePath) {
  const marker = `${sep}payload${sep}`;
  const idx = filePath.indexOf(marker);
  if (idx === -1) return null;
  const payloadRoot = filePath.slice(0, idx + marker.length - 1);
  return toPosixRelative(payloadRoot, filePath);
}

async function flushEventLoop(turns = 6) {
  for (let i = 0; i < turns; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function loadInstrumentedCache() {
  const originalGetBuiltinModule = process.getBuiltinModule.bind(process);
  const realFs = originalGetBuiltinModule("node:fs/promises");
  const hooks = {
    readFile: null,
    rm: null,
  };
  process.getBuiltinModule = (name) => {
    if (name !== "node:fs/promises") return originalGetBuiltinModule(name);
    return {
      ...realFs,
      readFile: async (...args) => {
        if (hooks.readFile) return hooks.readFile(realFs.readFile, ...args);
        return realFs.readFile(...args);
      },
      rm: async (...args) => {
        if (hooks.rm) return hooks.rm(realFs.rm, ...args);
        return realFs.rm(...args);
      },
    };
  };
  try {
    const mod = await import("../packages/core/src/skill-folder-cache.ts");
    return { cacheSkillFolder: mod.cacheSkillFolder, hooks };
  } finally {
    process.getBuiltinModule = originalGetBuiltinModule;
  }
}

const { cacheSkillFolder, hooks } = await loadInstrumentedCache();

async function withTempRoot(fn) {
  const raw = await mkdtemp(join(tmpdir(), "ct-bounded-verify-"));
  const root = await realpath(raw);
  try {
    await fn(root);
  } finally {
    hooks.readFile = null;
    hooks.rm = null;
    await realRm(root, { recursive: true, force: true });
  }
}

function makeIoError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

test("repeat offline lookup verifies many small files with bounded concurrency and no supplier", async () => {
  await withTempRoot(async (cacheRoot) => {
    const fixture = buildSnapshot(24);
    const first = await cacheSkillFolder({
      ...fixture.identity,
      cacheRoot,
      readSnapshot: async () => fixture.snapshot,
    });
    assert.deepEqual(first.files, fixture.sortedPaths);

    let supplierCalls = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    let startedCount = 0;
    const pending = [];
    const seen = [];
    const firstWaveReady = deferred();
    const expectedMinConcurrent = 2;
    const maxAllowedConcurrency = 8;

    hooks.readFile = async (orig, path, encoding) => {
      const rel = getPayloadRelativePath(String(path));
      if (rel === null) return orig(path, encoding);
      startedCount += 1;
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      seen.push(rel);
      const gate = deferred();
      pending.push(gate);
      if (inFlight >= expectedMinConcurrent) firstWaveReady.resolve();
      try {
        await gate.promise;
        return await orig(path, encoding);
      } finally {
        inFlight -= 1;
      }
    };

    const lookupPromise = cacheSkillFolder({
      ...fixture.identity,
      cacheRoot,
      readSnapshot: async () => {
        supplierCalls += 1;
        throw new Error("offline: fixture supplier unavailable");
      },
    });

    await firstWaveReady.promise;
    await flushEventLoop();
    assert.ok(
      maxInFlight >= expectedMinConcurrent,
      `expected concurrent verification reads, got maxInFlight=${maxInFlight}`,
    );
    assert.ok(
      maxInFlight <= maxAllowedConcurrency,
      `expected concurrency <= ${maxAllowedConcurrency}, got ${maxInFlight}`,
    );
    assert.ok(
      pending.length < fixture.sortedPaths.length,
      `expected bounded pool, not all ${fixture.sortedPaths.length} files started at once`,
    );

    // Drain reads one at a time while asserting the concurrency bound at every step.
    while (startedCount < fixture.sortedPaths.length || pending.length > 0) {
      await flushEventLoop();
      assert.ok(
        inFlight <= maxAllowedConcurrency,
        `concurrency exceeded bound: inFlight=${inFlight}`,
      );
      const gate = pending.shift();
      if (gate) gate.resolve();
    }

    const second = await lookupPromise;
    assert.equal(inFlight, 0);
    assert.equal(supplierCalls, 0);
    assert.equal(second.path, first.path);
    assert.deepEqual(second.files, fixture.sortedPaths);
    assert.deepEqual(second.identity, fixture.identity);
    assert.deepEqual([...seen].sort(comparePaths), fixture.sortedPaths);
    assert.ok(maxInFlight <= maxAllowedConcurrency);
  });
});

test("simultaneous byte failures preserve manifest order and settle outstanding reads", async () => {
  await withTempRoot(async (cacheRoot) => {
    const fixture = buildSnapshot(12);
    const first = await cacheSkillFolder({
      ...fixture.identity,
      cacheRoot,
      readSnapshot: async () => fixture.snapshot,
    });
    const manifestPath = join(first.path, "..", "manifest.json");
    const manifest = JSON.parse(await realReadFile(manifestPath, "utf8"));
    const earlyPath = manifest.files[2].path;
    const latePath = manifest.files[7].path;
    assert.notEqual(earlyPath, latePath);

    await realWriteFile(
      join(first.path, ...earlyPath.split("/")),
      Buffer.from("corrupted early\n"),
    );
    await realWriteFile(
      join(first.path, ...latePath.split("/")),
      Buffer.from("corrupted late\n"),
    );

    let inFlight = 0;
    let settled = false;
    let lookupSettled = false;
    const gates = new Map();
    const lateStarted = deferred();
    const slowZeroStarted = deferred();
    const earlyStarted = deferred();
    const lateFinished = deferred();

    hooks.readFile = async (orig, path, encoding) => {
      const rel = getPayloadRelativePath(String(path));
      if (rel === null) return orig(path, encoding);
      inFlight += 1;
      const gate = deferred();
      gates.set(rel, gate);
      if (rel === manifest.files[0].path) slowZeroStarted.resolve();
      if (rel === earlyPath) earlyStarted.resolve();
      if (rel === latePath) lateStarted.resolve();
      try {
        await gate.promise;
        return await orig(path, encoding);
      } finally {
        inFlight -= 1;
        if (rel === latePath) lateFinished.resolve();
      }
    };

    const lookupPromise = cacheSkillFolder({
      ...fixture.identity,
      cacheRoot,
      readSnapshot: async () => {
        throw new Error("offline: supplier unavailable");
      },
    }).then(
      () => {
        lookupSettled = true;
      },
      (err) => {
        lookupSettled = true;
        throw err;
      },
    );

    await Promise.all([
      slowZeroStarted.promise,
      earlyStarted.promise,
      lateStarted.promise,
    ]);

    // Fail the later manifest index first.
    gates.get(latePath).resolve();
    await lateFinished.promise;
    await flushEventLoop();
    assert.equal(
      lookupSettled,
      false,
      "must wait for outstanding earlier reads before returning error",
    );

    // Release the earlier failing index while index 0 is still held.
    gates.get(earlyPath).resolve();
    await flushEventLoop();
    assert.equal(
      lookupSettled,
      false,
      "must wait for all in-flight reads to settle before rejecting",
    );

    // Release all remaining gates, including index 0.
    for (const gate of gates.values()) gate.resolve();

    await assert.rejects(lookupPromise, (err) => {
      settled = true;
      assert.match(err.message, /Stored copy is damaged/);
      assert.match(
        err.message,
        new RegExp(`Cached file bytes do not match manifest: ${earlyPath}`),
      );
      return true;
    });
    assert.equal(settled, true);
    assert.equal(inFlight, 0);
  });
});

test("simultaneous non-ENOENT read errors preserve manifest order and do not call supplier", async () => {
  await withTempRoot(async (cacheRoot) => {
    const fixture = buildSnapshot(12);
    const first = await cacheSkillFolder({
      ...fixture.identity,
      cacheRoot,
      readSnapshot: async () => fixture.snapshot,
    });
    const manifest = JSON.parse(
      await realReadFile(join(first.path, "..", "manifest.json"), "utf8"),
    );
    const earlyPath = manifest.files[1].path;
    const latePath = manifest.files[6].path;

    let supplierCalls = 0;
    let inFlight = 0;
    let lookupSettled = false;
    const gates = new Map();
    const zeroStarted = deferred();
    const earlyStarted = deferred();
    const lateStarted = deferred();

    hooks.readFile = async (orig, path, encoding) => {
      const rel = getPayloadRelativePath(String(path));
      if (rel === null) return orig(path, encoding);
      inFlight += 1;
      const gate = deferred();
      gates.set(rel, gate);
      if (rel === manifest.files[0].path) zeroStarted.resolve();
      if (rel === earlyPath) earlyStarted.resolve();
      if (rel === latePath) lateStarted.resolve();
      try {
        await gate.promise;
        return await orig(path, encoding);
      } finally {
        inFlight -= 1;
      }
    };

    const lookupPromise = cacheSkillFolder({
      ...fixture.identity,
      cacheRoot,
      readSnapshot: async () => {
        supplierCalls += 1;
        throw new Error("should not call supplier");
      },
    }).then(
      () => {
        lookupSettled = true;
      },
      (err) => {
        lookupSettled = true;
        throw err;
      },
    );

    await Promise.all([
      zeroStarted.promise,
      earlyStarted.promise,
      lateStarted.promise,
    ]);

    gates.get(latePath).reject(makeIoError("EIO", `late EIO on ${latePath}`));
    await flushEventLoop();
    assert.equal(lookupSettled, false);

    gates
      .get(earlyPath)
      .reject(makeIoError("EACCES", `early EACCES on ${earlyPath}`));
    await flushEventLoop();
    assert.equal(lookupSettled, false);

    for (const gate of gates.values()) gate.resolve();

    await assert.rejects(lookupPromise, (err) => {
      assert.equal(err.code, "EACCES");
      assert.equal(err.message, `early EACCES on ${earlyPath}`);
      return true;
    });
    assert.equal(inFlight, 0);
    assert.equal(supplierCalls, 0);
  });
});

test("staging cleanup waits for all outstanding reads to settle on failure", async () => {
  await withTempRoot(async (cacheRoot) => {
    const fixture = buildSnapshot(10);
    const events = [];
    const sortedEntries = [...fixture.snapshot.entries].sort((a, b) =>
      comparePaths(a.path, b.path),
    );
    const slowPath = sortedEntries[0].path;
    const corruptPath = sortedEntries[5].path;
    const slowGate = deferred();
    const slowStarted = deferred();
    const corruptFailed = deferred();
    let inFlight = 0;

    hooks.readFile = async (orig, path, encoding) => {
      const rel = getPayloadRelativePath(String(path));
      if (rel === null) return orig(path, encoding);
      inFlight += 1;
      events.push(`read-start:${rel}`);
      try {
        if (rel === slowPath) {
          slowStarted.resolve();
          await slowGate.promise;
        }
        return await orig(path, encoding);
      } finally {
        inFlight -= 1;
        events.push(`read-settle:${rel}`);
        if (rel === corruptPath) corruptFailed.resolve();
      }
    };

    hooks.rm = async (orig, path, options) => {
      events.push(`rm:${String(path)}`);
      return orig(path, options);
    };

    const writePromise = cacheSkillFolder({
      ...fixture.identity,
      cacheRoot,
      readSnapshot: async () => fixture.snapshot,
      writeFile: async (target, bytes) => {
        const rel = getPayloadRelativePath(target);
        if (rel === corruptPath) {
          await realWriteFile(target, Buffer.from("corrupted in staging\n"));
          return;
        }
        await realWriteFile(target, bytes);
      },
    });

    await slowStarted.promise;
    await corruptFailed.promise;
    await flushEventLoop();

    assert.equal(
      events.some((event) => event.startsWith("rm:")),
      false,
      "staging directory must not be removed while reads are still in flight",
    );

    slowGate.resolve();

    await assert.rejects(
      writePromise,
      new RegExp(`Cached file bytes do not match manifest: ${corruptPath}`),
    );

    const settleIdx = events.indexOf(`read-settle:${slowPath}`);
    const rmIdx = events.findIndex((event) => event.startsWith("rm:"));
    assert.ok(settleIdx >= 0, "expected slow read to settle");
    assert.ok(rmIdx > settleIdx, "expected staging rm after slow read settle");
    assert.equal(inFlight, 0);
  });
});

test("directory inventory mismatch rejects before starting any file verification reads", async () => {
  await withTempRoot(async (cacheRoot) => {
    const fixture = buildSnapshot(12);
    const first = await cacheSkillFolder({
      ...fixture.identity,
      cacheRoot,
      readSnapshot: async () => fixture.snapshot,
    });
    const extraPath = join(first.path, "unexpected.txt");
    await realWriteFile(extraPath, Buffer.from("extra\n"));

    const payloadReads = [];
    hooks.readFile = async (orig, path, encoding) => {
      const rel = getPayloadRelativePath(String(path));
      if (rel !== null) payloadReads.push(rel);
      return orig(path, encoding);
    };

    await assert.rejects(
      cacheSkillFolder({
        ...fixture.identity,
        cacheRoot,
        readSnapshot: async () => {
          throw new Error("offline: supplier unavailable");
        },
      }),
      /Cached folder is incomplete/,
    );
    assert.deepEqual(payloadReads, []);
  });
});

test("mode mismatch check is preserved on POSIX", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX mode bits are not enforced on Windows");
    return;
  }
  await withTempRoot(async (cacheRoot) => {
    const fixture = buildSnapshot(8);
    const first = await cacheSkillFolder({
      ...fixture.identity,
      cacheRoot,
      readSnapshot: async () => fixture.snapshot,
    });
    const targetRel = fixture.sortedPaths.find((p) => p !== "SKILL.md");
    await chmod(join(first.path, ...targetRel.split("/")), 0o755);

    await assert.rejects(
      cacheSkillFolder({
        ...fixture.identity,
        cacheRoot,
        readSnapshot: async () => {
          throw new Error("offline: supplier unavailable");
        },
      }),
      new RegExp(`Cached file mode does not match manifest: ${targetRel}`),
    );
  });
});

test("Git evidence check rejects tampered file even when manifest sha256 and checksum match", async () => {
  await withTempRoot(async (cacheRoot) => {
    const fixture = buildSnapshot(8);
    const first = await cacheSkillFolder({
      ...fixture.identity,
      cacheRoot,
      readSnapshot: async () => fixture.snapshot,
    });
    const entryDir = join(first.path, "..");
    const manifestPath = join(entryDir, "manifest.json");
    const manifest = JSON.parse(await realReadFile(manifestPath, "utf8"));
    const targetFile = manifest.files.find((f) => f.path !== "SKILL.md");
    const tampered = Buffer.from("tampered content matching manifest only\n");
    await realWriteFile(
      join(first.path, ...targetFile.path.split("/")),
      tampered,
    );
    targetFile.sha256 = sha256(tampered);
    const rawManifest = JSON.stringify(manifest);
    await realWriteFile(manifestPath, rawManifest);
    const key = cacheKey(fixture.identity);
    const recordPath = join(cacheRoot, key);
    const oldRecord = await realReadFile(recordPath, "utf8");
    const [, entryId] = oldRecord.split(" ");
    await realWriteFile(recordPath, `${key} ${entryId} ${sha256(rawManifest)}`);

    await assert.rejects(
      cacheSkillFolder({
        ...fixture.identity,
        cacheRoot,
        readSnapshot: async () => {
          throw new Error("offline: supplier unavailable");
        },
      }),
      new RegExp(`File does not match pinned Git commit: ${targetFile.path}`),
    );
  });
});
