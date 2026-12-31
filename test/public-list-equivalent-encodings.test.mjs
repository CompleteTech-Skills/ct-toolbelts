import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { checkPublicBelt } from "../packages/core/src/public-belt-file.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const ALPHA_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const BRAVO_COMMIT = "fedcba9876543210fedcba9876543210fedcba98";
const ALPHA_FINGERPRINT = `sha256:${"1".repeat(64)}`;

const ALPHA_BLOCK = [
  "format_version: 1",
  "name: alpha",
  "version: 1.0.0",
  "description: Alpha belt for equivalent encoding checks.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - audit dependencies",
  "  - review accessibility",
  "category: testing-and-quality",
  "items:",
  "  - kind: skill",
  "    name: alpha-skill",
  "    repo: github.com/example-org/synthetic-skills",
  "    path: skills/alpha",
  `    commit: ${ALPHA_COMMIT}`,
  "  - kind: tool",
  "    server: alpha-tools",
  "    package: npm:@example-org/alpha-tools@1.2.3",
  "    tools:",
  "      - name: check_links",
  `        fingerprint: ${ALPHA_FINGERPRINT}`,
  "",
].join("\n");

const ALPHA_FLOW = [
  "format_version: 1",
  "name: alpha",
  "version: 1.0.0",
  "description: Alpha belt for equivalent encoding checks.",
  "license: CC-BY-4.0",
  "tasks: [audit dependencies, review accessibility]",
  "category: testing-and-quality",
  "items: [",
  `  { kind: skill, name: alpha-skill, repo: github.com/example-org/synthetic-skills, path: skills/alpha, commit: ${ALPHA_COMMIT} },`,
  `  { kind: tool, server: alpha-tools, package: npm:@example-org/alpha-tools@1.2.3, tools: [{ name: check_links, fingerprint: ${ALPHA_FINGERPRINT} }] }`,
  "]",
  "",
].join("\n");

const ALPHA_QUOTED = [
  "format_version: 1",
  'name: "alpha"',
  "version: '1.0.0'",
  'description: "Alpha belt for equivalent encoding checks."',
  "license: 'CC-BY-4.0'",
  "tasks:",
  '  - "audit dependencies"',
  "  - 'review accessibility'",
  'category: "testing-and-quality"',
  "items:",
  '  - kind: "skill"',
  "    name: 'alpha-skill'",
  '    repo: "github.com/example-org/synthetic-skills"',
  "    path: 'skills/alpha'",
  `    commit: "${ALPHA_COMMIT}"`,
  "  - kind: 'tool'",
  '    server: "alpha-tools"',
  "    package: 'npm:@example-org/alpha-tools@1.2.3'",
  "    tools:",
  '      - name: "check_links"',
  `        fingerprint: '${ALPHA_FINGERPRINT}'`,
  "",
].join("\n");

const ALPHA_REORDERED = [
  "items:",
  `  - commit: ${ALPHA_COMMIT}`,
  "    path: skills/alpha",
  "    repo: github.com/example-org/synthetic-skills",
  "    name: alpha-skill",
  "    kind: skill",
  "  - tools:",
  `      - fingerprint: ${ALPHA_FINGERPRINT}`,
  "        name: check_links",
  "    package: npm:@example-org/alpha-tools@1.2.3",
  "    server: alpha-tools",
  "    kind: tool",
  "category: testing-and-quality",
  "tasks:",
  "  - audit dependencies",
  "  - review accessibility",
  "license: CC-BY-4.0",
  "description: Alpha belt for equivalent encoding checks.",
  "version: 1.0.0",
  "name: alpha",
  "format_version: 1",
  "",
].join("\n");

const ALPHA_COMBINED = [
  `items: [{ commit: "${ALPHA_COMMIT}", path: 'skills/alpha', repo: "github.com/example-org/synthetic-skills", name: 'alpha-skill', kind: "skill" }, { tools: [{ fingerprint: "${ALPHA_FINGERPRINT}", name: 'check_links' }], server: "alpha-tools", package: 'npm:@example-org/alpha-tools@1.2.3', kind: 'tool' }]`,
  "category: 'testing-and-quality'",
  `tasks: ["audit dependencies", 'review accessibility']`,
  'license: "CC-BY-4.0"',
  "description: 'Alpha belt for equivalent encoding checks.'",
  'version: "1.0.0"',
  "name: 'alpha'",
  "format_version: 1",
  "",
].join("\n");

const ALPHA_TASK_EDIT = ALPHA_BLOCK.replace(
  "audit dependencies",
  "verify checksums",
);

const BRAVO_BLOCK = [
  "format_version: 1",
  "name: bravo",
  "version: 2.0.0",
  "description: Bravo belt that stays unchanged.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - format documents",
  "category: documents-and-files",
  "items:",
  "  - kind: skill",
  "    name: bravo-skill",
  "    repo: github.com/example-org/synthetic-skills",
  "    path: skills/bravo",
  `    commit: ${BRAVO_COMMIT}`,
  "",
].join("\n");

function sha256Normalized(text) {
  return createHash("sha256")
    .update(text.replaceAll("\r\n", "\n"), "utf8")
    .digest("hex");
}

function assertValidPublicFixture(fileName, text) {
  const checked = checkPublicBelt(fileName, text);
  assert.equal(
    checked.ok,
    true,
    checked.ok ? undefined : JSON.stringify(checked.problems),
  );
}

async function buildFrom(folder) {
  const result = buildBeltList(await readBeltFolder(folder));
  assert.equal(
    result.ok,
    true,
    result.ok ? undefined : JSON.stringify(result.problems),
  );
  return result;
}

function findEntry(list, file) {
  const entry = list.belts.find((item) => item.file === file);
  assert.ok(entry, `expected entry for ${file}`);
  return entry;
}

function searchableSummary(text) {
  return parsePublicBeltList(text).map((entry) => ({
    id: entry.id,
    name: entry.name,
    version: entry.version,
    description: entry.description,
    kind: entry.kind,
    sources: entry.sources,
    private: entry.private,
    mayBeSaved: entry.mayBeSaved,
    tasks: entry.tasks,
    sourceTags: entry.sourceTags,
    category: entry.category,
    sourceCategories: entry.sourceCategories,
  }));
}

test("equivalent public belt encodings change file evidence while preserving searchable meaning", async (t) => {
  assertValidPublicFixture("alpha.yaml", ALPHA_BLOCK);
  assertValidPublicFixture("bravo.yaml", BRAVO_BLOCK);

  const raw = await mkdtemp(
    path.join(os.tmpdir(), "public-list-equivalent-encodings-"),
  );
  const root = await realpath(raw);
  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);
  t.after(() => rm(root, { recursive: true, force: true }));

  const alphaPath = path.join(beltsFolder, "alpha.yaml");
  const bravoPath = path.join(beltsFolder, "bravo.yaml");
  await writeFile(alphaPath, ALPHA_BLOCK, "utf8");
  await writeFile(bravoPath, BRAVO_BLOCK, "utf8");

  const original = await buildFrom(beltsFolder);
  const originalBytes = original.text;
  const originalAlpha = findEntry(original.list, "belts/alpha.yaml");
  const originalBravo = findEntry(original.list, "belts/bravo.yaml");
  const originalSearchable = searchableSummary(original.text);

  assert.equal(originalAlpha.sha256, sha256Normalized(ALPHA_BLOCK));
  assert.equal(originalBravo.sha256, sha256Normalized(BRAVO_BLOCK));
  assert.equal(isListCurrent(originalBytes, original.text), true);
  assert.deepEqual(
    originalSearchable.map((entry) => entry.id),
    [
      'belt:["public-list","belts/alpha.yaml"]',
      'belt:["public-list","belts/bravo.yaml"]',
    ],
  );

  const equivalentEncodings = [
    ["flow collections", ALPHA_FLOW],
    ["quoting styles", ALPHA_QUOTED],
    ["reordered fields", ALPHA_REORDERED],
    ["combined flow collections, quoting, and field order", ALPHA_COMBINED],
  ];

  for (const [label, encoded] of equivalentEncodings) {
    await t.test(label, async () => {
      assertValidPublicFixture("alpha.yaml", encoded);
      assert.notEqual(
        encoded.replaceAll("\r\n", "\n"),
        ALPHA_BLOCK.replaceAll("\r\n", "\n"),
      );

      await writeFile(alphaPath, encoded, "utf8");
      const rebuilt = await buildFrom(beltsFolder);
      const rebuiltAlpha = findEntry(rebuilt.list, "belts/alpha.yaml");
      const rebuiltBravo = findEntry(rebuilt.list, "belts/bravo.yaml");

      assert.equal(rebuiltAlpha.sha256, sha256Normalized(encoded));
      assert.notEqual(rebuiltAlpha.sha256, originalAlpha.sha256);
      assert.deepEqual(rebuiltAlpha.belt, originalAlpha.belt);
      assert.deepEqual(rebuiltBravo, originalBravo);
      assert.equal(isListCurrent(originalBytes, rebuilt.text), false);
      assert.equal(isListCurrent(rebuilt.text, rebuilt.text), true);
      assert.deepEqual(searchableSummary(rebuilt.text), originalSearchable);
    });
  }

  await t.test(
    "CRLF line endings normalize to identical evidence",
    async () => {
      const crlf = ALPHA_BLOCK.replaceAll("\n", "\r\n");
      assertValidPublicFixture("alpha.yaml", crlf);

      await writeFile(alphaPath, crlf, "utf8");
      const rebuilt = await buildFrom(beltsFolder);
      const rebuiltAlpha = findEntry(rebuilt.list, "belts/alpha.yaml");
      const rebuiltBravo = findEntry(rebuilt.list, "belts/bravo.yaml");

      assert.equal(rebuiltAlpha.sha256, originalAlpha.sha256);
      assert.deepEqual(rebuiltAlpha, originalAlpha);
      assert.deepEqual(rebuiltBravo, originalBravo);
      assert.equal(rebuilt.text, originalBytes);
      assert.equal(isListCurrent(originalBytes, rebuilt.text), true);
      assert.equal(
        isListCurrent(originalBytes.replaceAll("\n", "\r\n"), rebuilt.text),
        true,
      );
      assert.deepEqual(searchableSummary(rebuilt.text), originalSearchable);
    },
  );

  await t.test("genuine task edit changes searchable meaning", async () => {
    assertValidPublicFixture("alpha.yaml", ALPHA_TASK_EDIT);

    await writeFile(alphaPath, ALPHA_TASK_EDIT, "utf8");
    const rebuilt = await buildFrom(beltsFolder);
    const rebuiltAlpha = findEntry(rebuilt.list, "belts/alpha.yaml");
    const rebuiltBravo = findEntry(rebuilt.list, "belts/bravo.yaml");
    const rebuiltSearchable = searchableSummary(rebuilt.text);

    assert.equal(rebuiltAlpha.sha256, sha256Normalized(ALPHA_TASK_EDIT));
    assert.notEqual(rebuiltAlpha.sha256, originalAlpha.sha256);
    assert.equal(isListCurrent(originalBytes, rebuilt.text), false);
    assert.deepEqual(rebuiltBravo, originalBravo);

    assert.equal(rebuiltSearchable[0].id, originalSearchable[0].id);
    assert.deepEqual(
      rebuiltSearchable[0].category,
      originalSearchable[0].category,
    );
    assert.notDeepEqual(
      rebuiltSearchable[0].tasks,
      originalSearchable[0].tasks,
    );
    assert.deepEqual(rebuiltSearchable[0].tasks, {
      value: [
        { verb: "verify", object: "checksums" },
        { verb: "review", object: "accessibility" },
      ],
      origin: "stated",
    });
    assert.deepEqual(rebuiltSearchable[1], originalSearchable[1]);
  });

  await writeFile(alphaPath, ALPHA_BLOCK, "utf8");
  const restored = await buildFrom(beltsFolder);
  assert.equal(restored.text, originalBytes);
  assert.equal(isListCurrent(originalBytes, restored.text), true);
  assert.equal(await readFile(alphaPath, "utf8"), ALPHA_BLOCK);
  assert.equal(await readFile(bravoPath, "utf8"), BRAVO_BLOCK);
});
