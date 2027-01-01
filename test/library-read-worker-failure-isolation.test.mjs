import test from "node:test";
import assert from "node:assert/strict";
import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";

const parse = (text) => {
  try {
    const belt = JSON.parse(text);
    if (typeof belt.name === "string" && typeof belt.version === "string")
      return { ok: true, belt };
  } catch {}
  return {
    ok: false,
    problems: [
      { field: "name", line: 1, message: "missing name", fix: "add a name" },
    ],
  };
};

const belt = (name, version = "1.0.0") => JSON.stringify({ name, version });

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function waitUntil(predicate) {
  const deadline = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() >= deadline)
      throw new Error("Timed out waiting for worker progress");
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test("list APIs share bounded reads and preserve detailed rejection results", async (t) => {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "library-read-worker-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const lib = openBeltLibrary({
    root,
    read: parse,
    now: () => new Date("2026-01-02T03:04:05.000Z"),
  });
  const saved = await lib.put(belt("shared", "1.0.0"), "saved");
  const imported = await lib.put(belt("shared", "1.0.0"), "imported");
  const invalid = await lib.put(belt("invalid"), "saved");
  const failed = await lib.put(belt("failed"), "saved");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.equal(invalid.status, "stored");
  assert.equal(failed.status, "stored");

  const invalidPath = join(root, `${invalid.entry.id}.json`);
  await writeFile(
    invalidPath,
    JSON.stringify({
      format: 1,
      origin: "saved",
      storedAt: "2026-01-02T03:04:05.000Z",
      text: "not json",
    }),
  );
  const names = (await readdir(root)).filter((name) => name.endsWith(".json"));

  async function runListing(method) {
    let inFlight = 0;
    let peak = 0;
    let completed = 0;
    const started = [];
    const gates = new Map();
    const failures = new Set([`${failed.entry.id}.json`]);
    const injectedFs = {
      readdir: async () => [...names],
      lstat: async (path) => lstat(path),
      readFile: async (path, encoding) => {
        const name = basename(path);
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        started.push(name);
        const gate = deferred();
        gates.set(name, gate);
        await gate.promise;
        inFlight -= 1;
        completed += 1;
        if (failures.has(name)) {
          const error = new Error("late read failure");
          error.code = "EIO";
          throw error;
        }
        return readFile(path, encoding);
      },
    };
    const listing = openBeltLibrary({
      root,
      read: parse,
      now: () => new Date("2026-01-02T03:04:05.000Z"),
      fs: injectedFs,
    })[method]();
    await waitUntil(() => started.length >= Math.min(8, names.length));
    assert.ok(peak > 1 && peak <= 8);
    while (completed < names.length) {
      const before = completed;
      const pending = [...gates.entries()].reverse()[0];
      if (pending) {
        gates.delete(pending[0]);
        pending[1].resolve();
      }
      await waitUntil(
        () =>
          completed > before && (gates.size > 0 || completed === names.length),
      );
    }
    for (const gate of gates.values()) gate.resolve();
    const result = await listing;
    assert.ok(peak <= 8);
    assert.equal(inFlight, 0);
    return result;
  }

  const simple = await runListing("list");
  const detailed = await runListing("listDetailed");
  assert.deepEqual(
    simple.entries.map(({ id, origin, name, version }) => ({
      id,
      origin,
      name,
      version,
    })),
    [
      { id: saved.entry.id, origin: "saved", name: "shared", version: "1.0.0" },
      {
        id: imported.entry.id,
        origin: "imported",
        name: "shared",
        version: "1.0.0",
      },
    ].sort((a, b) => a.id.localeCompare(b.id)),
  );
  assert.deepEqual(
    simple.unreadable,
    [`${failed.entry.id}.json`, `${invalid.entry.id}.json`].sort(),
  );
  assert.deepEqual(
    detailed.entries,
    [
      {
        id: saved.entry.id,
        origin: "saved",
        storedAt: saved.entry.storedAt,
        name: "shared",
        version: "1.0.0",
      },
      {
        id: imported.entry.id,
        origin: "imported",
        storedAt: imported.entry.storedAt,
        name: "shared",
        version: "1.0.0",
      },
    ].sort((a, b) => a.id.localeCompare(b.id)),
  );
  assert.deepEqual(detailed.unreadable, [{ file: `${failed.entry.id}.json` }]);
  assert.deepEqual(detailed.rejected, [
    {
      file: `${invalid.entry.id}.json`,
      origin: "saved",
      problems: [
        { field: "name", line: 1, message: "missing name", fix: "add a name" },
      ],
    },
  ]);
});
