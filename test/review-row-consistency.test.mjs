import test from "node:test";
import assert from "node:assert/strict";
import {
  previewImport,
  projectImportRows,
} from "../packages/core/src/import-preview.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";

const mixedBeltText = `format_version: 1
name: mixed-review-belt
version: 2.0.0
description: Synthetic mixed belt for row consistency checks.
items:
  - kind: skill
    name: docs-check
    repo: github.com/example-org/docs-skills
    path: skills/docs-check
    commit: ${COMMIT_A}
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.2.3
    tools:
      - name: check_links
        fingerprint: ${FP_1}
      - name: check_images
        fingerprint: ${FP_2}
  - kind: tool
    server: audit-tools
    url: https://tools.example.org/audit
    tools:
      - name: run_audit
        fingerprint: ${FP_3}
`;

const localOnlyBeltText = `format_version: 1
name: local-only-review-belt
version: 1.0.0
items:
  - kind: skill
    name: docs-check
    repo: github.com/example-org/docs-skills
    path: skills/docs-check
    commit: ${COMMIT_A}
  - kind: tool
    server: local-only-server
    tools:
      - name: local_tool
        fingerprint: ${FP_1}
`;

function createMemoryWriter() {
  const calls = [];
  const entries = new Map();
  return {
    calls,
    entries,
    library: {
      async put(text, origin) {
        calls.push({ text, origin });
        const entry = {
          id: `mem-${entries.size + 1}`,
          name: "mixed-review-belt",
          version: "2.0.0",
          origin,
          text,
          savedAt: "2026-12-30T12:00:00.000Z",
        };
        entries.set(entry.id, entry);
        return { status: "stored", entry };
      },
    },
  };
}

async function buildPreview(text) {
  const preview = await previewImport(
    { kind: "file", path: "memory://synthetic-belt.yaml" },
    {
      openFile: async () => ({
        isFile: true,
        chunks: (async function* () {
          yield new TextEncoder().encode(text);
        })(),
      }),
      fetch: async () => {
        throw new Error("unexpected fetch");
      },
    },
  );
  assert.equal(preview.status, "preview");
  return preview;
}

test("unchanged mixed belt with multiple tools stores when preview rows match", async () => {
  const preview = await buildPreview(mixedBeltText);
  const writer = createMemoryWriter();

  assert.equal(preview.rows.length, 4);
  assert.deepEqual(preview.rows, projectImportRows(preview.belt));

  const result = await storeReviewedImport({
    preview,
    choice: "save",
    library: writer.library,
  });

  assert.equal(result.status, "stored");
  assert.equal(writer.calls.length, 1);
  assert.equal(writer.calls[0].origin, "imported");
  assert.equal(writer.calls[0].text, mixedBeltText);
});

test("missing tool row is rejected as invalid-preview without writing", async () => {
  const preview = await buildPreview(mixedBeltText);
  const writer = createMemoryWriter();

  const tampered = {
    ...preview,
    rows: preview.rows.filter(
      (row) => !(row.kind === "tool" && row.tool === "check_images"),
    ),
  };

  const result = await storeReviewedImport({
    preview: tampered,
    choice: "save",
    library: writer.library,
  });

  assert.deepEqual(result, { status: "invalid-preview" });
  assert.equal(writer.calls.length, 0);
  assert.equal(writer.entries.size, 0);
});

test("swapped preview rows are rejected as invalid-preview without writing", async () => {
  const preview = await buildPreview(mixedBeltText);
  const writer = createMemoryWriter();

  const swappedRows = [...preview.rows];
  [swappedRows[1], swappedRows[2]] = [swappedRows[2], swappedRows[1]];
  const tampered = {
    ...preview,
    rows: swappedRows,
  };

  const result = await storeReviewedImport({
    preview: tampered,
    choice: "save",
    library: writer.library,
  });

  assert.deepEqual(result, { status: "invalid-preview" });
  assert.equal(writer.calls.length, 0);
  assert.equal(writer.entries.size, 0);
});

test("outdated skill commit in preview rows is rejected as invalid-preview without writing", async () => {
  const preview = await buildPreview(mixedBeltText);
  const writer = createMemoryWriter();

  const tampered = {
    ...preview,
    rows: preview.rows.map((row) =>
      row.kind === "skill" ? { ...row, commit: COMMIT_B } : row,
    ),
  };

  const result = await storeReviewedImport({
    preview: tampered,
    choice: "save",
    library: writer.library,
  });

  assert.deepEqual(result, { status: "invalid-preview" });
  assert.equal(writer.calls.length, 0);
  assert.equal(writer.entries.size, 0);
});

test("changed package address in preview rows is rejected as invalid-preview without writing", async () => {
  const preview = await buildPreview(mixedBeltText);
  const writer = createMemoryWriter();

  const tampered = {
    ...preview,
    rows: preview.rows.map((row) =>
      row.kind === "tool" && row.server === "site-tools"
        ? { ...row, address: "npm:@example-org/site-tools@9.9.9" }
        : row,
    ),
  };

  const result = await storeReviewedImport({
    preview: tampered,
    choice: "save",
    library: writer.library,
  });

  assert.deepEqual(result, { status: "invalid-preview" });
  assert.equal(writer.calls.length, 0);
  assert.equal(writer.entries.size, 0);
});

test("extra unexpected property on a preview row is rejected as invalid-preview without writing", async () => {
  const preview = await buildPreview(mixedBeltText);
  const writer = createMemoryWriter();

  const tampered = {
    ...preview,
    rows: preview.rows.map((row, index) =>
      index === 0 ? { ...row, trusted: true } : row,
    ),
  };

  const result = await storeReviewedImport({
    preview: tampered,
    choice: "save",
    library: writer.library,
  });

  assert.deepEqual(result, { status: "invalid-preview" });
  assert.equal(writer.calls.length, 0);
  assert.equal(writer.entries.size, 0);
});

test("cancellation still returns cancelled without writing even when rows differ", async () => {
  const preview = await buildPreview(mixedBeltText);
  const writer = createMemoryWriter();

  const tampered = {
    ...preview,
    rows: [],
  };

  const result = await storeReviewedImport({
    preview: tampered,
    choice: "cancel",
    library: writer.library,
  });

  assert.deepEqual(result, { status: "cancelled" });
  assert.equal(writer.calls.length, 0);
  assert.equal(writer.entries.size, 0);
});

test("local-only belt remains unsuitable for portable storage without writing", async () => {
  const preview = await buildPreview(localOnlyBeltText);
  const writer = createMemoryWriter();

  const result = await storeReviewedImport({
    preview,
    choice: "save",
    library: writer.library,
  });

  assert.equal(result.status, "unsuitable");
  if (result.status === "unsuitable") {
    assert.equal(result.preview, preview);
    assert.ok(result.problems.length > 0);
  }
  assert.equal(writer.calls.length, 0);
  assert.equal(writer.entries.size, 0);
});
