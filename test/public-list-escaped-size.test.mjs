import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { PUBLIC_LIST_MAX_BYTES } from "../packages/core/src/public-list-limit.ts";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const srcDir = path.join(repoRoot, "packages", "core", "src");
const CLI_FILES = [
  "belt-list-cli.ts",
  "belt-list.ts",
  "public-belt-file.ts",
  "index-entry.ts",
  "belt-reader.ts",
  "belt.schema.json",
  "public-list-limit.ts",
  "write-belt-list.ts",
];
const BELT_READER_MAX_BYTES = 256 * 1024;
const ZERO_FINGERPRINT = `sha256:${"0".repeat(64)}`;

const ALPHA_BELT = [
  "format_version: 1",
  "name: alpha",
  "version: 1.0.0",
  "license: CC-BY-4.0",
  "items:",
  "  - kind: skill",
  "    name: starter",
  "    repo: github.com/example-org/skills",
  "    path: skills/starter",
  `    commit: ${"a".repeat(40)}`,
  "",
].join("\n");

function makeDenseBelt(name, serverCount, toolsPerServer) {
  const tools = Array.from(
    { length: toolsPerServer },
    (_, toolIndex) => `{name: t${toolIndex}, fingerprint: ${ZERO_FINGERPRINT}}`,
  ).join(", ");
  const items = Array.from(
    { length: serverCount },
    (_, serverIndex) =>
      `  - {kind: tool, server: s${serverIndex}, package: npm:tool@1.0.0, tools: [${tools}]}`,
  );
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    "license: CC-BY-4.0",
    "items:",
    ...items,
    "",
  ].join("\n");
}

async function withTempDir(fn) {
  const raw = await mkdtemp(path.join(os.tmpdir(), "public-list-size-"));
  const dir = await realpath(raw);
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function setupCliWorkspace(dir) {
  const copiedSrcDir = path.join(dir, "packages", "core", "src");
  const beltsDir = path.join(dir, "belts");
  await mkdir(copiedSrcDir, { recursive: true });
  await mkdir(beltsDir, { recursive: true });
  for (const file of CLI_FILES) {
    await copyFile(path.join(srcDir, file), path.join(copiedSrcDir, file));
  }
  return {
    cliPath: path.join(copiedSrcDir, "belt-list-cli.ts"),
    beltsDir,
    indexPath: path.join(beltsDir, "index.json"),
  };
}

function runCli(cwd, cliPath, args = []) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--experimental-strip-types", cliPath, ...args],
      { cwd },
      (error, stdout, stderr) => {
        const code =
          error === null ? 0 : typeof error.code === "number" ? error.code : 1;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

test("public list CLI preserves prior index when formatted output exceeds 5 MiB", async () => {
  await withTempDir(async (dir) => {
    const { cliPath, beltsDir, indexPath } = await setupCliWorkspace(dir);

    await writeFile(path.join(beltsDir, "alpha.yaml"), ALPHA_BELT, "utf8");
    const initialWrite = await runCli(dir, cliPath);
    assert.equal(initialWrite.code, 0, initialWrite.stderr);
    const initialCheck = await runCli(dir, cliPath, ["--check"]);
    assert.equal(initialCheck.code, 0, initialCheck.stderr);

    const priorBytes = await readFile(indexPath);
    assert.deepEqual((await readdir(beltsDir)).sort(), [
      "alpha.yaml",
      "index.json",
    ]);

    // Build densely grouped valid belt files whose individual sizes fit the
    // 256 KiB reader limit, whose compact JSON stays under 5 MiB, and whose
    // pretty-printed JSON exceeds 5 MiB.
    const denseFiles = [];
    let compactBytes = 0;
    let formattedBytes = 0;
    const sampleDenseText = makeDenseBelt("dense-00", 45, 50);
    const sampleBuilt = buildBeltList([
      { name: "dense-00.yaml", text: sampleDenseText },
    ]);
    assert.equal(sampleBuilt.ok, true);
    const perBeltCompactBytes = Buffer.byteLength(
      JSON.stringify(sampleBuilt.list.belts[0]),
      "utf8",
    );
    const perBeltFormattedBytes = Buffer.byteLength(
      JSON.stringify(sampleBuilt.list.belts[0], null, 2),
      "utf8",
    );

    const batchCount = 15;
    for (let i = 0; i < batchCount; i += 1) {
      const name = `dense-${String(i).padStart(2, "0")}`;
      const text = makeDenseBelt(name, 45, 50);
      const fileBytes = Buffer.byteLength(text, "utf8");
      assert.ok(
        fileBytes < BELT_READER_MAX_BYTES,
        `${name}.yaml (${fileBytes} bytes) must fit the belt reader limit`,
      );
      denseFiles.push({ name: `${name}.yaml`, text });
      compactBytes += perBeltCompactBytes;
      formattedBytes += perBeltFormattedBytes;
    }

    assert.ok(
      compactBytes < PUBLIC_LIST_MAX_BYTES,
      `compact batch (${compactBytes} bytes) should stay under 5 MiB`,
    );
    assert.ok(
      formattedBytes > PUBLIC_LIST_MAX_BYTES,
      `formatted batch (${formattedBytes} bytes) should exceed 5 MiB`,
    );

    // Confirm the first dense file parses cleanly on its own.
    const singleCheck = buildBeltList([denseFiles[0]]);
    assert.equal(singleCheck.ok, true);

    for (const file of denseFiles) {
      await writeFile(path.join(beltsDir, file.name), file.text, "utf8");
    }

    const expectedNames = [
      "alpha.yaml",
      ...denseFiles.map((file) => file.name),
      "index.json",
    ].sort();

    const overLimitCheck = await runCli(dir, cliPath, ["--check"]);
    assert.notEqual(overLimitCheck.code, 0);
    assert.match(overLimitCheck.stderr, /belts\/index\.json/);
    assert.match(overLimitCheck.stderr, /5 MiB/);
    assert.deepEqual(await readFile(indexPath), priorBytes);
    assert.deepEqual((await readdir(beltsDir)).sort(), expectedNames);

    const overLimitWrite = await runCli(dir, cliPath);
    assert.notEqual(overLimitWrite.code, 0);
    assert.match(overLimitWrite.stderr, /belts\/index\.json/);
    assert.match(overLimitWrite.stderr, /5 MiB/);
    assert.deepEqual(await readFile(indexPath), priorBytes);
    assert.deepEqual((await readdir(beltsDir)).sort(), expectedNames);

    // Reduce the batch back under the limit and regenerate + check.
    for (const file of denseFiles.slice(1)) {
      await rm(path.join(beltsDir, file.name));
    }

    const reducedWrite = await runCli(dir, cliPath);
    assert.equal(reducedWrite.code, 0, reducedWrite.stderr);
    assert.equal(reducedWrite.stderr, "");

    const updatedBytes = await readFile(indexPath);
    assert.notDeepEqual(updatedBytes, priorBytes);
    assert.ok(updatedBytes.byteLength <= PUBLIC_LIST_MAX_BYTES);

    const parsed = JSON.parse(updatedBytes.toString("utf8"));
    assert.equal(parsed.list_version, 1);
    assert.deepEqual(
      parsed.belts.map((entry) => entry.file),
      ["belts/alpha.yaml", "belts/dense-00.yaml"],
    );

    const reducedCheck = await runCli(dir, cliPath, ["--check"]);
    assert.equal(reducedCheck.code, 0, reducedCheck.stderr);
    assert.equal(reducedCheck.stderr, "");
    assert.deepEqual((await readdir(beltsDir)).sort(), [
      "alpha.yaml",
      "dense-00.yaml",
      "index.json",
    ]);
  });
});
