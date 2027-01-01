import assert from "node:assert/strict";
import test from "node:test";
import { compareCopyExportWarnings } from "../packages/picker/src/export-warning-copy-provenance.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP = `sha256:${"a".repeat(64)}`;

function present(origin, items, version = "1.0.0") {
  const id = `${origin}-id`;
  const belt = {
    format_version: 1,
    name: "shared-belt",
    version,
    items,
  };
  return {
    status: "present",
    id,
    origin,
    name: belt.name,
    version: belt.version,
    storedAt: "2026-12-31T00:00:00.000Z",
    text: "synthetic",
    belt,
  };
}

function tool(server, tools = ["run"]) {
  return {
    kind: "tool",
    server,
    tools: tools.map((name) => ({ name, fingerprint: FP })),
  };
}

function skill(name, path, repo, commit = COMMIT_A) {
  return { kind: "skill", name, path, repo, commit };
}

function comparison(saved, imported) {
  return { name: "shared-belt", saved, imported };
}

test("same version labels compare exact folder identities using the same visibility facts", () => {
  const saved = present("saved", [
    skill("review", "skills/one/review", "github.com/acme/skills", COMMIT_A),
  ]);
  const imported = present("imported", [
    skill("review", "skills/two/review", "github.com/acme/skills", COMMIT_B),
  ]);

  const result = compareCopyExportWarnings(comparison(saved, imported), {
    repositoryVisibility: { "github.com/acme/skills": "private" },
  });

  assert.equal(saved.version, imported.version);
  assert.equal(result.status, "complete");
  assert.equal(result.savedReview.warnings[0].path, "skills/one/review");
  assert.equal(result.importedReview.warnings[0].path, "skills/two/review");
  assert.equal(result.common.length, 0);
  assert.equal(result.savedOnly.length, 1);
  assert.equal(result.importedOnly.length, 1);
});

test("private and unknown visibility warnings are kept distinct and common warnings are exact", () => {
  const saved = present("saved", [
    skill("private-one", "skills/private", "github.com/acme/private"),
    skill("unknown-one", "skills/unknown", "github.com/acme/unknown"),
  ]);
  const imported = present("imported", [
    skill("private-one", "skills/private", "github.com/acme/private"),
    skill("unknown-one", "skills/unknown", "github.com/acme/unknown"),
  ]);

  const result = compareCopyExportWarnings(comparison(saved, imported), {
    repositoryVisibility: new Map([["github.com/acme/private", "private"]]),
  });

  assert.deepEqual(result.common.map((item) => item.warning.code).sort(), [
    "private_repository_skill",
    "unknown_repository_visibility",
  ]);
  assert.ok(result.common.every((item) => item.origin === "both"));
  assert.equal(result.savedOnly.length, 0);
  assert.equal(result.importedOnly.length, 0);
});

test("local-only server warnings are common by exact server identity", () => {
  const saved = present("saved", [tool("local-runner", ["run", "inspect"])]);
  const imported = present("imported", [tool("local-runner", ["run"])]);

  const result = compareCopyExportWarnings(comparison(saved, imported));

  assert.equal(result.common.length, 1);
  assert.equal(result.common[0].origin, "both");
  assert.equal(result.savedOnly.length, 0);
  assert.equal(result.importedOnly.length, 0);
  assert.equal(result.common[0].warning.server, "local-runner");
});

test("an unavailable copy makes the comparison incomplete and is never called portable", () => {
  const saved = present("saved", [tool("local-runner")]);
  const imported = { status: "missing", id: "imported-id", origin: "imported" };

  const result = compareCopyExportWarnings(comparison(saved, imported));

  assert.equal(result.status, "incomplete");
  assert.equal(result.savedReview.warnings.length, 1);
  assert.equal(result.importedReview, undefined);
  assert.equal(result.incomplete.imported, "missing");
  assert.match(
    result.summary,
    /imported is missing.*cannot be treated as portable/i,
  );
});

test("swapping the two copies preserves origin attribution", () => {
  const saved = present("saved", [
    skill("saved-private", "skills/a", "github.com/acme/a"),
  ]);
  const imported = present("imported", [
    skill("imported-private", "skills/b", "github.com/acme/b"),
  ]);
  const facts = {
    repositoryVisibility: {
      "github.com/acme/a": "private",
      "github.com/acme/b": "private",
    },
  };

  const forward = compareCopyExportWarnings(comparison(saved, imported), facts);
  const reversed = compareCopyExportWarnings(
    comparison(imported, saved),
    facts,
  );

  assert.equal(forward.savedOnly[0].warning.skillName, "saved-private");
  assert.equal(forward.importedOnly[0].warning.skillName, "imported-private");
  assert.equal(reversed.savedOnly[0].warning.skillName, "imported-private");
  assert.equal(reversed.importedOnly[0].warning.skillName, "saved-private");
  assert.equal(saved.belt.items[0].name, "saved-private");
  assert.equal(imported.belt.items[0].name, "imported-private");
});
