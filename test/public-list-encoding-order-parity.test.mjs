import assert from "node:assert/strict";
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
import { rehearsePublicListConsumer } from "../packages/core/src/public-list-consumer-rehearsal.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { writeBeltList } from "../packages/core/src/write-belt-list.ts";

const SKILL_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const TOOL_FINGERPRINT_A = `sha256:${"1".repeat(64)}`;
const TOOL_FINGERPRINT_B = `sha256:${"2".repeat(64)}`;

const ALPHA_BLOCK = [
  "format_version: 1",
  "name: alpha",
  "version: 1.0.0",
  "description: Review a synthetic release candidate.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - audit release notes",
  "  - verify package links",
  "category: testing-and-quality",
  "items:",
  "  - kind: skill",
  "    name: release-review",
  "    repo: github.com/example-org/synthetic-skills",
  "    path: skills/release-review",
  `    commit: ${SKILL_COMMIT}`,
  "  - kind: tool",
  "    server: release-tools",
  "    package: npm:@example-org/release-tools@1.2.3",
  "    tools:",
  "      - name: inspect_release",
  `        fingerprint: ${TOOL_FINGERPRINT_A}`,
  "      - name: verify_package",
  `        fingerprint: ${TOOL_FINGERPRINT_B}`,
  "",
].join("\n");

const ALPHA_FLOW = [
  "format_version: 1",
  'name: "alpha"',
  "version: '1.0.0'",
  'description: "Review a synthetic release candidate."',
  "license: 'CC-BY-4.0'",
  'tasks: ["audit release notes", verify package links]',
  'category: "testing-and-quality"',
  "items: [",
  `  { kind: skill, name: release-review, repo: github.com/example-org/synthetic-skills, path: skills/release-review, commit: ${SKILL_COMMIT} },`,
  `  { kind: tool, server: release-tools, package: npm:@example-org/release-tools@1.2.3, tools: [{ name: inspect_release, fingerprint: ${TOOL_FINGERPRINT_A} }, { name: verify_package, fingerprint: ${TOOL_FINGERPRINT_B} }] }`,
  "]",
  "",
].join("\n");

const BRAVO_BLOCK = [
  "format_version: 1",
  "name: bravo",
  "version: 2.0.0",
  "description: Prepare synthetic document bundles.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - format review documents",
  "category: documents-and-files",
  "items:",
  "  - kind: skill",
  "    name: document-prep",
  "    repo: github.com/example-org/synthetic-skills",
  "    path: skills/document-prep",
  `    commit: ${SKILL_COMMIT}`,
  "",
].join("\n");

function searchableEntries(text) {
  return parsePublicBeltList(text).map((entry) => ({
    id: entry.id,
    name: entry.name,
    version: entry.version,
    description: entry.description,
    kind: entry.kind,
    sources: entry.sources,
    tasks: entry.tasks,
    sourceTags: entry.sourceTags,
    category: entry.category,
    sourceCategories: entry.sourceCategories,
  }));
}

async function makeCollection(t, files) {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "public-list-encoding-order-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const belts = path.join(root, "belts");
  await mkdir(belts);
  for (const [name, text] of files) {
    await writeFile(path.join(belts, name), text, "utf8");
  }
  const built = buildBeltList(await readBeltFolder(belts));
  assert.equal(
    built.ok,
    true,
    built.ok ? undefined : JSON.stringify(built.problems),
  );
  const index = path.join(root, "index.json");
  await writeBeltList(index, built.text);
  const emitted = await readFile(index, "utf8");
  const rehearsal = rehearsePublicListConsumer(await readBeltFolder(belts));
  assert.equal(rehearsal.ok, true);
  assert.deepEqual(rehearsal.missing, []);
  assert.deepEqual(rehearsal.collapsed, []);
  return { belts, built, emitted, index };
}

test("public list bytes and searchable entries ignore YAML style and file creation order", async (t) => {
  const first = await makeCollection(t, [
    ["alpha.yaml", ALPHA_BLOCK],
    ["bravo.yaml", BRAVO_BLOCK],
  ]);
  const second = await makeCollection(t, [
    ["bravo.yaml", BRAVO_BLOCK.replaceAll("\n", "\r\n")],
    ["alpha.yaml", ALPHA_FLOW.replaceAll("\n", "\r\n")],
  ]);

  const firstDocument = JSON.parse(first.emitted);
  const secondDocument = JSON.parse(second.emitted);
  assert.deepEqual(
    firstDocument.belts.map(({ file, belt }) => ({ file, belt })),
    secondDocument.belts.map(({ file, belt }) => ({ file, belt })),
  );
  assert.notEqual(
    firstDocument.belts[0].sha256,
    secondDocument.belts[0].sha256,
  );
  assert.equal(firstDocument.belts[1].sha256, secondDocument.belts[1].sha256);
  assert.deepEqual(
    searchableEntries(first.emitted),
    searchableEntries(second.emitted),
  );
  assert.deepEqual(
    searchableEntries(first.emitted).map((entry) => entry.id),
    [
      'belt:["public-list","belts/alpha.yaml"]',
      'belt:["public-list","belts/bravo.yaml"]',
    ],
  );
  const [alpha] = searchableEntries(first.emitted);
  assert.deepEqual(alpha.tasks, {
    value: [
      { verb: "audit", object: "release notes" },
      { verb: "verify", object: "package links" },
    ],
    origin: "stated",
  });
  assert.deepEqual(alpha.sources, {
    value: ["public-belt-list"],
    origin: "stated",
  });
  assert.deepEqual(
    first.built.list.belts[0].belt.items[1].tools.map(({ name }) => name),
    ["inspect_release", "verify_package"],
  );

  const changed = ALPHA_FLOW.replace(
    "audit release notes",
    "audit security notes",
  );
  await writeFile(path.join(second.belts, "alpha.yaml"), changed, "utf8");
  const rebuilt = buildBeltList(await readBeltFolder(second.belts));
  assert.equal(
    rebuilt.ok,
    true,
    rebuilt.ok ? undefined : JSON.stringify(rebuilt.problems),
  );
  assert.equal(isListCurrent(second.emitted, rebuilt.text), false);
  assert.equal(await readFile(second.index, "utf8"), second.emitted);
});
