import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const FP_FETCH_ALPHA = `sha256:${"1".repeat(64)}`;
const FP_VERIFY_ALPHA = `sha256:${"2".repeat(64)}`;
const FP_FETCH_BRAVO_PRIMARY = `sha256:${"3".repeat(64)}`;
const FP_VERIFY_BRAVO_PRIMARY = `sha256:${"4".repeat(64)}`;
const FP_FETCH_BRAVO_BACKUP = `sha256:${"5".repeat(64)}`;
const FP_VERIFY_BRAVO_BACKUP = `sha256:${"6".repeat(64)}`;
const FP_FETCH_CHARLIE = `sha256:${"7".repeat(64)}`;
const FP_EXPORT_CHARLIE = `sha256:${"8".repeat(64)}`;

function makeToolBeltYaml({
  name,
  version = "1.0.0",
  description,
  tasks,
  category,
  servers,
}) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    `category: ${category}`,
    "items:",
    ...servers.flatMap((server) => [
      "  - kind: tool",
      `    server: ${server.server}`,
      server.package !== undefined
        ? `    package: ${server.package}`
        : `    url: ${server.url}`,
      "    tools:",
      ...server.tools.flatMap((tool) => [
        `      - name: ${tool.name}`,
        `        fingerprint: ${tool.fingerprint}`,
      ]),
    ]),
    "",
  ].join("\n");
}

function buildBaselineFixture() {
  const alphaTools = [
    { name: "verify_state", fingerprint: FP_VERIFY_ALPHA },
    { name: "fetch_item", fingerprint: FP_FETCH_ALPHA },
  ];
  const bravoPrimaryTools = [
    { name: "verify_state", fingerprint: FP_VERIFY_BRAVO_PRIMARY },
    { name: "fetch_item", fingerprint: FP_FETCH_BRAVO_PRIMARY },
  ];
  const bravoBackupTools = [
    { name: "fetch_item", fingerprint: FP_FETCH_BRAVO_BACKUP },
    { name: "verify_state", fingerprint: FP_VERIFY_BRAVO_BACKUP },
  ];
  const charlieTools = [
    { name: "export_bundle", fingerprint: FP_EXPORT_CHARLIE },
    { name: "fetch_item", fingerprint: FP_FETCH_CHARLIE },
  ];

  const alpha = {
    name: "alpha-docs.yaml",
    text: makeToolBeltYaml({
      name: "alpha-docs",
      description: "Synthetic docs checker with shared tool names.",
      tasks: ["check docs"],
      category: "documents-and-files",
      servers: [
        {
          server: "alpha-server",
          package: "npm:@example-org/alpha-tools@1.0.0",
          tools: alphaTools,
        },
      ],
    }),
  };

  const bravo = {
    name: "bravo-audit.yaml",
    text: makeToolBeltYaml({
      name: "bravo-audit",
      description: "Synthetic audit belt with two servers sharing tool names.",
      tasks: ["audit links"],
      category: "testing-and-quality",
      servers: [
        {
          server: "bravo-primary",
          package: "npm:@example-org/bravo-primary@1.2.0",
          tools: bravoPrimaryTools,
        },
        {
          server: "bravo-backup",
          url: "https://example.com/mcp/bravo-backup",
          tools: bravoBackupTools,
        },
      ],
    }),
  };

  const charlie = {
    name: "charlie-notes.yaml",
    text: makeToolBeltYaml({
      name: "charlie-notes",
      description: "Synthetic notes helper with overlapping tool names.",
      tasks: ["summarize notes"],
      category: "writing-and-content",
      servers: [
        {
          server: "charlie-server",
          package: "npm:@example-org/charlie-tools@2.0.0",
          tools: charlieTools,
        },
      ],
    }),
  };

  return {
    alpha,
    bravo,
    charlie,
    files: [alpha, bravo, charlie],
    bravoReorderedText: makeToolBeltYaml({
      name: "bravo-audit",
      description: "Synthetic audit belt with two servers sharing tool names.",
      tasks: ["audit links"],
      category: "testing-and-quality",
      servers: [
        {
          server: "bravo-primary",
          package: "npm:@example-org/bravo-primary@1.2.0",
          tools: [...bravoPrimaryTools].reverse(),
        },
        {
          server: "bravo-backup",
          url: "https://example.com/mcp/bravo-backup",
          tools: bravoBackupTools,
        },
      ],
    }),
  };
}

function permutations(items) {
  if (items.length <= 1) return [items];
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const perm of permutations(rest)) {
      out.push([items[i], ...perm]);
    }
  }
  return out;
}

async function withTempDir(t, fn) {
  const raw = await mkdtemp(path.join(os.tmpdir(), "ct-tool-order-roundtrip-"));
  const dir = await realpath(raw);
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  await fn(dir);
}

function entryByFile(list, file) {
  const found = list.belts.find((entry) => entry.file === file);
  assert.ok(found, `expected belt entry for ${file}`);
  return found;
}

test("file order permutations yield identical serialized output while preserving per-server tool order", () => {
  const fixture = buildBaselineFixture();
  const baseline = buildBeltList(fixture.files);
  assert.equal(baseline.ok, true);

  for (const ordered of permutations(fixture.files)) {
    const built = buildBeltList(ordered);
    assert.equal(built.ok, true);
    assert.equal(built.text, baseline.text);
    assert.equal(isListCurrent(baseline.text, built.text), true);
  }

  assert.deepEqual(
    baseline.list.belts.map((entry) => entry.file),
    [
      "belts/alpha-docs.yaml",
      "belts/bravo-audit.yaml",
      "belts/charlie-notes.yaml",
    ],
  );

  // Overlapping tool names keep their submitted order under each distinct server.
  const alphaEntry = entryByFile(baseline.list, "belts/alpha-docs.yaml");
  const bravoEntry = entryByFile(baseline.list, "belts/bravo-audit.yaml");
  const charlieEntry = entryByFile(baseline.list, "belts/charlie-notes.yaml");

  assert.deepEqual(
    alphaEntry.belt.items[0].tools.map((t) => t.name),
    ["verify_state", "fetch_item"],
  );
  assert.deepEqual(
    bravoEntry.belt.items.map((item) => ({
      server: item.server,
      tools: item.tools.map((t) => t.name),
    })),
    [
      { server: "bravo-primary", tools: ["verify_state", "fetch_item"] },
      { server: "bravo-backup", tools: ["fetch_item", "verify_state"] },
    ],
  );
  assert.deepEqual(
    charlieEntry.belt.items[0].tools.map((t) => t.name),
    ["export_bundle", "fetch_item"],
  );

  // CRLF line endings in a committed index remain equivalent to LF output.
  const crlfCommitted = baseline.text.replaceAll("\n", "\r\n");
  assert.equal(isListCurrent(crlfCommitted, baseline.text), true);
});

test("reordering named tools inside one server fails freshness only for that file and preserves search results", async (t) => {
  await withTempDir(t, async (dir) => {
    const fixture = buildBaselineFixture();
    const indexPath = path.join(dir, "index.json");

    for (const file of fixture.files) {
      await writeFile(path.join(dir, file.name), file.text, "utf8");
    }

    const initialFiles = await readBeltFolder(dir);
    const baseline = buildBeltList(initialFiles);
    assert.equal(baseline.ok, true);
    await writeFile(indexPath, baseline.text, "utf8");

    const committedBefore = await readFile(indexPath, "utf8");
    assert.equal(isListCurrent(committedBefore, baseline.text), true);

    // Reorder only the named tools inside bravo-primary; leave bravo-backup and neighbors untouched.
    await writeFile(
      path.join(dir, "bravo-audit.yaml"),
      fixture.bravoReorderedText,
      "utf8",
    );

    const updatedFiles = await readBeltFolder(dir);
    const rebuilt = buildBeltList(updatedFiles);
    assert.equal(rebuilt.ok, true);

    // Freshness check fails against the committed list.
    assert.equal(isListCurrent(committedBefore, rebuilt.text), false);

    // Permuting the updated input files still yields identical serialized output.
    for (const ordered of permutations(updatedFiles)) {
      const permuted = buildBeltList(ordered);
      assert.equal(permuted.ok, true);
      assert.equal(permuted.text, rebuilt.text);
    }

    // Changed file records the new digest and new tool order in bravo-primary only.
    const oldBravo = entryByFile(baseline.list, "belts/bravo-audit.yaml");
    const newBravo = entryByFile(rebuilt.list, "belts/bravo-audit.yaml");
    assert.notEqual(newBravo.sha256, oldBravo.sha256);
    assert.deepEqual(
      newBravo.belt.items.map((item) => ({
        server: item.server,
        tools: item.tools.map((tool) => tool.name),
      })),
      [
        { server: "bravo-primary", tools: ["fetch_item", "verify_state"] },
        { server: "bravo-backup", tools: ["fetch_item", "verify_state"] },
      ],
    );
    assert.deepEqual(
      newBravo.belt.items[1],
      oldBravo.belt.items[1],
      "unchanged sibling server with overlapping tool names must remain identical",
    );

    // Unchanged neighbor files keep identical digests, belt data, and tool orders.
    for (const neighborFile of [
      "belts/alpha-docs.yaml",
      "belts/charlie-notes.yaml",
    ]) {
      const oldNeighbor = entryByFile(baseline.list, neighborFile);
      const newNeighbor = entryByFile(rebuilt.list, neighborFile);
      assert.equal(newNeighbor.sha256, oldNeighbor.sha256);
      assert.deepEqual(newNeighbor.belt, oldNeighbor.belt);
    }

    // Public search entry converter produces identical belt-only entries with no extra results.
    const baselineEntries = parsePublicBeltList(baseline.text);
    const rebuiltEntries = parsePublicBeltList(rebuilt.text);
    assert.deepEqual(rebuiltEntries, baselineEntries);
    assert.equal(rebuiltEntries.length, 3);

    assert.deepEqual(
      rebuiltEntries.map((entry) => ({
        id: entry.id,
        name: entry.name,
        version: entry.version,
        kind: entry.kind,
        tasks: entry.tasks,
        category: entry.category,
        sourceCategories: entry.sourceCategories,
        sources: entry.sources,
        private: entry.private,
        mayBeSaved: entry.mayBeSaved,
      })),
      [
        {
          id: 'belt:["public-list","belts/alpha-docs.yaml"]',
          name: "alpha-docs",
          version: "1.0.0",
          kind: { value: "belt", origin: "stated" },
          tasks: {
            value: [{ verb: "check", object: "docs" }],
            origin: "stated",
          },
          category: { value: "documents-and-files", origin: "stated" },
          sourceCategories: ["documents-and-files"],
          sources: { value: ["public-belt-list"], origin: "stated" },
          private: false,
          mayBeSaved: true,
        },
        {
          id: 'belt:["public-list","belts/bravo-audit.yaml"]',
          name: "bravo-audit",
          version: "1.0.0",
          kind: { value: "belt", origin: "stated" },
          tasks: {
            value: [{ verb: "audit", object: "links" }],
            origin: "stated",
          },
          category: { value: "testing-and-quality", origin: "stated" },
          sourceCategories: ["testing-and-quality"],
          sources: { value: ["public-belt-list"], origin: "stated" },
          private: false,
          mayBeSaved: true,
        },
        {
          id: 'belt:["public-list","belts/charlie-notes.yaml"]',
          name: "charlie-notes",
          version: "1.0.0",
          kind: { value: "belt", origin: "stated" },
          tasks: {
            value: [{ verb: "summarize", object: "notes" }],
            origin: "stated",
          },
          category: { value: "writing-and-content", origin: "stated" },
          sourceCategories: ["writing-and-content"],
          sources: { value: ["public-belt-list"], origin: "stated" },
          private: false,
          mayBeSaved: true,
        },
      ],
    );

    // Search returns only the matching belt entries and never leaks named tools as results.
    for (const [task, category, expectedId] of [
      [
        "check docs",
        "documents-and-files",
        'belt:["public-list","belts/alpha-docs.yaml"]',
      ],
      [
        "audit links",
        "testing-and-quality",
        'belt:["public-list","belts/bravo-audit.yaml"]',
      ],
      [
        "summarize notes",
        "writing-and-content",
        'belt:["public-list","belts/charlie-notes.yaml"]',
      ],
    ]) {
      const byTask = searchIndex(rebuiltEntries, {
        text: task,
        filters: { task },
      });
      assert.equal(byTask.total, 1);
      assert.equal(byTask.hits[0].id, expectedId);

      const byCategory = searchIndex(rebuiltEntries, {
        filters: { category },
      });
      assert.equal(byCategory.total, 1);
      assert.equal(byCategory.hits[0].id, expectedId);
    }

    for (const toolName of ["fetch_item", "verify_state", "export_bundle"]) {
      const byTool = searchIndex(rebuiltEntries, { text: toolName });
      assert.equal(byTool.total, 0);
      assert.deepEqual(byTool.hits, []);
    }

    const allBelts = searchIndex(rebuiltEntries, {
      filters: { kind: "belt" },
    });
    assert.equal(allBelts.total, 3);
    const allTools = searchIndex(rebuiltEntries, {
      filters: { kind: "tool" },
    });
    assert.equal(allTools.total, 0);

    // Restoring the original tool order restores exact freshness against the committed list.
    await writeFile(
      path.join(dir, "bravo-audit.yaml"),
      fixture.bravo.text,
      "utf8",
    );
    const restored = buildBeltList(await readBeltFolder(dir));
    assert.equal(restored.ok, true);
    assert.equal(isListCurrent(committedBefore, restored.text), true);
    assert.equal(restored.text, committedBefore);
  });
});
