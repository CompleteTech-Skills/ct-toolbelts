import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareBeltCorrectionSession } from "../packages/core/src/belt-correction-session.ts";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const BAD_FINGERPRINT = "sha256:bad";

const FINGERPRINT_FIX =
  "Use sha256: followed by exactly 64 lowercase hexadecimal characters.";
const ORIGIN_FIX = "Add exactly one package or URL origin.";

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "library-rejection-history-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function uniquePhysicalLine(text, needle) {
  const lines = text.split(/\r?\n/);
  const matches = [];
  for (let index = 0; index < lines.length; index++) {
    if (lines[index].includes(needle)) matches.push(index + 1);
  }
  assert.equal(
    matches.length,
    1,
    `expected exactly one source line containing ${JSON.stringify(needle)}, found ${matches.length}`,
  );
  return matches[0];
}

function jsonObjectStartLine(text, needle) {
  const lines = text.split(/\r?\n/);
  const matches = [];
  for (let index = 0; index < lines.length; index++) {
    if (lines[index].includes(needle)) matches.push(index);
  }
  assert.equal(
    matches.length,
    1,
    `expected exactly one source line containing ${JSON.stringify(needle)}, found ${matches.length}`,
  );
  const memberIndex = matches[0];
  for (let index = memberIndex - 1; index >= 0; index--) {
    if (lines[index].trim() === "{") return index + 1;
  }
  assert.fail(`expected opening brace before ${JSON.stringify(needle)}`);
}

function markedYamlLine(text, marker) {
  const lines = text.split(/\r?\n/);
  const index = lines.findIndex((line) => line.includes(`# MARK:${marker}`));
  assert.notEqual(index, -1, `expected YAML marker ${marker} in source`);
  return index + 2;
}

function yamlDraft({
  fingerprint = BAD_FINGERPRINT,
  description = "Check a website before release.",
  includeOrigin = false,
  extraLinesBeforeRemaining = [],
} = {}) {
  return [
    "format_version: 1",
    "name: rejection-history-yaml",
    'version: "1.0.0"',
    `description: ${JSON.stringify(description)}`,
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/site-check",
    `    commit: ${VALID_COMMIT}`,
    "  - kind: tool",
    "    server: link-tools",
    "    package: npm:@example-org/link-tools@1.2.3",
    "    tools:",
    "      - name: check_links",
    "        # MARK:link-fingerprint",
    `        fingerprint: ${fingerprint}`,
    ...extraLinesBeforeRemaining,
    "  # MARK:search-server",
    "  - kind: tool",
    "    server: search-tools",
    ...(includeOrigin
      ? ["    package: npm:@example-org/search-tools@2.0.0"]
      : []),
    "    tools:",
    "      - name: search_site",
    `        fingerprint: ${VALID_FINGERPRINT}`,
    "",
  ].join("\n");
}

function jsonDraft({
  fingerprint = BAD_FINGERPRINT,
  description = "Check a website before release.",
  includeOrigin = false,
  extraSpacerLines = 0,
} = {}) {
  const spacers = Array.from({ length: extraSpacerLines }, () => "");
  const serverOrigin = includeOrigin
    ? ['      "package": "npm:@example-org/search-tools@2.0.0",']
    : [];
  return [
    "{",
    '  "format_version": 1,',
    '  "name": "rejection-history-json",',
    '  "version": "1.0.0",',
    `  "description": ${JSON.stringify(description)},`,
    ...spacers,
    '  "items": [',
    "    {",
    '      "kind": "skill",',
    '      "name": "site-check",',
    '      "repo": "github.com/example-org/sample-skills",',
    '      "path": "skills/site-check",',
    `      "commit": ${JSON.stringify(VALID_COMMIT)}`,
    "    },",
    "    {",
    '      "kind": "tool",',
    '      "server": "link-tools",',
    '      "package": "npm:@example-org/link-tools@1.2.3",',
    '      "tools": [',
    "        {",
    '          "name": "check_links",',
    `          "fingerprint": ${JSON.stringify(fingerprint)}`,
    "        }",
    "      ]",
    "    },",
    "    {",
    '      "kind": "tool",',
    '      "server": "search-tools",',
    ...serverOrigin,
    '      "tools": [',
    "        {",
    '          "name": "search_site",',
    `          "fingerprint": ${JSON.stringify(VALID_FINGERPRINT)}`,
    "        }",
    "      ]",
    "    }",
    "  ]",
    "}",
    "",
  ].join("\n");
}

async function assertLibraryEmpty(library, root) {
  let names = [];
  try {
    names = await readdir(root);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  assert.deepEqual(names, [], "rejected attempts must not write library files");
  assert.deepEqual(await library.list(), { entries: [], unreadable: [] });
  assert.deepEqual(await library.listDetailed(), {
    entries: [],
    unreadable: [],
    rejected: [],
  });
}

function summarizeProblems(problems) {
  return problems.map(({ field, line, fix }) => ({ field, line, fix }));
}

async function runCorrectionHistoryScenario(t, config) {
  const root = await sandbox(t);
  const library = openBeltLibrary({
    root,
    read: (text) => readBelt(text, "portable"),
    now: () => new Date("2026-06-01T12:00:00.000Z"),
  });

  // Draft 1: valid skill followed by two invalid server entries.
  const firstText = config.firstText;
  const firstRead = readBelt(firstText, "portable");
  assert.equal(firstRead.ok, false);
  assert.equal(Object.hasOwn(firstRead, "belt"), false);

  const firstExpected = [
    {
      field: "items[1].tools[0].fingerprint",
      line: config.firstFingerprintLine(firstText),
      fix: FINGERPRINT_FIX,
    },
    {
      field: "items[2]",
      line: config.firstOriginLine(firstText),
      fix: ORIGIN_FIX,
    },
  ];
  assert.deepEqual(summarizeProblems(firstRead.problems), firstExpected);

  const firstPut = await library.put(firstText, config.origin);
  assert.equal(firstPut.status, "invalid");
  assert.deepEqual(firstPut.problems, firstRead.problems);
  await assertLibraryEmpty(library, root);

  // Draft 2: fix the fingerprint and move the remaining server entry across a
  // multiline description (and spacer lines in JSON so physical lines shift).
  const secondText = config.secondText;
  const secondRead = readBelt(secondText, "portable");
  assert.equal(secondRead.ok, false);
  assert.equal(Object.hasOwn(secondRead, "belt"), false);

  const secondOriginLine = config.secondOriginLine(secondText);
  assert.ok(
    secondOriginLine > firstExpected[1].line,
    "remaining server entry must move to a later physical line",
  );
  const secondExpected = [
    {
      field: "items[2]",
      line: secondOriginLine,
      fix: ORIGIN_FIX,
    },
  ];
  assert.deepEqual(summarizeProblems(secondRead.problems), secondExpected);

  const secondPut = await library.put(secondText, config.origin);
  assert.equal(secondPut.status, "invalid");
  assert.deepEqual(secondPut.problems, secondRead.problems);
  await assertLibraryEmpty(library, root);

  const firstToSecond = compareBeltCorrectionSession(
    firstRead,
    firstText,
    secondRead,
    secondText,
  );
  assert.deepEqual(summarizeProblems(firstToSecond.resolved), [
    firstExpected[0],
  ]);
  assert.deepEqual(summarizeProblems(firstToSecond.remaining), secondExpected);
  assert.deepEqual(firstToSecond.newlyReported, []);

  // Draft 3: add the missing origin to finish with a valid document.
  const finalText = config.finalText;
  const finalRead = readBelt(finalText, "portable");
  assert.equal(finalRead.ok, true);
  assert.equal(finalRead.belt.name, config.beltName);
  assert.equal(finalRead.belt.version, "1.0.0");
  assert.equal(finalRead.belt.description, config.expectedDescription);

  const secondToFinal = compareBeltCorrectionSession(
    secondRead,
    secondText,
    finalRead,
    finalText,
  );
  assert.deepEqual(summarizeProblems(secondToFinal.resolved), secondExpected);
  assert.deepEqual(secondToFinal.remaining, []);
  assert.deepEqual(secondToFinal.newlyReported, []);

  const finalPut = await library.put(finalText, config.origin);
  assert.equal(finalPut.status, "stored");
  assert.equal(finalPut.entry.name, config.beltName);
  assert.equal(finalPut.entry.version, "1.0.0");
  assert.equal(finalPut.entry.origin, config.origin);
  assert.equal(finalPut.entry.text, finalText);

  const listed = await library.list();
  assert.equal(listed.entries.length, 1);
  assert.equal(listed.entries[0].id, finalPut.entry.id);
  assert.equal(listed.entries[0].text, finalText);
  assert.deepEqual(listed.unreadable, []);

  const detailed = await library.listDetailed();
  assert.equal(detailed.entries.length, 1);
  assert.equal(detailed.entries[0].id, finalPut.entry.id);
  assert.deepEqual(detailed.unreadable, []);
  assert.deepEqual(detailed.rejected, []);
}

const MULTILINE_DESCRIPTION = [
  "Check a website before release.",
  "Verify links across docs and product pages.",
  "Confirm search tooling pins before publishing.",
].join("\n");

test("YAML rejection diagnostics stay aligned with openBeltLibrary across correction and line movement", async (t) => {
  const spacerLines = [
    "  # Moved after expanding description:",
    "  # Verify links across docs and product pages.",
    "  # Confirm search tooling pins before publishing.",
  ];
  await runCorrectionHistoryScenario(t, {
    origin: "imported",
    beltName: "rejection-history-yaml",
    expectedDescription: MULTILINE_DESCRIPTION,
    firstText: yamlDraft(),
    secondText: yamlDraft({
      fingerprint: VALID_FINGERPRINT,
      description: MULTILINE_DESCRIPTION,
      extraLinesBeforeRemaining: spacerLines,
    }),
    finalText: yamlDraft({
      fingerprint: VALID_FINGERPRINT,
      description: MULTILINE_DESCRIPTION,
      extraLinesBeforeRemaining: spacerLines,
      includeOrigin: true,
    }),
    firstFingerprintLine: (text) => markedYamlLine(text, "link-fingerprint"),
    firstOriginLine: (text) => markedYamlLine(text, "search-server"),
    secondOriginLine: (text) => markedYamlLine(text, "search-server"),
  });
});

test("JSON rejection diagnostics stay aligned with openBeltLibrary across correction and line movement", async (t) => {
  await runCorrectionHistoryScenario(t, {
    origin: "saved",
    beltName: "rejection-history-json",
    expectedDescription: MULTILINE_DESCRIPTION,
    firstText: jsonDraft(),
    secondText: jsonDraft({
      fingerprint: VALID_FINGERPRINT,
      description: MULTILINE_DESCRIPTION,
      extraSpacerLines: 3,
    }),
    finalText: jsonDraft({
      fingerprint: VALID_FINGERPRINT,
      description: MULTILINE_DESCRIPTION,
      extraSpacerLines: 3,
      includeOrigin: true,
    }),
    firstFingerprintLine: (text) =>
      uniquePhysicalLine(text, `"fingerprint": "${BAD_FINGERPRINT}"`),
    firstOriginLine: (text) =>
      jsonObjectStartLine(text, '"server": "search-tools"'),
    secondOriginLine: (text) =>
      jsonObjectStartLine(text, '"server": "search-tools"'),
  });
});

test("YAML block scalar description is rejected identically by readBelt and openBeltLibrary without partial storage", async (t) => {
  const root = await sandbox(t);
  const library = openBeltLibrary({
    root,
    read: (text) => readBelt(text, "portable"),
    now: () => new Date("2026-06-01T12:00:00.000Z"),
  });
  const text = [
    "format_version: 1",
    "name: rejection-history-block-scalar",
    'version: "1.0.0"',
    "# MARK:description",
    "description: |",
    "  Check a website before release.",
    "  Verify links across docs and product pages.",
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/site-check",
    `    commit: ${VALID_COMMIT}`,
    "",
  ].join("\n");

  const readResult = readBelt(text, "portable");
  assert.equal(readResult.ok, false);
  assert.equal(Object.hasOwn(readResult, "belt"), false);
  assert.deepEqual(summarizeProblems(readResult.problems), [
    {
      field: "description",
      line: markedYamlLine(text, "description"),
      fix: "Use a quoted single-line string.",
    },
  ]);

  const putResult = await library.put(text, "imported");
  assert.equal(putResult.status, "invalid");
  assert.deepEqual(putResult.problems, readResult.problems);
  await assertLibraryEmpty(library, root);
});
