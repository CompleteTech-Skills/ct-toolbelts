import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const contributingPath = join(root, "CONTRIBUTING.md");
const templatePath = join(root, ".github", "pull_request_template.md");
const packageJsonPath = join(root, "package.json");

function extractYamlBlocks(markdown) {
  const blocks = [];
  const pattern = /```ya?ml[ \t]*\r?\n([\s\S]*?)```/g;
  let match;
  while ((match = pattern.exec(markdown)) !== null) {
    blocks.push(match[1]);
  }
  return blocks;
}

function extractRelativeLinks(markdown) {
  const links = [];
  const pattern = /\[[^\]]*\]\(([^)]+)\)/g;
  let match;
  while ((match = pattern.exec(markdown)) !== null) {
    const raw = match[1].trim();
    if (
      !raw ||
      raw.startsWith("#") ||
      raw.startsWith("http://") ||
      raw.startsWith("https://") ||
      raw.startsWith("mailto:")
    ) {
      continue;
    }
    const target = raw.split("#")[0];
    if (target) links.push(target);
  }
  return links;
}

function extractNpmRunScripts(markdown) {
  const scripts = [];
  const pattern = /\bnpm\s+run\s+([a-zA-Z0-9:_-]+)/g;
  let match;
  while ((match = pattern.exec(markdown)) !== null) {
    scripts.push(match[1]);
  }
  return scripts;
}

test("CONTRIBUTING.md stays under 130 lines", async () => {
  const text = await readFile(contributingPath, "utf8");
  const lines = text.split(/\r?\n/);
  assert.ok(
    lines.length < 130,
    `Expected CONTRIBUTING.md under 130 lines, got ${lines.length}`,
  );
});

test("example belt passes readBelt in portable mode", async () => {
  const text = await readFile(contributingPath, "utf8");
  const blocks = extractYamlBlocks(text);
  assert.equal(blocks.length, 1, "Expected exactly one YAML example block");

  const result = readBelt(blocks[0], "portable");
  assert.equal(
    result.ok,
    true,
    result.ok ? "" : JSON.stringify(result.problems, null, 2),
  );
  if (!result.ok) return;

  assert.equal(result.belt.license, "CC-BY-4.0");
  const skills = result.belt.items.filter((item) => item.kind === "skill");
  const tools = result.belt.items.filter((item) => item.kind === "tool");
  assert.equal(skills.length, 1, "Expected one skill in the example belt");
  assert.equal(tools.length, 1, "Expected one tool server in the example belt");

  assert.match(skills[0].repo, /^github\.com\/[a-z0-9-]+\/[a-z0-9._-]+$/);
  assert.match(skills[0].commit, /^[0-9a-f]{40}$/);
  assert.ok(
    tools[0].package,
    "Expected the example tool server to use package",
  );
  assert.ok(tools[0].tools.length >= 1, "Expected at least one tool entry");
  assert.match(tools[0].tools[0].fingerprint, /^sha256:[0-9a-f]{64}$/);
  assert.match(text, /made[- ]up/i);
});

test("relative links in CONTRIBUTING.md and PR template exist", async () => {
  for (const filePath of [contributingPath, templatePath]) {
    const text = await readFile(filePath, "utf8");
    const links = extractRelativeLinks(text);
    const baseDir = dirname(filePath);
    for (const link of links) {
      const target = resolve(baseDir, link);
      await assert.doesNotReject(
        () => access(target),
        `Broken relative link "${link}" in ${filePath}`,
      );
    }
  }
});

test("both files name CC BY 4.0", async () => {
  const contributing = await readFile(contributingPath, "utf8");
  const template = await readFile(templatePath, "utf8");
  assert.match(contributing, /CC BY 4\.0/);
  assert.match(template, /CC BY 4\.0/);
});

test("CONTRIBUTING.md states what the check does not cover", async () => {
  const text = await readFile(contributingPath, "utf8");
  assert.match(text, /what a skill tells an agent to do/i);
  assert.match(text, /pass never means safe/i);
  assert.match(text, /#128/);
});

test("every npm run command in both files exists in package.json", async () => {
  const pkg = JSON.parse(await readFile(packageJsonPath, "utf8"));
  const knownScripts = Object.keys(pkg.scripts ?? {});
  for (const filePath of [contributingPath, templatePath]) {
    const text = await readFile(filePath, "utf8");
    const commands = extractNpmRunScripts(text);
    for (const script of commands) {
      assert.ok(
        knownScripts.includes(script),
        `Unknown npm script "${script}" in ${filePath}`,
      );
    }
  }
});

test("PR template includes contributor and reviewer checklists", async () => {
  const template = await readFile(templatePath, "utf8");
  assert.match(template, /what changed/i);
  assert.match(template, /contributor checklist/i);
  assert.match(template, /reviewer checklist/i);
  assert.match(template, /SKILL\.md/);
});
