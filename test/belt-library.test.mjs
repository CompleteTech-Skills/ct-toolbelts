import test from "node:test";
import assert from "node:assert/strict";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse as parseYaml } from "yaml";
import {
  libraryRoot,
  openBeltLibrary,
} from "../packages/core/src/belt-library.ts";

const parse = (text) => {
  try {
    const belt = JSON.parse(text);
    if (typeof belt.name === "string" && typeof belt.version === "string")
      return { ok: true, belt };
  } catch {}
  return { ok: false, problems: ["invalid"] };
};

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), "belt-library-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const options = (root, extra = {}) => ({
  root,
  read: parse,
  now: () => new Date("2026-01-02T03:04:05.000Z"),
  ...extra,
});
const belt = (name, version = "1.0.0") =>
  JSON.stringify({ name, version, extra: "kept exactly" });

test("chooses platform roots and rejects unsupported or relative homes", () => {
  assert.equal(
    libraryRoot("linux", { XDG_DATA_HOME: "/data" }, "/home/u"),
    "/data/ct-toolbelts/belts",
  );
  assert.equal(
    libraryRoot("linux", { XDG_DATA_HOME: "relative" }, "/home/u"),
    "/home/u/.local/share/ct-toolbelts/belts",
  );
  assert.equal(
    libraryRoot("darwin", {}, "/Users/u"),
    "/Users/u/Library/Application Support/ct-toolbelts/belts",
  );
  assert.equal(
    libraryRoot(
      "win32",
      { LOCALAPPDATA: "C:\\Users\\u\\Local" },
      "C:\\Users\\u",
    ),
    "C:\\Users\\u\\Local\\ct-toolbelts\\belts",
  );
  assert.equal(
    libraryRoot("win32", {}, "C:\\Users\\u"),
    "C:\\Users\\u\\AppData\\Local\\ct-toolbelts\\belts",
  );
  assert.throws(() => libraryRoot("linux", {}, "relative"), /home/i);
  assert.throws(() => libraryRoot("freebsd", {}, "/home/u"), /platform/i);
});

test("two openers share entries, preserving text and origin through reopen", async (t) => {
  const root = await sandbox(t);
  const a = openBeltLibrary(options(root));
  const b = openBeltLibrary(options(root));
  const text = belt("sample");
  const stored = await a.put(text, "saved");
  assert.equal(stored.status, "stored");
  assert.equal((await b.put(text, "saved")).status, "exists");
  assert.equal((await b.get(stored.entry.id))?.text, text);
  const reopened = openBeltLibrary(options(root));
  assert.deepEqual(await reopened.get(stored.entry.id), stored.entry);
  assert.equal((await reopened.list()).entries[0]?.origin, "saved");
  assert.equal((await reopened.put(text, "imported")).status, "stored");
  assert.equal((await reopened.list()).entries.length, 2);
});

test("validates saved and imported mixed belts by origin on put and reopen", async (t) => {
  const root = await sandbox(t);
  const readme = await readFile(
    new URL("../README.md", import.meta.url),
    "utf8",
  );
  const template = readme
    .split("### A Belt File")[1]
    .split(/\r?\n### /)[0]
    .match(/```yaml\r?\n([\s\S]*?)\r?\n```/)[1];
  const mixed = parseYaml(
    template
      .replace("<full commit id>", "a".repeat(40))
      .replace("<hash of the tool's definition>", "b".repeat(64))
      .replace("<hash of the tool's definition>", "c".repeat(64)),
  );
  const schema = JSON.parse(
    await readFile(
      new URL("../packages/core/src/belt.schema.json", import.meta.url),
      "utf8",
    ),
  );
  const docs = await readFile(
    new URL("../docs/belt-format.md", import.meta.url),
    "utf8",
  );
  const validationExample = docs.match(
    /```js belt-validation\r?\n([\s\S]*?)\r?\n```/,
  )[1];
  const { validateBelt } = await import(
    `data:text/javascript,${encodeURIComponent(validationExample)}`
  );
  const ajv = new Ajv2020({ strict: true });
  addFormats(ajv);
  const local = ajv.compile(schema);
  const portable = ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` });
  const read = (text, origin) => {
    const belt = JSON.parse(text);
    return validateBelt(belt, origin === "saved" ? local : portable)
      ? { ok: true, belt }
      : { ok: false, problems: ["invalid"] };
  };
  const localMixed = structuredClone(mixed);
  delete localMixed.items[1].package;
  const localText = JSON.stringify(localMixed);
  const portableText = JSON.stringify(mixed);
  assert.equal(validateBelt(localMixed, local), true);
  assert.equal(validateBelt(localMixed, portable), false);
  assert.equal(validateBelt(mixed, portable), true);
  const lib = openBeltLibrary(options(root, { read }));
  const saved = await lib.put(localText, "saved");
  assert.equal(saved.status, "stored");
  assert.equal((await lib.put(localText, "imported")).status, "invalid");
  const imported = await lib.put(portableText, "imported");
  assert.equal(imported.status, "stored");
  const reopened = openBeltLibrary(options(root, { read }));
  assert.deepEqual(await reopened.get(saved.entry.id), saved.entry);
  assert.deepEqual(await reopened.get(imported.entry.id), imported.entry);
  assert.equal((await reopened.list()).entries.length, 2);
  const path = join(root, `${imported.entry.id}.json`);
  const record = JSON.parse(await readFile(path, "utf8"));
  record.text = localText;
  await writeFile(path, JSON.stringify(record));
  assert.equal(await reopened.get(imported.entry.id), undefined);
  assert.deepEqual((await reopened.list()).unreadable, [
    `${imported.entry.id}.json`,
  ]);
});

test("exists then replace publishes atomically and keeps only the current entry", async (t) => {
  const root = await sandbox(t);
  const lib = openBeltLibrary(options(root));
  const first = await lib.put(belt("sample", "1.0.0"), "imported");
  assert.equal(
    (await lib.put(belt("sample", "2.0.0"), "imported")).status,
    "exists",
  );
  const second = await lib.put(belt("sample", "2.0.0"), "imported", {
    replace: true,
  });
  assert.equal(second.status, "stored");
  assert.equal(second.entry.id, first.entry.id);
  assert.equal(second.entry.version, "2.0.0");
  assert.deepEqual(await readdir(root), [`${first.entry.id}.json`]);
  if (process.platform !== "win32") {
    assert.deepEqual(await stat(root).then((info) => info.mode & 0o777), 0o700);
    assert.deepEqual(
      await lstat(join(root, `${first.entry.id}.json`)).then(
        (info) => info.mode & 0o777,
      ),
      0o600,
    );
  }
});

test("invalid belt text creates no directory or file", async (t) => {
  const root = join(await sandbox(t), "not-created");
  const result = await openBeltLibrary(options(root)).put("bad", "saved");
  assert.equal(result.status, "invalid");
  await assert.rejects(readFile(root), { code: "ENOENT" });
});

test("failed write or sync leaves the old entry available", async (t) => {
  for (const stage of ["writeFile", "sync"]) {
    const root = await sandbox(t);
    const lib = openBeltLibrary(options(root));
    const old = await lib.put(belt("sample", "1.0.0"), "saved");
    const fs = {
      open: async (...args) => {
        const handle = await (await import("node:fs/promises")).open(...args);
        return new Proxy(handle, {
          get(target, prop) {
            if (prop === stage)
              return async () => {
                throw new Error(`failed ${stage}`);
              };
            const value = Reflect.get(target, prop, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      },
    };
    const failing = openBeltLibrary(options(root, { fs }));
    await assert.rejects(
      failing.put(belt("sample", "2.0.0"), "saved", { replace: true }),
      /failed/,
    );
    assert.deepEqual(await lib.get(old.entry.id), old.entry);
    assert.deepEqual(await readdir(root), [`${old.entry.id}.json`]);
  }
});

test("failed rename leaves the old entry available", async (t) => {
  const root = await sandbox(t);
  const lib = openBeltLibrary(options(root));
  const old = await lib.put(belt("sample", "1.0.0"), "saved");
  const failing = openBeltLibrary(
    options(root, {
      fs: {
        rename: async () => {
          throw new Error("failed rename");
        },
      },
    }),
  );
  await assert.rejects(
    failing.put(belt("sample", "2.0.0"), "saved", { replace: true }),
    /failed rename/,
  );
  assert.deepEqual(await lib.get(old.entry.id), old.entry);
  assert.deepEqual(await readdir(root), [`${old.entry.id}.json`]);
});

test("rejects damaged timestamps while accepting canonical ISO timestamps", async (t) => {
  const root = await sandbox(t);
  const lib = openBeltLibrary(options(root));
  const stored = await lib.put(belt("timestamp"), "saved");
  const path = join(root, `${stored.entry.id}.json`);
  const record = JSON.parse(await readFile(path, "utf8"));

  for (const timestamp of [
    "2026-01-02T03:04:05.000Z",
    "+010000-01-01T00:00:00.000Z",
  ]) {
    record.storedAt = timestamp;
    await writeFile(path, JSON.stringify(record));
    assert.equal((await lib.get(stored.entry.id))?.storedAt, timestamp);
    assert.equal((await lib.list()).entries.length, 1);
  }
  for (const timestamp of [
    "not-a-date",
    "2026-02-30T03:04:05.000Z",
    "2026-01-02T03:04:05Z",
    "2026-01-02T04:04:05.000+01:00",
    "",
    null,
  ]) {
    record.storedAt = timestamp;
    await writeFile(path, JSON.stringify(record));
    assert.equal(await lib.get(stored.entry.id), undefined);
    assert.deepEqual(await lib.list(), {
      entries: [],
      unreadable: [`${stored.entry.id}.json`],
    });
  }
});

test("list reports damaged, mismatched, and non regular files and sorts safely", async (t) => {
  const root = await sandbox(t);
  const lib = openBeltLibrary(options(root));
  const lower = await lib.put(belt("a"), "saved");
  const upper = await lib.put(belt("A"), "saved");
  const con = await lib.put(belt("CON"), "saved");
  assert.deepEqual(
    (await lib.list()).entries.map((entry) => entry.name),
    ["A", "CON", "a"],
  );
  await (
    await import("node:fs/promises")
  ).writeFile(join(root, `${lower.entry.id}.json`), "{");
  const badId = "f".repeat(64);
  await (
    await import("node:fs/promises")
  ).writeFile(
    join(root, `${badId}.json`),
    JSON.stringify({
      format: 1,
      origin: "saved",
      storedAt: "2026-01-02T03:04:05.000Z",
      text: belt("other"),
    }),
  );
  await mkdir(join(root, `${"e".repeat(64)}.json`));
  if (process.platform !== "win32") {
    await (
      await import("node:fs/promises")
    ).symlink(
      join(root, `${upper.entry.id}.json`),
      join(root, `${"d".repeat(64)}.json`),
    );
  }
  const result = await lib.list();
  assert.deepEqual(
    result.entries.map((entry) => entry.name),
    ["A", "CON"],
  );
  assert.deepEqual(
    result.unreadable.sort(),
    [
      `${badId}.json`,
      ...(process.platform === "win32" ? [] : [`${"d".repeat(64)}.json`]),
      `${"e".repeat(64)}.json`,
      `${lower.entry.id}.json`,
    ].sort(),
  );
  assert.equal(await lib.get("../x"), undefined);
  assert.equal(await lib.get("A".repeat(64)), undefined);
});
