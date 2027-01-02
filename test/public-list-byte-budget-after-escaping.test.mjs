import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { checkPublicBelt } from "../packages/core/src/public-belt-file.ts";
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
const SAMPLE_COMMIT = "0123456789abcdef0123456789abcdef01234567";

function sha256Normalized(text) {
  return createHash("sha256")
    .update(text.replaceAll("\r\n", "\n"), "utf8")
    .digest("hex");
}

function measureUtf8Bytes(text) {
  return Buffer.byteLength(text, "utf8");
}

function independentSerializedBytes(list) {
  return measureUtf8Bytes(`${JSON.stringify(list, null, 2)}\n`);
}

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
  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name}`,
      "version: 1.0.0",
      "license: CC-BY-4.0",
      "items:",
      ...items,
      "",
    ].join("\n"),
  };
}

function escapeJsonUnicode(value) {
  return JSON.stringify(value).replace(/[\u0080-\uffff]/g, (ch) => {
    const code = ch.charCodeAt(0).toString(16).padStart(4, "0");
    return `\\u${code}`;
  });
}

function makeTargetBeltYamlDoubleQuoted(name, description) {
  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name}`,
      "version: 1.0.0",
      `description: ${JSON.stringify(description)}`,
      "license: CC-BY-4.0",
      "items:",
      "  - kind: skill",
      `    name: ${name}`,
      "    repo: github.com/example-org/synthetic-skills",
      `    path: skills/${name}`,
      `    commit: ${SAMPLE_COMMIT}`,
      "",
    ].join("\n"),
  };
}

function makeTargetBeltJsonEscaped(name, description) {
  return {
    name: `${name}.yaml`,
    text: `${JSON.stringify({
      format_version: 1,
      name,
      version: "1.0.0",
      description,
      license: "CC-BY-4.0",
      items: [
        {
          kind: "skill",
          name,
          repo: "github.com/example-org/synthetic-skills",
          path: `skills/${name}`,
          commit: SAMPLE_COMMIT,
        },
      ],
    }).replace(JSON.stringify(description), escapeJsonUnicode(description))}\n`,
  };
}

function escapeJsonUnicodeUpper(value) {
  return JSON.stringify(value).replace(/[\u0080-\uffff]/g, (ch) => {
    const code = ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0");
    return `\\u${code}`;
  });
}

function makeTargetBeltYamlUpperEscaped(name, description) {
  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name}`,
      "version: 1.0.0",
      `description: ${escapeJsonUnicodeUpper(description)}`,
      "license: CC-BY-4.0",
      "items:",
      "  - kind: skill",
      `    name: ${name}`,
      "    repo: github.com/example-org/synthetic-skills",
      `    path: skills/${name}`,
      `    commit: ${SAMPLE_COMMIT}`,
      "",
    ].join("\n"),
  };
}

function makeTargetBeltSingleQuoted(name, description) {
  const quoted = `'${description.replaceAll("'", "''")}'`;
  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name}`,
      "version: 1.0.0",
      `description: ${quoted}`,
      "license: CC-BY-4.0",
      "items:",
      "  - kind: skill",
      `    name: ${name}`,
      "    repo: github.com/example-org/synthetic-skills",
      `    path: skills/${name}`,
      `    commit: ${SAMPLE_COMMIT}`,
      "",
    ].join("\n"),
  };
}

function assertValidBelt(file) {
  const checked = checkPublicBelt(file.name, file.text);
  assert.equal(
    checked.ok,
    true,
    checked.ok
      ? undefined
      : `${file.name}: ${JSON.stringify(checked.problems)}`,
  );
  return checked.belt;
}

let cachedFixture;

function buildNearLimitFixture() {
  if (cachedFixture) return cachedFixture;

  const targetName = "escaped-target";
  const prefix = 'café — "check" \\ line1\nline2 日本語 ';

  // Each 45×50 dense belt fits comfortably under the 256 KiB reader limit and
  // expands to ~387 KiB of pretty-printed JSON, so 13 of them land ~208 KiB
  // below PUBLIC_LIST_MAX_BYTES with very few files.
  const denseBelts = [];
  const sampleDense = makeDenseBelt("dense-00", 45, 50);
  assert.ok(measureUtf8Bytes(sampleDense.text) < BELT_READER_MAX_BYTES);
  const baseCount = 13;
  for (let i = 0; i < baseCount; i += 1) {
    denseBelts.push(
      makeDenseBelt(`dense-${String(i).padStart(2, "0")}`, 45, 50),
    );
  }

  // Pick the largest server count for dense-tail (each server is ~8.6 KiB).
  let lo = 1;
  let hi = 45;
  let chosenServers = 1;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const tail = makeDenseBelt("dense-tail", mid, 50);
    const probe = makeTargetBeltYamlDoubleQuoted(targetName, prefix);
    const res = buildBeltList([...denseBelts, tail, probe]);
    if (res.ok && measureUtf8Bytes(res.text) <= PUBLIC_LIST_MAX_BYTES) {
      chosenServers = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const baseFiles = [
    ...denseBelts,
    makeDenseBelt("dense-tail", chosenServers, 50),
  ];

  // Add one single-server belt whose tool count narrows the gap below ~200 bytes.
  let tLo = 1;
  let tHi = 50;
  let chosenTools = 0;
  while (tLo <= tHi) {
    const mid = Math.floor((tLo + tHi) / 2);
    const filler = makeDenseBelt("filler-tools", 1, mid);
    const res = buildBeltList([
      ...baseFiles,
      filler,
      makeTargetBeltYamlDoubleQuoted(targetName, prefix),
    ]);
    if (res.ok && measureUtf8Bytes(res.text) <= PUBLIC_LIST_MAX_BYTES) {
      chosenTools = mid;
      tLo = mid + 1;
    } else {
      tHi = mid - 1;
    }
  }
  if (chosenTools > 0) {
    baseFiles.push(makeDenseBelt("filler-tools", 1, chosenTools));
  }

  let baseProbe = buildBeltList([
    ...baseFiles,
    makeTargetBeltYamlDoubleQuoted(targetName, prefix),
  ]);
  assert.equal(baseProbe.ok, true);
  let gap = PUBLIC_LIST_MAX_BYTES - measureUtf8Bytes(baseProbe.text);

  // If the remaining gap exceeds a single description's headroom, add small
  // plain-ASCII skill belts until the gap fits in 1..420 bytes.
  let skillIndex = 0;
  while (gap > 420) {
    const probeName = `pad-${String(skillIndex).padStart(2, "0")}`;
    const smallProbe = buildBeltList([
      ...baseFiles,
      makeTargetBeltYamlDoubleQuoted(probeName, "p"),
      makeTargetBeltYamlDoubleQuoted(targetName, prefix),
    ]);
    assert.equal(smallProbe.ok, true);
    const smallGap = PUBLIC_LIST_MAX_BYTES - measureUtf8Bytes(smallProbe.text);
    const padLen = Math.min(450, Math.max(1, smallGap - 50));
    baseFiles.push(
      makeTargetBeltYamlDoubleQuoted(probeName, "p".repeat(padLen)),
    );
    baseProbe = buildBeltList([
      ...baseFiles,
      makeTargetBeltYamlDoubleQuoted(targetName, prefix),
    ]);
    assert.equal(baseProbe.ok, true);
    gap = PUBLIC_LIST_MAX_BYTES - measureUtf8Bytes(baseProbe.text);
    skillIndex += 1;
  }

  assert.ok(
    gap >= 1 && gap <= 420,
    `expected tunable gap in [1, 420], got ${gap}`,
  );

  const exactDescription = `${prefix}${"a".repeat(gap)}`;
  assert.ok([...exactDescription].length <= 500);

  const finalCheck = buildBeltList([
    ...baseFiles,
    makeTargetBeltYamlDoubleQuoted(targetName, exactDescription),
  ]);
  assert.equal(finalCheck.ok, true);
  assert.equal(measureUtf8Bytes(finalCheck.text), PUBLIC_LIST_MAX_BYTES);

  cachedFixture = { baseFiles, targetName, exactDescription };
  return cachedFixture;
}

async function withTempDir(fn) {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "public-list-byte-budget-escaping-"),
  );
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

test("equivalent escaped description spellings agree on UTF-8 byte budget while diverging in source digest", async (t) => {
  const { baseFiles, targetName, exactDescription } = buildNearLimitFixture();

  const yamlDoubleQuoted = makeTargetBeltYamlDoubleQuoted(
    targetName,
    exactDescription,
  );
  const jsonEscaped = makeTargetBeltJsonEscaped(targetName, exactDescription);
  const yamlUpperEscaped = makeTargetBeltYamlUpperEscaped(
    targetName,
    exactDescription,
  );

  const parsedYaml = assertValidBelt(yamlDoubleQuoted);
  const parsedJson = assertValidBelt(jsonEscaped);
  const parsedUpper = assertValidBelt(yamlUpperEscaped);

  // All three encodings parse to the exact same description text.
  assert.equal(parsedYaml.description, exactDescription);
  assert.equal(parsedJson.description, exactDescription);
  assert.equal(parsedUpper.description, exactDescription);

  // Source text differs across spellings; JSON-escaped ASCII is longer on disk
  // than the UTF-8 emitted output for non-ASCII characters.
  assert.notEqual(yamlDoubleQuoted.text, jsonEscaped.text);
  assert.notEqual(yamlDoubleQuoted.text, yamlUpperEscaped.text);
  assert.notEqual(jsonEscaped.text, yamlUpperEscaped.text);
  assert.ok(
    measureUtf8Bytes(jsonEscaped.text) >
      measureUtf8Bytes(yamlDoubleQuoted.text),
  );
  assert.ok(
    measureUtf8Bytes(yamlUpperEscaped.text) >
      measureUtf8Bytes(yamlDoubleQuoted.text),
  );

  // Build the last accepted catalog from each equivalent spelling.
  const builtYaml = buildBeltList([...baseFiles, yamlDoubleQuoted]);
  const builtJson = buildBeltList([...baseFiles, jsonEscaped]);
  const builtUpper = buildBeltList([...baseFiles, yamlUpperEscaped]);

  assert.equal(builtYaml.ok, true);
  assert.equal(builtJson.ok, true);
  assert.equal(builtUpper.ok, true);

  // Independently measure emitted UTF-8 bytes and confirm UTF-8 byte length
  // strictly exceeds JS UTF-16 code unit length due to literal non-ASCII text.
  assert.equal(measureUtf8Bytes(builtYaml.text), PUBLIC_LIST_MAX_BYTES);
  assert.equal(
    independentSerializedBytes(builtYaml.list),
    PUBLIC_LIST_MAX_BYTES,
  );
  assert.equal(measureUtf8Bytes(builtJson.text), PUBLIC_LIST_MAX_BYTES);
  assert.equal(measureUtf8Bytes(builtUpper.text), PUBLIC_LIST_MAX_BYTES);
  assert.ok(measureUtf8Bytes(builtYaml.text) > builtYaml.text.length);

  // Compact JSON is still strictly under the 5 MiB limit.
  assert.ok(
    measureUtf8Bytes(JSON.stringify(builtYaml.list)) < PUBLIC_LIST_MAX_BYTES,
  );

  // Parsed belt content is identical, while source digests differ.
  const entryYaml = builtYaml.list.belts.find(
    (entry) => entry.file === `belts/${targetName}.yaml`,
  );
  const entryJson = builtJson.list.belts.find(
    (entry) => entry.file === `belts/${targetName}.yaml`,
  );
  const entryUpper = builtUpper.list.belts.find(
    (entry) => entry.file === `belts/${targetName}.yaml`,
  );
  assert.ok(entryYaml && entryJson && entryUpper);

  assert.deepEqual(entryJson.belt, entryYaml.belt);
  assert.deepEqual(entryUpper.belt, entryYaml.belt);
  assert.equal(entryYaml.sha256, sha256Normalized(yamlDoubleQuoted.text));
  assert.equal(entryJson.sha256, sha256Normalized(jsonEscaped.text));
  assert.equal(entryUpper.sha256, sha256Normalized(yamlUpperEscaped.text));
  assert.notEqual(entryJson.sha256, entryYaml.sha256);
  assert.notEqual(entryUpper.sha256, entryYaml.sha256);
  assert.notEqual(entryUpper.sha256, entryJson.sha256);

  await t.test(
    "isListCurrent reflects source digest changes and CRLF normalization",
    () => {
      assert.equal(isListCurrent(builtYaml.text, builtYaml.text), true);
      assert.equal(
        isListCurrent(builtYaml.text.replaceAll("\n", "\r\n"), builtYaml.text),
        true,
      );
      assert.equal(isListCurrent(builtYaml.text, builtJson.text), false);
      assert.equal(isListCurrent(builtYaml.text, builtUpper.text), false);
      assert.equal(isListCurrent(builtJson.text, builtUpper.text), false);
    },
  );

  await t.test(
    "reversed input order produces byte-identical accepted output",
    () => {
      const reversedYaml = buildBeltList(
        [...baseFiles, yamlDoubleQuoted].reverse(),
      );
      const reversedJson = buildBeltList([...baseFiles, jsonEscaped].reverse());
      const reversedUpper = buildBeltList(
        [...baseFiles, yamlUpperEscaped].reverse(),
      );

      assert.equal(reversedYaml.ok, true);
      assert.equal(reversedJson.ok, true);
      assert.equal(reversedUpper.ok, true);

      assert.equal(reversedYaml.text, builtYaml.text);
      assert.equal(reversedJson.text, builtJson.text);
      assert.equal(reversedUpper.text, builtUpper.text);
      assert.equal(isListCurrent(builtYaml.text, reversedYaml.text), true);
    },
  );

  await t.test(
    "single-quoted YAML spelling also agrees on parsed text and budget",
    () => {
      const simpleDescription = "café — 'quoted' and \\ slash";
      const sq = makeTargetBeltSingleQuoted("sq-check", simpleDescription);
      const dq = makeTargetBeltYamlDoubleQuoted("sq-check", simpleDescription);
      const je = makeTargetBeltJsonEscaped("sq-check", simpleDescription);

      const parsedSq = assertValidBelt(sq);
      const parsedDq = assertValidBelt(dq);
      const parsedJe = assertValidBelt(je);

      assert.equal(parsedSq.description, simpleDescription);
      assert.equal(parsedDq.description, simpleDescription);
      assert.equal(parsedJe.description, simpleDescription);

      const resSq = buildBeltList([sq]);
      const resDq = buildBeltList([dq]);
      const resJe = buildBeltList([je]);
      assert.equal(resSq.ok, true);
      assert.equal(resDq.ok, true);
      assert.equal(resJe.ok, true);

      assert.deepEqual(resSq.list.belts[0].belt, resDq.list.belts[0].belt);
      assert.deepEqual(resJe.list.belts[0].belt, resDq.list.belts[0].belt);
      assert.notEqual(resSq.list.belts[0].sha256, resDq.list.belts[0].sha256);
      assert.notEqual(resJe.list.belts[0].sha256, resDq.list.belts[0].sha256);
      assert.equal(measureUtf8Bytes(resSq.text), measureUtf8Bytes(resDq.text));
      assert.equal(measureUtf8Bytes(resJe.text), measureUtf8Bytes(resDq.text));
    },
  );

  await t.test(
    "first rejected enlargement crosses the 5 MiB boundary by 1 byte after escaping",
    () => {
      // Appending a single ASCII byte pushes exact PUBLIC_LIST_MAX_BYTES to +1.
      const plusOneAscii = `${exactDescription}x`;
      const overYaml = buildBeltList([
        ...baseFiles,
        makeTargetBeltYamlDoubleQuoted(targetName, plusOneAscii),
      ]);
      assert.equal(overYaml.ok, false);
      assert.equal(overYaml.problems[0].file, "belts/index.json");
      assert.match(overYaml.problems[0].message, /5 MiB/);

      // Same Unicode code point count, but swapping 1 ASCII byte for a quote
      // or newline expands to 2 bytes after JSON escaping -> rejected.
      const swappedForQuote = `${exactDescription.slice(0, -1)}"`;
      assert.equal([...swappedForQuote].length, [...exactDescription].length);
      const overQuote = buildBeltList([
        ...baseFiles,
        makeTargetBeltJsonEscaped(targetName, swappedForQuote),
      ]);
      assert.equal(overQuote.ok, false);
      assert.equal(overQuote.problems[0].file, "belts/index.json");
      assert.match(overQuote.problems[0].message, /5 MiB/);

      const swappedForNewline = `${exactDescription.slice(0, -1)}\n`;
      assert.equal([...swappedForNewline].length, [...exactDescription].length);
      const overNewline = buildBeltList([
        ...baseFiles,
        makeTargetBeltJsonEscaped(targetName, swappedForNewline),
      ]);
      assert.equal(overNewline.ok, false);
      assert.equal(overNewline.problems[0].file, "belts/index.json");
      assert.match(overNewline.problems[0].message, /5 MiB/);

      // Reversed input order produces the exact same rejection.
      const overReversed = buildBeltList(
        [
          ...baseFiles,
          makeTargetBeltJsonEscaped(targetName, swappedForQuote),
        ].reverse(),
      );
      assert.equal(overReversed.ok, false);
      assert.deepEqual(overReversed.problems, overQuote.problems);
    },
  );
});

test("failed CLI rebuild after escaped 1-byte enlargement leaves prior index untouched", async () => {
  const { baseFiles, targetName, exactDescription } = buildNearLimitFixture();
  const acceptedTarget = makeTargetBeltYamlDoubleQuoted(
    targetName,
    exactDescription,
  );
  const rejectedTarget = makeTargetBeltJsonEscaped(
    targetName,
    `${exactDescription.slice(0, -1)}"`,
  );

  await withTempDir(async (dir) => {
    const { cliPath, beltsDir, indexPath } = await setupCliWorkspace(dir);

    for (const file of [...baseFiles, acceptedTarget]) {
      await writeFile(path.join(beltsDir, file.name), file.text, "utf8");
    }

    const writeAccepted = await runCli(dir, cliPath);
    assert.equal(writeAccepted.code, 0, writeAccepted.stderr);
    const checkAccepted = await runCli(dir, cliPath, ["--check"]);
    assert.equal(checkAccepted.code, 0, checkAccepted.stderr);

    const priorBytes = await readFile(indexPath);
    assert.equal(priorBytes.byteLength, PUBLIC_LIST_MAX_BYTES);

    const expectedNames = [
      ...baseFiles.map((file) => file.name),
      acceptedTarget.name,
      "index.json",
    ].sort();
    assert.deepEqual((await readdir(beltsDir)).sort(), expectedNames);

    // Swap in the equivalent-length escaped enlargement (+1 emitted UTF-8 byte).
    await writeFile(
      path.join(beltsDir, rejectedTarget.name),
      rejectedTarget.text,
      "utf8",
    );

    const checkRejected = await runCli(dir, cliPath, ["--check"]);
    assert.notEqual(checkRejected.code, 0);
    assert.match(checkRejected.stderr, /belts\/index\.json/);
    assert.match(checkRejected.stderr, /5 MiB/);
    assert.deepEqual(await readFile(indexPath), priorBytes);
    assert.deepEqual((await readdir(beltsDir)).sort(), expectedNames);

    const writeRejected = await runCli(dir, cliPath);
    assert.notEqual(writeRejected.code, 0);
    assert.match(writeRejected.stderr, /belts\/index\.json/);
    assert.match(writeRejected.stderr, /5 MiB/);
    assert.deepEqual(await readFile(indexPath), priorBytes);
    assert.deepEqual((await readdir(beltsDir)).sort(), expectedNames);
  });
});
