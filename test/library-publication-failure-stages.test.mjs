import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";

const parse = (text) => {
  try {
    const belt = JSON.parse(text);
    if (typeof belt.name === "string" && typeof belt.version === "string") {
      return { ok: true, belt };
    }
  } catch {}
  return { ok: false, problems: ["invalid"] };
};

const beltText = (name, version, contents) =>
  JSON.stringify({ name, version, contents });

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function makeRoot(t) {
  const root = await mkdtemp(
    join(await realpath(tmpdir()), "library-failure-stages-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const options = (root, extra = {}) => ({
  root,
  read: parse,
  now: () => new Date("2026-12-30T12:00:00.000Z"),
  ...extra,
});

async function seedLibrary(root) {
  const library = openBeltLibrary(options(root));
  const savedText = beltText("target", "1.0.0", "complete saved original");
  const unrelatedText = beltText(
    "other",
    "4.2.0",
    "complete imported original",
  );
  const saved = await library.put(savedText, "saved");
  const unrelated = await library.put(unrelatedText, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(unrelated.status, "stored");
  return { saved: saved.entry, unrelated: unrelated.entry, savedText };
}

function failingFs(stage) {
  let failed = false;
  const fail = () => {
    if (!failed) {
      failed = true;
      throw new Error(`injected ${stage} failure`);
    }
  };
  return {
    open: async (...args) => {
      const handle = await (await import("node:fs/promises")).open(...args);
      return {
        async writeFile(text) {
          if (stage === "write") fail();
          return handle.writeFile(text);
        },
        async sync() {
          if (stage === "sync") fail();
          return handle.sync();
        },
        async close() {
          await handle.close();
          if (stage === "close") fail();
        },
      };
    },
    rename: async (...args) => {
      if (stage === "rename") fail();
      const { rename } = await import("node:fs/promises");
      return rename(...args);
    },
  };
}

async function assertPublished(root, saved, unrelated) {
  const reopened = openBeltLibrary(options(root));
  assert.deepEqual(await reopened.get(saved.id), saved);
  assert.deepEqual(await reopened.get(unrelated.id), unrelated);
  assert.deepEqual(await reopened.list(), {
    entries: [unrelated, saved].sort((a, b) => a.name.localeCompare(b.name)),
    unreadable: [],
  });
}

for (const stage of ["write", "sync", "close", "rename"]) {
  test(`reopened reader keeps both published entries after ${stage} failure and retry`, async (t) => {
    const root = await makeRoot(t);
    const seeded = await seedLibrary(root);
    const replacementText = beltText(
      "target",
      "2.0.0",
      "complete replacement payload",
    );
    const writer = openBeltLibrary(options(root, { fs: failingFs(stage) }));

    await assert.rejects(
      writer.replaceIfUnchanged(
        seeded.saved.id,
        seeded.savedText,
        replacementText,
        "saved",
      ),
      new RegExp(`injected ${stage} failure`),
    );

    await assertPublished(root, seeded.saved, seeded.unrelated);

    const retry = openBeltLibrary(options(root));
    const result = await retry.replaceIfUnchanged(
      seeded.saved.id,
      seeded.savedText,
      replacementText,
      "saved",
    );
    assert.equal(result.status, "stored");
    assert.equal(result.entry.text, replacementText);
    assert.equal(result.entry.origin, "saved");
    assert.equal(result.entry.version, "2.0.0");

    const reopened = openBeltLibrary(options(root));
    assert.deepEqual(await reopened.get(seeded.saved.id), result.entry);
    assert.deepEqual(await reopened.get(seeded.unrelated.id), seeded.unrelated);
    assert.deepEqual(await reopened.list(), {
      entries: [seeded.unrelated, result.entry].sort((a, b) =>
        a.name.localeCompare(b.name),
      ),
      unreadable: [],
    });
  });
}

test("independent reader sees complete published entries while replacement is staged", async (t) => {
  const root = await makeRoot(t);
  const seeded = await seedLibrary(root);
  const replacementText = beltText(
    "target",
    "2.0.0",
    "complete replacement payload",
  );
  const reachedSync = deferred();
  const releaseSync = deferred();
  const realFs = await import("node:fs/promises");
  const writer = openBeltLibrary(
    options(root, {
      fs: {
        open: async (...args) => {
          const handle = await realFs.open(...args);
          return {
            writeFile: (text) => handle.writeFile(text),
            async sync() {
              reachedSync.resolve();
              await releaseSync.promise;
              return handle.sync();
            },
            close: () => handle.close(),
          };
        },
      },
    }),
  );

  const writing = writer.replaceIfUnchanged(
    seeded.saved.id,
    seeded.savedText,
    replacementText,
    "saved",
  );
  await reachedSync.promise;
  await assertPublished(root, seeded.saved, seeded.unrelated);
  releaseSync.resolve();

  const result = await writing;
  assert.equal(result.status, "stored");
  const reopened = openBeltLibrary(options(root));
  assert.deepEqual(await reopened.get(seeded.saved.id), result.entry);
  assert.deepEqual(await reopened.get(seeded.unrelated.id), seeded.unrelated);
});
