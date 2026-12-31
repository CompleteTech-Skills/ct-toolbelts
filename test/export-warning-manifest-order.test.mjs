import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildExportWarningManifestOrder } from "../packages/picker/src/export-warning-manifest-order.ts";
import { reviewExportPortability } from "../packages/picker/src/export-portability-preflight.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const FINGERPRINT_C = `sha256:${"c".repeat(64)}`;

test("manifest preserves parsed item order and maps each row through an offline round trip", () => {
  const belt = {
    format_version: 1,
    name: "public-review-belt",
    version: "2.3.4",
    items: [
      {
        kind: "skill",
        name: "review",
        repo: "github.com/example-org/public-skills",
        path: "skills/first-review",
        commit: COMMIT_A,
      },
      {
        kind: "tool",
        server: "local-tools",
        tools: [{ name: "inspect", fingerprint: FINGERPRINT_A }],
      },
      {
        kind: "skill",
        name: "review",
        repo: "github.com/example-org/public-skills",
        path: "skills/second-review",
        commit: COMMIT_B,
      },
      {
        kind: "tool",
        server: "portable-tools",
        package: "npm:@example-org/portable-tools@4.5.6",
        tools: [
          { name: "shared_name", fingerprint: FINGERPRINT_B },
          { name: "finish", fingerprint: FINGERPRINT_C },
        ],
      },
      {
        kind: "tool",
        server: "other-portable-tools",
        url: "https://mcp.example.org/tools",
        tools: [{ name: "shared_name", fingerprint: FINGERPRINT_C }],
      },
    ],
  };
  const entry = {
    id: "e".repeat(64),
    origin: "saved",
    name: belt.name,
    version: belt.version,
    storedAt: "2026-12-30T10:00:00.000Z",
    belt,
  };

  const review = reviewExportPortability({
    entry,
    repositoryVisibility: {
      "github.com/example-org/public-skills": "public",
    },
  });
  assert.equal(review.status, "warnings");
  const manifest = buildExportWarningManifestOrder(entry, review);

  assert.deepEqual(
    manifest.map((row) => [row.kind, row.itemIndex, row.name]),
    [
      ["skill", 0, "review"],
      ["tool", 1, "inspect"],
      ["skill", 2, "review"],
      ["tool", 3, "shared_name"],
      ["tool", 3, "finish"],
      ["tool", 4, "shared_name"],
    ],
  );
  assert.equal(manifest[0].version, COMMIT_A);
  assert.equal(manifest[2].version, COMMIT_B);
  assert.equal(manifest[0].visibility, "public");
  assert.equal(manifest[2].visibility, "public");
  assert.equal(manifest[1].warning.code, "non_portable_server_origin");
  assert.equal(manifest[1].warning.originKind, "missing");
  assert.equal(manifest[3].warning, undefined);
  assert.equal(manifest[5].warning, undefined);
  assert.equal(manifest[3].version, FINGERPRINT_B);
  assert.equal(manifest[5].version, FINGERPRINT_C);
  assert.equal(Object.isFrozen(manifest), true);
  assert.ok(manifest.every((row) => Object.isFrozen(row)));

  const exportedText = JSON.stringify(belt);
  const roundTrip = readBelt(exportedText, "local");
  assert.equal(roundTrip.ok, true);
  if (!roundTrip.ok) return;
  for (const row of manifest) {
    const parsedItem = roundTrip.belt.items[row.itemIndex];
    assert.ok(parsedItem);
    if (row.kind === "skill") {
      assert.equal(parsedItem.kind, "skill");
      assert.equal(parsedItem.name, row.name);
      assert.equal(parsedItem.repo, row.repo);
      assert.equal(parsedItem.path, row.path);
      assert.equal(parsedItem.commit, row.version);
    } else {
      assert.equal(parsedItem.kind, "tool");
      assert.equal(parsedItem.server, row.server);
      const matchingTool = parsedItem.tools.find(
        (tool) => tool.name === row.name && tool.fingerprint === row.version,
      );
      assert.ok(matchingTool, `row maps to ${row.server}/${row.name}`);
    }
  }
});

test("manifest keeps unknown repository visibility explicit", () => {
  const entry = {
    id: "f".repeat(64),
    origin: "saved",
    name: "visibility-review",
    version: "1.0.0",
    storedAt: "2026-12-30T10:00:00.000Z",
    belt: {
      format_version: 1,
      name: "visibility-review",
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "unknown-skill",
          repo: "github.com/example-org/unresolved-skills",
          path: "skills/check",
          commit: COMMIT_A,
        },
      ],
    },
  };
  const review = reviewExportPortability({ entry });
  const [row] = buildExportWarningManifestOrder(entry, review);
  assert.equal(row.visibility, "unknown");
  assert.equal(row.warning.code, "unknown_repository_visibility");
});

test("manifest rejects a review for a different entry revision", () => {
  const entry = {
    id: "a".repeat(64),
    origin: "saved",
    name: "small-belt",
    version: "1.0.0",
    storedAt: "2026-12-30T10:00:00.000Z",
    belt: {
      format_version: 1,
      name: "small-belt",
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "check",
          repo: "github.com/example-org/public-skills",
          path: "skills/check",
          commit: COMMIT_A,
        },
      ],
    },
  };
  const review = reviewExportPortability({ entry });
  const changed = structuredClone(entry);
  changed.belt.items[0].commit = COMMIT_B;
  assert.throws(
    () => buildExportWarningManifestOrder(changed, review),
    /does not match/,
  );
});
