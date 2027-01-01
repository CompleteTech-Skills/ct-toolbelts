import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { lockedUpdate } from "../packages/core/src/locked-update.ts";

const source = new URL("../packages/core/src/locked-update.ts", import.meta.url)
  .href;
async function newFile(t, text) {
  const root = await fs.mkdtemp(join(tmpdir(), "ct-lock-"));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const path = join(root, "data", "list.txt");
  await fs.mkdir(dirname(path));
  if (text !== undefined) await fs.writeFile(path, text);
  return path;
}
const add = (line) => (text) => `${text ?? ""}${line}\n`;
const left = (path) => fs.readdir(dirname(path));

test("saves from several programs at once are all kept", async (t) => {
  const path = await newFile(t);
  const names = ["a", "b", "c", "d"];
  const script = `
    import { lockedUpdate } from ${JSON.stringify(source)};
    const [path, name] = process.argv.slice(1);
    for (let i = 0; i < 10; i++)
      await lockedUpdate(path, (text = "") => text + name + i + "\\n");`;
  await Promise.all(
    names.map((name) => {
      const args = ["--experimental-strip-types", "--input-type=module", "-e"];
      const child = spawn(process.execPath, [...args, script, path, name], {
        stdio: ["ignore", "ignore", "inherit"],
      });
      return new Promise((resolve, reject) =>
        child.once("exit", (code) =>
          code === 0 ? resolve() : reject(new Error(`exit ${code}`)),
        ),
      );
    }),
  );
  const lines = (await fs.readFile(path, "utf8")).trim().split("\n");
  assert.deepEqual(
    lines.sort(),
    names.flatMap((name) => Array.from({ length: 10 }, (_, i) => name + i)),
  );
  assert.deepEqual(await left(path), ["list.txt"]);
});

test("a lock lost at any moment before the save never undoes a newer save", async (t) => {
  // The other program takes over right before each step that changes a file.
  const real = { rename: fs.rename, writeFile: fs.writeFile };
  t.after(() => {
    Object.assign(fs, real);
    syncBuiltinESMExports();
  });
  for (const step of ["change", "writeFile", "rename"]) {
    const path = await newFile(t, "old\n");
    let taken = false;
    const takeOver = async () => {
      if (taken) return;
      taken = true;
      await lockedUpdate(path, add("newer"), { staleMs: -1 });
    };
    for (const name of ["writeFile", "rename"])
      fs[name] = async (...args) => {
        const saving =
          name === "rename" ? args[1] === path : args[2]?.flag === "r+";
        if (name === step && saving) await takeOver();
        return real[name](...args);
      };
    syncBuiltinESMExports();
    await lockedUpdate(path, async (text) => {
      if (step === "change") await takeOver();
      return add("mine")(text);
    });
    assert.ok(taken, step);
    assert.equal(await fs.readFile(path, "utf8"), "old\nnewer\nmine\n", step);
    assert.deepEqual(await left(path), ["list.txt"]);
  }
});

test("a lock that another program still holds is left alone", async (t) => {
  const path = await newFile(t, "old\n");
  await fs.mkdir(`${path}.lock`);
  await fs.writeFile(join(`${path}.lock`, "other"), "");
  await assert.rejects(
    lockedUpdate(path, add("mine"), { waitMs: 50 }),
    /Another program is still saving\. Nothing was saved/,
  );
  assert.equal(await fs.readFile(path, "utf8"), "old\n");
  assert.deepEqual(await fs.readdir(`${path}.lock`), ["other"]);
  assert.deepEqual(await left(path), ["list.txt", "list.txt.lock"]);
});

test("what a stopped program left behind does not block a save", async (t) => {
  const old = new Date(Date.now() - 60_000);
  for (const kind of ["holder", "empty folder", "plain file"]) {
    const path = await newFile(t, "old\n");
    const lock = `${path}.lock`;
    if (kind === "plain file") {
      await fs.writeFile(lock, "");
      await fs.utimes(lock, old, old);
    } else await fs.mkdir(lock);
    if (kind === "holder") {
      await fs.writeFile(join(lock, "stopped"), "half a fi");
      await fs.utimes(join(lock, "stopped"), old, old);
    }
    await lockedUpdate(path, add("mine"));
    assert.equal(await fs.readFile(path, "utf8"), "old\nmine\n", kind);
    assert.deepEqual(await left(path), ["list.txt"], kind);
  }
});

test("a change that fails saves nothing and gives the lock back", async (t) => {
  const path = await newFile(t, "old\n");
  await assert.rejects(
    lockedUpdate(path, () => {
      throw new Error("damaged");
    }),
    /damaged/,
  );
  assert.equal(await fs.readFile(path, "utf8"), "old\n");
  assert.deepEqual(await left(path), ["list.txt"]);
});
