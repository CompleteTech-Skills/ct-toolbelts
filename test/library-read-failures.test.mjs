import test from "node:test";
import assert from "node:assert/strict";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";

const parse = (text) => {
  try {
    const belt = JSON.parse(text);
    if (typeof belt.name === "string" && typeof belt.version === "string")
      return { ok: true, belt };
  } catch {}
  return { ok: false, problems: ["invalid"] };
};

const belt = (name, version = "1.0.0") => JSON.stringify({ name, version });

function errnoError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function sandbox(t) {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "library-read-failures-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const options = (root, extra = {}) => ({
  root,
  read: parse,
  now: () => new Date("2026-01-02T03:04:05.000Z"),
  ...extra,
});

for (const stage of ["lstat", "readFile"]) {
  test(`one-shot ${stage} failure surfaces from get and replaceIfUnchanged without publishing`, async (t) => {
    const root = await sandbox(t);
    const lib = openBeltLibrary(options(root));
    const v1 = belt("sample", "1.0.0");
    const v2 = belt("sample", "2.0.0");
    const initial = await lib.put(v1, "saved");
    assert.equal(initial.status, "stored");
    const targetPath = resolve(root, `${initial.entry.id}.json`);
    const injected = errnoError("EIO", `transient ${stage} failure`);

    let remaining = 1;
    const flakyFs =
      stage === "lstat"
        ? {
            async lstat(path) {
              if (resolve(path) === targetPath && remaining > 0) {
                remaining -= 1;
                throw injected;
              }
              return lstat(path);
            },
          }
        : {
            async readFile(path, encoding) {
              if (resolve(path) === targetPath && remaining > 0) {
                remaining -= 1;
                throw injected;
              }
              return readFile(path, encoding);
            },
          };

    const flaky = openBeltLibrary(options(root, { fs: flakyFs }));
    await assert.rejects(() => flaky.get(initial.entry.id), {
      code: "EIO",
      message: `transient ${stage} failure`,
    });
    assert.equal(remaining, 0);

    remaining = 1;
    await assert.rejects(
      () => flaky.replaceIfUnchanged(initial.entry.id, v1, v2, "saved"),
      {
        code: "EIO",
        message: `transient ${stage} failure`,
      },
    );
    assert.equal(remaining, 0);

    const intact = await lib.get(initial.entry.id);
    assert.deepEqual(intact, initial.entry);
    assert.equal(intact?.text, v1);
    assert.equal(intact?.origin, "saved");
    assert.deepEqual(await readdir(root), [`${initial.entry.id}.json`]);

    const retried = await flaky.replaceIfUnchanged(
      initial.entry.id,
      v1,
      v2,
      "saved",
    );
    assert.equal(retried.status, "stored");
    assert.equal(retried.entry.text, v2);
    assert.equal(retried.entry.origin, "saved");
    assert.equal((await lib.get(initial.entry.id))?.text, v2);
    assert.deepEqual(await readdir(root), [`${initial.entry.id}.json`]);
  });
}

test("create-only collision surfaces unexpected storage failure without overwriting", async (t) => {
  const root = await sandbox(t);
  const lib = openBeltLibrary(options(root));
  const v1 = belt("sample", "1.0.0");
  const v2 = belt("sample", "2.0.0");
  const initial = await lib.put(v1, "saved");
  assert.equal(initial.status, "stored");
  const targetPath = resolve(root, `${initial.entry.id}.json`);

  const failing = openBeltLibrary(
    options(root, {
      fs: {
        async readFile(path, encoding) {
          if (resolve(path) === targetPath) {
            throw errnoError("EACCES", "permission denied");
          }
          return readFile(path, encoding);
        },
      },
    }),
  );

  await assert.rejects(() => failing.put(v2, "saved"), {
    code: "EACCES",
    message: "permission denied",
  });
  assert.deepEqual(await lib.get(initial.entry.id), initial.entry);
  assert.deepEqual(await readdir(root), [`${initial.entry.id}.json`]);
});

test("missing files still return undefined from get and changed from replaceIfUnchanged", async (t) => {
  const root = await sandbox(t);
  const lib = openBeltLibrary(options(root));
  const missingId = "a".repeat(64);
  const missingRoot = join(root, "does-not-exist");
  const missingLib = openBeltLibrary(options(missingRoot));

  assert.equal(await lib.get(missingId), undefined);
  assert.equal(await missingLib.get(missingId), undefined);
  assert.deepEqual(
    await lib.replaceIfUnchanged(
      missingId,
      belt("sample", "1.0.0"),
      belt("sample", "2.0.0"),
      "saved",
    ),
    { status: "changed" },
  );
  assert.deepEqual(
    await missingLib.replaceIfUnchanged(
      missingId,
      belt("sample", "1.0.0"),
      belt("sample", "2.0.0"),
      "saved",
    ),
    { status: "changed" },
  );
  assert.deepEqual(await missingLib.list(), { entries: [], unreadable: [] });
});

test("invalid contents and unreadable neighbours preserve existing list and lookup contracts", async (t) => {
  const root = await sandbox(t);
  const lib = openBeltLibrary(options(root));
  const good = await lib.put(belt("good", "1.0.0"), "saved");
  const bad = await lib.put(belt("bad", "1.0.0"), "saved");
  const blocked = await lib.put(belt("blocked", "1.0.0"), "saved");
  const dirName = `${"d".repeat(64)}.json`;
  await writeFile(join(root, `${bad.entry.id}.json`), "{broken");
  await mkdir(join(root, dirName));

  const blockedPath = resolve(root, `${blocked.entry.id}.json`);
  const reader = openBeltLibrary(
    options(root, {
      fs: {
        async readFile(path, encoding) {
          if (resolve(path) === blockedPath) {
            throw errnoError("EACCES", "unreadable neighbour");
          }
          return readFile(path, encoding);
        },
      },
    }),
  );

  assert.equal(await reader.get(bad.entry.id), undefined);
  assert.deepEqual(
    await reader.replaceIfUnchanged(
      bad.entry.id,
      belt("bad", "1.0.0"),
      belt("bad", "2.0.0"),
      "saved",
    ),
    { status: "changed" },
  );

  const listed = await reader.list();
  assert.deepEqual(listed.entries, [good.entry]);
  assert.deepEqual(
    listed.unreadable,
    [`${bad.entry.id}.json`, `${blocked.entry.id}.json`, dirName].sort(),
  );
});

test("readFile ENOENT between lstat and readFile is treated as missing", async (t) => {
  const root = await sandbox(t);
  const lib = openBeltLibrary(options(root));
  const v1 = belt("vanishing", "1.0.0");
  const v2 = belt("vanishing", "2.0.0");
  const initial = await lib.put(v1, "saved");
  assert.equal(initial.status, "stored");
  const targetPath = resolve(root, `${initial.entry.id}.json`);

  const racing = openBeltLibrary(
    options(root, {
      fs: {
        async readFile(path, encoding) {
          if (resolve(path) === targetPath) {
            throw errnoError("ENOENT", "removed during read");
          }
          return readFile(path, encoding);
        },
      },
    }),
  );

  assert.equal(await racing.get(initial.entry.id), undefined);
  assert.deepEqual(
    await racing.replaceIfUnchanged(initial.entry.id, v1, v2, "saved"),
    { status: "changed" },
  );
  assert.deepEqual(await lib.get(initial.entry.id), initial.entry);
});

test("throwing parser on invalid record text still counts as invalid content", async (t) => {
  const root = await sandbox(t);
  const throwingRead = (text) => {
    const parsed = JSON.parse(text);
    return { ok: true, belt: parsed };
  };
  const lib = openBeltLibrary(options(root, { read: throwingRead }));
  const stored = await lib.put(belt("parse-check", "1.0.0"), "saved");
  assert.equal(stored.status, "stored");
  const path = join(root, `${stored.entry.id}.json`);
  const record = JSON.parse(await readFile(path, "utf8"));
  record.text = "{not-json";
  await writeFile(path, JSON.stringify(record));

  assert.equal(await lib.get(stored.entry.id), undefined);
  assert.deepEqual(await lib.list(), {
    entries: [],
    unreadable: [`${stored.entry.id}.json`],
  });
});
