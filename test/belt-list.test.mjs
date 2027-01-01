import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const beltsFolder = path.join(repoRoot, "belts");
const indexPath = path.join(beltsFolder, "index.json");
const cliPath = path.join(
  repoRoot,
  "packages",
  "core",
  "src",
  "belt-list-cli.ts",
);

const SKILL_BELT_ALPHA = [
  "format_version: 1",
  "name: alpha",
  "version: 1.0.0",
  "description: Alpha belt",
  "license: CC-BY-4.0",
  "tasks:",
  "  - build",
  "category: web",
  "items:",
  "  - kind: skill",
  "    name: site-review",
  "    repo: github.com/example-org/skills",
  "    path: skills/site-review",
  '    commit: "0123456789abcdef0123456789abcdef01234567"',
  "    found_on:",
  "      - skills.sh",
  "",
].join("\n");

const TOOL_BELT_BETA = [
  "items:",
  "  - tools:",
  "      - fingerprint: sha256:" + "a".repeat(64),
  "        name: search",
  "    url: https://example.com/mcp",
  "    server: docs-server",
  "    kind: tool",
  "version: 2.1.0",
  "license: CC-BY-4.0",
  "name: Beta",
  "format_version: 1",
  "",
].join("\n");

async function withTempDir(fn) {
  const raw = await mkdtemp(path.join(os.tmpdir(), "belt-list-test-"));
  const dir = await realpath(raw);
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("committed belts/index.json matches the real belts folder", async () => {
  const files = await readBeltFolder(beltsFolder);
  const built = buildBeltList(files);
  assert.equal(built.ok, true);
  const committed = await readFile(indexPath, "utf8");
  assert.equal(isListCurrent(committed, built.text), true);
});

test("empty folder builds a version 1 empty list", () => {
  const result = buildBeltList([]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.list, { list_version: 1, belts: [] });
  assert.equal(result.text, '{\n  "list_version": 1,\n  "belts": []\n}\n');
});

test("input order does not matter, sorts by code unit, and uses explicit key order", () => {
  const first = buildBeltList([
    { name: "alpha.yaml", text: SKILL_BELT_ALPHA },
    { name: "Beta.yaml", text: TOOL_BELT_BETA },
  ]);
  const second = buildBeltList([
    { name: "Beta.yaml", text: TOOL_BELT_BETA },
    { name: "alpha.yaml", text: SKILL_BELT_ALPHA },
  ]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(first.text, second.text);
  assert.deepEqual(
    first.list.belts.map((entry) => entry.file),
    ["belts/Beta.yaml", "belts/alpha.yaml"],
  );
  assert.deepEqual(Object.keys(first.list), ["list_version", "belts"]);
  assert.deepEqual(Object.keys(first.list.belts[0]), [
    "file",
    "sha256",
    "belt",
  ]);
  assert.deepEqual(Object.keys(first.list.belts[0].belt), [
    "format_version",
    "name",
    "version",
    "license",
    "items",
  ]);
  assert.deepEqual(Object.keys(first.list.belts[0].belt.items[0]), [
    "kind",
    "server",
    "url",
    "tools",
  ]);
  assert.deepEqual(Object.keys(first.list.belts[0].belt.items[0].tools[0]), [
    "name",
    "fingerprint",
  ]);
  assert.deepEqual(Object.keys(first.list.belts[1].belt), [
    "format_version",
    "name",
    "version",
    "description",
    "license",
    "tasks",
    "category",
    "items",
  ]);
  assert.deepEqual(Object.keys(first.list.belts[1].belt.items[0]), [
    "kind",
    "name",
    "repo",
    "path",
    "commit",
    "found_on",
  ]);
});

test("LF and CRLF produce identical hash and list output", () => {
  const lfText = SKILL_BELT_ALPHA;
  const crlfText = SKILL_BELT_ALPHA.replaceAll("\n", "\r\n");
  const expectedSha = createHash("sha256").update(lfText, "utf8").digest("hex");

  const lf = buildBeltList([{ name: "alpha.yaml", text: lfText }]);
  const crlf = buildBeltList([{ name: "alpha.yaml", text: crlfText }]);
  assert.equal(lf.ok, true);
  assert.equal(crlf.ok, true);
  assert.equal(lf.list.belts[0].sha256, expectedSha);
  assert.equal(crlf.list.belts[0].sha256, expectedSha);
  assert.equal(lf.text, crlf.text);
  assert.equal(
    isListCurrent(lf.text.replaceAll("\n", "\r\n"), crlf.text),
    true,
  );
});

test("bad belt, wrong name, addressless server, and case clash are refused", () => {
  const badBelt = "format_version: 2\nname: bad\nversion: nope\nitems: []\n";
  const badResult = buildBeltList([
    { name: "alpha.yaml", text: SKILL_BELT_ALPHA },
    { name: "bad.yaml", text: badBelt },
  ]);
  assert.equal(badResult.ok, false);
  assert.ok(badResult.problems.length >= 2);
  assert.ok(
    badResult.problems.every(
      (p) => p.file === "belts/bad.yaml" && /line \d+/.test(p.message),
    ),
  );

  const wrongName = buildBeltList([
    { name: "other.yaml", text: SKILL_BELT_ALPHA },
  ]);
  assert.equal(wrongName.ok, false);
  assert.match(wrongName.problems[0].message, /match its file name/i);

  const addresslessServer = [
    "format_version: 1",
    "name: no-origin",
    "version: 1.0.0",
    "items:",
    "  - kind: tool",
    "    server: local-only",
    "    tools:",
    "      - name: ping",
    "        fingerprint: sha256:" + "b".repeat(64),
    "",
  ].join("\n");
  const noOriginResult = buildBeltList([
    { name: "no-origin.yaml", text: addresslessServer },
  ]);
  assert.equal(noOriginResult.ok, false);
  assert.match(noOriginResult.problems[0].message, /line \d+/);

  const caseClash = buildBeltList([
    { name: "alpha.yaml", text: SKILL_BELT_ALPHA },
    {
      name: "Alpha.yaml",
      text: SKILL_BELT_ALPHA.replace("name: alpha", "name: Alpha"),
    },
  ]);
  assert.equal(caseClash.ok, false);
  assert.match(caseClash.problems[0].message, /case/i);
});

test("edited belt is not current", () => {
  const original = buildBeltList([
    { name: "alpha.yaml", text: SKILL_BELT_ALPHA },
  ]);
  const edited = buildBeltList([
    {
      name: "alpha.yaml",
      text: SKILL_BELT_ALPHA.replace("1.0.0", "1.0.1"),
    },
  ]);
  assert.equal(original.ok, true);
  assert.equal(edited.ok, true);
  assert.equal(isListCurrent(original.text, edited.text), false);
});

test("readBeltFolder ignores metadata files and throws on stray file, folder, symlink, and invalid UTF-8", async () => {
  await withTempDir(async (dir) => {
    await writeFile(path.join(dir, ".gitkeep"), "", "utf8");
    await writeFile(path.join(dir, "LICENSING.md"), "# license\n", "utf8");
    await writeFile(path.join(dir, "index.json"), "{}\n", "utf8");
    await writeFile(path.join(dir, "alpha.yaml"), SKILL_BELT_ALPHA, "utf8");

    const files = await readBeltFolder(dir);
    assert.deepEqual(
      files.map((f) => f.name),
      ["alpha.yaml"],
    );
  });

  await withTempDir(async (dir) => {
    await writeFile(path.join(dir, "notes.txt"), "stray\n", "utf8");
    await assert.rejects(() => readBeltFolder(dir), /Unexpected file/);
  });

  await withTempDir(async (dir) => {
    await mkdir(path.join(dir, "nested"));
    await assert.rejects(() => readBeltFolder(dir), /Subfolder/);
  });

  await withTempDir(async (dir) => {
    const target = path.join(dir, "target.yaml");
    await writeFile(target, SKILL_BELT_ALPHA, "utf8");
    await symlink(target, path.join(dir, "link.yaml"));
    await assert.rejects(() => readBeltFolder(dir), /Symbolic link/);
  });

  await withTempDir(async (dir) => {
    await writeFile(
      path.join(dir, "alpha.yaml"),
      Buffer.from([0x66, 0x6f, 0xff, 0xfe]),
    );
    await assert.rejects(() => readBeltFolder(dir), /UTF-8/);
  });
});

test("CLI --check succeeds on current list and rejects unknown arguments", async () => {
  await execFileAsync(process.execPath, [
    "--experimental-strip-types",
    cliPath,
    "--check",
  ]);

  await assert.rejects(
    () =>
      execFileAsync(process.execPath, [
        "--experimental-strip-types",
        cliPath,
        "--bogus",
      ]),
    (err) => err.code === 1 && /Usage:/.test(err.stderr),
  );
});
