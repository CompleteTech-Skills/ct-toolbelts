import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { comparePublicListToolDrift } from "../packages/core/src/public-list-tool-drift.ts";

const FP_READ = `sha256:${"a".repeat(64)}`;
const FP_WRITE = `sha256:${"b".repeat(64)}`;
const FP_KEEP_A = `sha256:${"c".repeat(64)}`;
const FP_KEEP_B = `sha256:${"d".repeat(64)}`;

const ALPHA_FILE = "belts/alpha-belt.yaml";
const BETA_FILE = "belts/beta-belt.yaml";
const ALPHA_ID = `belt:${JSON.stringify(["public-list", ALPHA_FILE])}`;
const BETA_ID = `belt:${JSON.stringify(["public-list", BETA_FILE])}`;

function toolBeltYaml({ name, description, tasks, category, servers }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    `category: ${category}`,
    "items:",
    ...servers.flatMap((entry) => [
      "  - kind: tool",
      `    server: ${entry.server}`,
      `    package: ${entry.package}`,
      "    tools:",
      ...entry.tools.flatMap((tool) => [
        `      - name: ${tool.name}`,
        `        fingerprint: ${tool.fingerprint}`,
      ]),
    ]),
    "",
  ].join("\n");
}

function makeFixtureSets() {
  const betaText = toolBeltYaml({
    name: "beta-belt",
    description: "Unchanged belt reusing the same server names.",
    tasks: ["verify notes"],
    category: "testing-and-quality",
    servers: [
      {
        server: "server-a",
        package: "npm:@example-org/beta-a@1.0.0",
        tools: [{ name: "read_note", fingerprint: FP_KEEP_A }],
      },
      {
        server: "server-b",
        package: "npm:@example-org/beta-b@1.0.0",
        tools: [{ name: "write_note", fingerprint: FP_KEEP_B }],
      },
    ],
  });

  const alphaCommitted = toolBeltYaml({
    name: "alpha-belt",
    description: "Belt whose servers exchange named tools.",
    tasks: ["manage notes"],
    category: "software-development",
    servers: [
      {
        server: "server-a",
        package: "npm:@example-org/alpha-a@1.0.0",
        tools: [{ name: "read_note", fingerprint: FP_READ }],
      },
      {
        server: "server-b",
        package: "npm:@example-org/alpha-b@1.0.0",
        tools: [{ name: "write_note", fingerprint: FP_WRITE }],
      },
    ],
  });

  const alphaSwapped = toolBeltYaml({
    name: "alpha-belt",
    description: "Belt whose servers exchange named tools.",
    tasks: ["manage notes"],
    category: "software-development",
    servers: [
      {
        server: "server-a",
        package: "npm:@example-org/alpha-a@1.0.0",
        tools: [{ name: "write_note", fingerprint: FP_WRITE }],
      },
      {
        server: "server-b",
        package: "npm:@example-org/alpha-b@1.0.0",
        tools: [{ name: "read_note", fingerprint: FP_READ }],
      },
    ],
  });

  return {
    committedFiles: [
      { name: "alpha-belt.yaml", text: alphaCommitted },
      { name: "beta-belt.yaml", text: betaText },
    ],
    candidateFiles: [
      { name: "alpha-belt.yaml", text: alphaSwapped },
      { name: "beta-belt.yaml", text: betaText },
    ],
  };
}

function collectiveTools(list, file) {
  const entry = list.belts.find((belt) => belt.file === file);
  assert.ok(entry, `expected entry for ${file}`);
  return entry.belt.items
    .filter((item) => item.kind === "tool")
    .flatMap((item) => item.tools.map((tool) => [tool.name, tool.fingerprint]))
    .sort(([nameA, fpA], [nameB, fpB]) =>
      nameA !== nameB
        ? nameA < nameB
          ? -1
          : 1
        : fpA < fpB
          ? -1
          : fpA > fpB
            ? 1
            : 0,
    );
}

async function makeTempFolder(t, prefix) {
  const raw = await mkdtemp(path.join(tmpdir(), prefix));
  const dir = await realpath(raw);
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function writeFixtures(folder, files) {
  for (const file of files) {
    await writeFile(path.join(folder, file.name), file.text, "utf8");
  }
}

async function buildFromFolder(folder) {
  const files = await readBeltFolder(folder);
  const result = buildBeltList(files);
  assert.equal(
    result.ok,
    true,
    result.ok
      ? ""
      : result.problems
          .map((problem) => `${problem.file}: ${problem.message}`)
          .join("\n"),
  );
  return { files, result };
}

test("detects stale list and reports exact per-server tool swap without address drift", async (t) => {
  const { committedFiles, candidateFiles } = makeFixtureSets();
  const committedDir = await makeTempFolder(t, "ct-toolbelts-swap-old-");
  const candidateDir = await makeTempFolder(t, "ct-toolbelts-swap-new-");
  await writeFixtures(committedDir, committedFiles);
  await writeFixtures(candidateDir, candidateFiles);

  const committed = await buildFromFolder(committedDir);
  const candidate = await buildFromFolder(candidateDir);

  assert.deepEqual(
    collectiveTools(candidate.result.list, ALPHA_FILE),
    collectiveTools(committed.result.list, ALPHA_FILE),
  );
  assert.deepEqual(
    collectiveTools(candidate.result.list, BETA_FILE),
    collectiveTools(committed.result.list, BETA_FILE),
  );

  assert.equal(
    isListCurrent(committed.result.text, committed.result.text),
    true,
  );
  assert.equal(
    isListCurrent(committed.result.text, candidate.result.text),
    false,
  );
  assert.equal(
    isListCurrent(
      committed.result.text.replace(/\n/g, "\r\n"),
      candidate.result.text,
    ),
    false,
  );
  assert.equal(
    isListCurrent(
      candidate.result.text.replace(/\n/g, "\r\n"),
      candidate.result.text,
    ),
    true,
  );

  const drift = comparePublicListToolDrift(
    committed.result.list,
    candidate.result.list,
  );
  assert.deepEqual(drift, {
    tools: [
      {
        belt: ALPHA_FILE,
        server: "server-a",
        tool: "read_note",
        change: "removed",
        oldFingerprint: FP_READ,
      },
      {
        belt: ALPHA_FILE,
        server: "server-a",
        tool: "write_note",
        change: "added",
        newFingerprint: FP_WRITE,
      },
      {
        belt: ALPHA_FILE,
        server: "server-b",
        tool: "read_note",
        change: "added",
        newFingerprint: FP_READ,
      },
      {
        belt: ALPHA_FILE,
        server: "server-b",
        tool: "write_note",
        change: "removed",
        oldFingerprint: FP_WRITE,
      },
    ],
    addresses: [],
  });
});

test("rebuilding with reversed file enumeration stays serialized-stable and preserves searchable identities", async (t) => {
  const { committedFiles, candidateFiles } = makeFixtureSets();
  const committedDir = await makeTempFolder(t, "ct-toolbelts-swap-rev-old-");
  const candidateDir = await makeTempFolder(t, "ct-toolbelts-swap-rev-new-");
  await writeFixtures(committedDir, [...committedFiles].reverse());
  await writeFixtures(candidateDir, [...candidateFiles].reverse());

  const committedForward = buildBeltList(committedFiles);
  const committedReverse = buildBeltList([...committedFiles].reverse());
  const candidateForward = buildBeltList(candidateFiles);
  const candidateReverse = buildBeltList([...candidateFiles].reverse());
  assert.equal(committedForward.ok, true);
  assert.equal(committedReverse.ok, true);
  assert.equal(candidateForward.ok, true);
  assert.equal(candidateReverse.ok, true);

  assert.equal(committedReverse.text, committedForward.text);
  assert.equal(candidateReverse.text, candidateForward.text);
  assert.equal(
    isListCurrent(committedReverse.text, committedForward.text),
    true,
  );
  assert.equal(
    isListCurrent(candidateReverse.text, candidateForward.text),
    true,
  );
  assert.equal(
    isListCurrent(committedReverse.text, candidateReverse.text),
    false,
  );

  const committedFromFolder = await buildFromFolder(committedDir);
  const candidateFromFolder = await buildFromFolder(candidateDir);
  assert.equal(committedFromFolder.result.text, committedForward.text);
  assert.equal(candidateFromFolder.result.text, candidateForward.text);

  assert.deepEqual(
    comparePublicListToolDrift(committedReverse.list, candidateReverse.list),
    comparePublicListToolDrift(committedForward.list, candidateForward.list),
  );

  const committedEntries = parsePublicBeltList(committedForward.text);
  const refreshedEntries = parsePublicBeltList(candidateReverse.text);
  assert.deepEqual(refreshedEntries, committedEntries);
  assert.deepEqual(
    refreshedEntries.map((entry) => ({
      id: entry.id,
      name: entry.name,
      version: entry.version,
    })),
    [
      { id: ALPHA_ID, name: "alpha-belt", version: "1.0.0" },
      { id: BETA_ID, name: "beta-belt", version: "1.0.0" },
    ],
  );

  const alphaSearch = searchIndex(refreshedEntries, {
    text: "manage notes",
    filters: { task: "manage notes" },
  });
  const betaSearch = searchIndex(refreshedEntries, {
    text: "verify notes",
    filters: { task: "verify notes" },
  });
  assert.equal(alphaSearch.total, 1);
  assert.equal(alphaSearch.hits[0].id, ALPHA_ID);
  assert.equal(betaSearch.total, 1);
  assert.equal(betaSearch.hits[0].id, BETA_ID);
});
