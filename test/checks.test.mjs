import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("npm test discovers top-level and nested tests but skips helpers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "toolbelts-tests-"));
  try {
    const manifest = JSON.parse(
      await readFile(join(root, "package.json"), "utf8"),
    );
    manifest.scripts.test = manifest.scripts.test.replace(
      "--test ",
      "--test --test-concurrency=1 ",
    );
    await writeFile(join(dir, "package.json"), JSON.stringify(manifest));
    await mkdir(join(dir, "test", "nested"), { recursive: true });
    await writeFile(
      join(dir, "test", "foundation.test.mjs"),
      "// passing fixture\n",
    );
    await writeFile(
      join(dir, "test", "helper.mjs"),
      'throw new Error("helper ran");\n',
    );
    for (const name of ["top.test.mjs", "nested/deep.test.mjs"]) {
      const file = join(dir, "test", name);
      await writeFile(
        file,
        'import assert from "node:assert/strict"; assert.fail("discovered fixture");\n',
      );
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const result = spawnSync("npm test", {
        cwd: dir,
        env,
        encoding: "utf8",
        shell: true,
      });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stdout + result.stderr, /discovered fixture/);
      assert.doesNotMatch(result.stdout + result.stderr, /helper ran/);
      await rm(file);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("workflow YAML stays LF on an autocrlf checkout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "toolbelts-checkout-"));
  try {
    const source = join(dir, "source");
    const checkout = join(dir, "checkout");
    await mkdir(join(source, ".github", "workflows"), { recursive: true });
    await mkdir(checkout);
    await writeFile(
      join(source, ".gitattributes"),
      await readFile(join(root, ".gitattributes")),
    );
    await writeFile(
      join(source, ".github", "workflows", "checks.yml"),
      await readFile(join(root, ".github", "workflows", "checks.yml")),
    );
    const git = (...args) => execFileSync("git", args, { cwd: source });
    git("init", "-q");
    git("-c", "core.autocrlf=true", "add", ".");
    git(
      "-c",
      "core.autocrlf=true",
      "checkout-index",
      "--all",
      `--prefix=${checkout}/`,
    );
    const workflow = await readFile(
      join(checkout, ".github", "workflows", "checks.yml"),
      "utf8",
    );
    assert.ok(workflow.includes("\n"));
    assert.ok(!workflow.includes("\r\n"), "workflow must use LF");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
