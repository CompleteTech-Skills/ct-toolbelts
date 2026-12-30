import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  nodeSettingsFiles,
  openSettingsFile,
  SettingsFileError,
} from "../packages/core/src/settings-file.ts";

async function makeTempDir(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-settings-file-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function checkStringList(value) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`Expected string list, got ${JSON.stringify(value)}`);
  }
  return [...value];
}

function memoryFiles() {
  const store = new Map();
  const locks = new Map();
  let writes = 0;
  return {
    store,
    get writes() {
      return writes;
    },
    api: {
      async read(path) {
        return store.has(path) ? store.get(path) : null;
      },
      async replace(path, text) {
        writes++;
        store.set(path, text);
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((resolve) => {
          release = resolve;
        });
        locks.set(path, current);
        await previous;
        try {
          return await action();
        } finally {
          if (locks.get(path) === current) locks.delete(path);
          release();
        }
      },
    },
  };
}

test("relative path throws TypeError", async (t) => {
  const files = memoryFiles().api;
  assert.throws(
    () =>
      openSettingsFile({
        path: "relative/settings.json",
        files,
        check: checkStringList,
        empty: [],
      }),
    TypeError,
  );

  const real = nodeSettingsFiles();
  await t.test("nodeSettingsFiles rejects relative paths", async () => {
    await assert.rejects(() => real.read("settings.json"), TypeError);
    await assert.rejects(
      () => real.replace("settings.json", "{}\n"),
      TypeError,
    );
    await assert.rejects(
      () => real.withLock("settings.json", async () => 1),
      TypeError,
    );
  });
});

test("missing file returns empty value", async (t) => {
  const dir = await makeTempDir(t);
  const path = join(dir, "missing", "settings.json");
  const settings = openSettingsFile({
    path,
    files: nodeSettingsFiles(),
    check: checkStringList,
    empty: [],
  });
  assert.deepEqual(await settings.read(), []);
});

test("in-place update does not change the empty value after file removal", async (t) => {
  const dir = await makeTempDir(t);
  const path = join(dir, "settings.json");
  const empty = [];
  const settings = openSettingsFile({
    path,
    files: nodeSettingsFiles(),
    check: checkStringList,
    empty,
  });

  await settings.update((items) => {
    items.push("approved-A");
    return items;
  });
  await rm(path);

  assert.deepEqual(await settings.read(), []);
  assert.deepEqual(empty, []);
});

test("round trip writes format 1 JSON with trailing newline", async (t) => {
  const dir = await makeTempDir(t);
  const path = join(dir, "nested", "settings.json");
  const settings = openSettingsFile({
    path,
    files: nodeSettingsFiles(),
    check: checkStringList,
    empty: [],
  });

  const saved = await settings.update((items) => [...items, "alpha", "beta"]);
  assert.deepEqual(saved, ["alpha", "beta"]);
  assert.deepEqual(await settings.read(), ["alpha", "beta"]);

  const raw = await readFile(path, "utf8");
  assert.equal(raw, '{"format":1,"value":["alpha","beta"]}\n');
});

test(
  "replacement settings files stay owner-only on POSIX",
  {
    skip: process.platform === "win32",
  },
  async (t) => {
    const dir = await makeTempDir(t);
    const path = join(dir, "settings.json");
    const settings = openSettingsFile({
      path,
      files: nodeSettingsFiles(),
      check: checkStringList,
      empty: [],
    });

    await settings.update(() => ["first"]);
    assert.equal((await stat(path)).mode & 0o777, 0o600);

    await settings.update((items) => [...items, "second"]);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  },
);

test("reads CRLF-terminated file cleanly", async (t) => {
  const dir = await makeTempDir(t);
  const path = join(dir, "settings.json");
  await writeFile(path, '{"format":1,"value":["win"]}\r\n', "utf8");
  const settings = openSettingsFile({
    path,
    files: nodeSettingsFiles(),
    check: checkStringList,
    empty: [],
  });
  assert.deepEqual(await settings.read(), ["win"]);
});

test("removal is seen immediately by a second reader (no cache)", async (t) => {
  const dir = await makeTempDir(t);
  const path = join(dir, "settings.json");
  const first = openSettingsFile({
    path,
    files: nodeSettingsFiles(),
    check: checkStringList,
    empty: [],
  });
  const second = openSettingsFile({
    path,
    files: nodeSettingsFiles(),
    check: checkStringList,
    empty: [],
  });

  await first.update(() => ["keep", "remove-me"]);
  assert.deepEqual(await second.read(), ["keep", "remove-me"]);

  await first.update((items) => items.filter((item) => item !== "remove-me"));
  assert.deepEqual(await second.read(), ["keep"]);
  assert.deepEqual(await first.read(), ["keep"]);
});

test("damaged JSON, wrong format, and extra or missing keys throw SettingsFileError without leaking content or overwriting", async (t) => {
  const secret = "SECRET-MARKER-VALUE";
  const cases = [
    ["bad json", `{not valid ${secret}`],
    ["array root", `["${secret}"]\n`],
    ["null root", "null\n"],
    ["missing value", '{"format":1}\n'],
    ["missing format", `{"value":["${secret}"]}\n`],
    ["extra key", `{"format":1,"value":["${secret}"],"extra":true}\n`],
    ["wrong format", `{"format":2,"value":["${secret}"]}\n`],
    ["string format", `{"format":"1","value":["${secret}"]}\n`],
    ["check failure", `{"format":1,"value":["${secret}",42]}\n`],
  ];

  for (const [label, body] of cases) {
    await t.test(label, async () => {
      const dir = await makeTempDir(t);
      const path = join(dir, "settings.json");
      await writeFile(path, body, "utf8");
      const settings = openSettingsFile({
        path,
        files: nodeSettingsFiles(),
        check: checkStringList,
        empty: [],
      });

      await assert.rejects(
        () => settings.read(),
        (err) => {
          assert.ok(err instanceof SettingsFileError);
          assert.ok(err.message.includes(path));
          assert.ok(!err.message.includes(secret));
          return true;
        },
      );

      await assert.rejects(
        () => settings.update((items) => [...items, "new"]),
        (err) => {
          assert.ok(err instanceof SettingsFileError);
          assert.ok(err.message.includes(path));
          assert.ok(!err.message.includes(secret));
          return true;
        },
      );

      assert.equal(await readFile(path, "utf8"), body);
    });
  }
});

test("failing check or change during update writes nothing", async () => {
  const mem = memoryFiles();
  const path = join(tmpdir(), "ct-settings-memory.json");
  const settings = openSettingsFile({
    path,
    files: mem.api,
    check: checkStringList,
    empty: [],
  });

  await settings.update(() => ["initial"]);
  const beforeWrites = mem.writes;
  const beforeText = mem.store.get(path);

  await assert.rejects(
    () => settings.update(() => ["valid", 123]),
    (err) => {
      assert.ok(err instanceof SettingsFileError);
      assert.ok(err.message.includes(path));
      assert.ok(!err.message.includes("123"));
      return true;
    },
  );
  assert.equal(mem.writes, beforeWrites);
  assert.equal(mem.store.get(path), beforeText);

  await assert.rejects(
    () =>
      settings.update(() => {
        throw new Error("change failed");
      }),
    /change failed/,
  );
  assert.equal(mem.writes, beforeWrites);
  assert.equal(mem.store.get(path), beforeText);
});

test("parallel updates both survive and leave no temporary or lock files", async (t) => {
  const dir = await makeTempDir(t);
  const path = join(dir, "settings.json");
  const settings = openSettingsFile({
    path,
    files: nodeSettingsFiles(),
    check: checkStringList,
    empty: [],
  });

  await Promise.all([
    settings.update((items) => [...items, "one"]),
    settings.update((items) => [...items, "two"]),
  ]);

  const result = await settings.read();
  assert.deepEqual([...result].sort(), ["one", "two"]);
  assert.deepEqual(await readdir(dir), ["settings.json"]);
});

test("replace leaves no temporary file on failure", async (t) => {
  const dir = await makeTempDir(t);
  const path = join(dir, "target-is-dir");
  await mkdir(path);
  const files = nodeSettingsFiles();

  await assert.rejects(() => files.replace(path, '{"format":1,"value":[]}\n'));
  assert.deepEqual(await readdir(dir), ["target-is-dir"]);
});

test("existing lock folder fails closed with SettingsFileError", async (t) => {
  const dir = await makeTempDir(t);
  const path = join(dir, "settings.json");
  const lock = `${path}.lock`;
  const initial = '{"format":1,"value":["keep"]}\n';
  await writeFile(path, initial, "utf8");
  await mkdir(lock);

  const settings = openSettingsFile({
    path,
    files: nodeSettingsFiles(),
    check: checkStringList,
    empty: [],
  });

  await assert.rejects(
    () => settings.update((items) => [...items, "blocked"]),
    (err) => {
      assert.ok(err instanceof SettingsFileError);
      assert.ok(err.message.includes(path));
      return true;
    },
  );

  assert.equal(await readFile(path, "utf8"), initial);
  assert.ok((await stat(lock)).isDirectory());
});

test("symbolic link target is refused on read and replace", async (t) => {
  const dir = await makeTempDir(t);
  const target = join(dir, "target.json");
  const linkPath = join(dir, "link.json");
  await writeFile(target, '{"format":1,"value":["real"]}\n', "utf8");

  try {
    await symlink(target, linkPath);
  } catch (error) {
    const code = error?.code;
    if (code === "EPERM" || code === "EACCES" || code === "ENOSYS") {
      t.skip(`symlink creation refused: ${code}`);
      return;
    }
    throw error;
  }

  const files = nodeSettingsFiles();
  await assert.rejects(
    () => files.read(linkPath),
    (err) => err instanceof SettingsFileError && err.message.includes(linkPath),
  );
  await assert.rejects(
    () => files.replace(linkPath, '{"format":1,"value":["overwritten"]}\n'),
    (err) => err instanceof SettingsFileError && err.message.includes(linkPath),
  );
  assert.equal(
    await readFile(target, "utf8"),
    '{"format":1,"value":["real"]}\n',
  );
});
