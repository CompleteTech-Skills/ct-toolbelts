import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { supportsNode } from "../packages/core/src/runtime.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("supportsNode checks stable Node.js version boundaries", () => {
  assert.equal(supportsNode("22.18.99"), false);
  assert.equal(supportsNode("22.19.0"), true);
  assert.equal(supportsNode("22.19.1"), true);
  assert.equal(supportsNode("23.0.0"), true);
  assert.equal(supportsNode("24.0.0"), true);
  assert.equal(supportsNode("22.19.0-rc.1"), false);
  assert.equal(supportsNode("v22.19.0"), false);
  assert.equal(supportsNode("22.19"), false);
  assert.equal(supportsNode("022.19.0"), false);
  assert.equal(supportsNode("22.x.0"), false);
  assert.equal(supportsNode("22.19.9007199254740992"), false);
});

test("the current Node.js release meets the runtime predicate", () => {
  assert.equal(supportsNode(process.versions.node), true);
});

test("the manifest declares the supported Node.js floor", async () => {
  const manifestPath = join(root, "package.json");
  const manifestText = await readFile(manifestPath, "utf8");
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.engines.node, ">=22.19.0");
});

test("the documented repository layout is present", async () => {
  const paths = [
    "belts",
    "docs",
    "packages/core/src",
    "packages/connectors/src",
    "packages/server/src",
    "packages/picker/src",
    "packages/adapters/claude-code/src",
    "packages/adapters/codex/src",
    "packages/adapters/antigravity/src",
    "packages/adapters/pi/src",
  ];
  for (const path of paths) {
    const fullPath = join(root, path);
    let details;
    try {
      details = await stat(fullPath);
    } catch (error) {
      assert.fail(`Expected directory ${path} to exist: ${error.message}`);
    }
    assert.ok(details.isDirectory(), `Expected ${path} to be a directory`);
  }
});
