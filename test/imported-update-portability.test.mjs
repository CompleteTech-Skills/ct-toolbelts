import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";

const COMMIT = "a".repeat(40);
const FINGERPRINT = `sha256:${"b".repeat(64)}`;

function importedBelt() {
  return {
    format_version: 1,
    name: "portable-belt",
    version: "2.4.1",
    description: "Review a release before publishing.",
    license: "CC-BY-4.0",
    tasks: ["review release notes", "check release readiness"],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "release-check",
        repo: "github.com/example-org/release-skills",
        path: "skills/release-check",
        commit: COMMIT,
      },
      {
        kind: "tool",
        server: "release-tools",
        package: "npm:@example-org/release-tools@1.2.3",
        tools: [{ name: "check_notes", fingerprint: FINGERPRINT }],
      },
    ],
  };
}

const gainedTool = {
  kind: "tool",
  server: "local-release-tools",
  tools: [{ name: "inspect_draft", fingerprint: `sha256:${"c".repeat(64)}` }],
};

function openLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

test("an addressless gained server cannot update an imported belt but can be saved locally", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "imported-update-portability-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const library = openLibrary(root);
  const initial = await library.put(
    JSON.stringify(importedBelt(), null, 2),
    "imported",
  );
  assert.equal(initial.status, "stored");
  if (initial.status !== "stored") return;
  assert.equal(initial.entry.origin, "imported");

  const originalText = initial.entry.text;
  const original = readBelt(originalText, "portable");
  assert.equal(original.ok, true);
  if (!original.ok) return;

  const offer = offerBeltUpdate(initial.entry, original.belt, [gainedTool]);
  assert.ok(offer);
  assert.deepEqual(offer.gained, ["local-release-tools/inspect_draft"]);
  assert.ok(offer.choices.includes("update"));
  assert.ok(offer.choices.includes("save-as-new"));

  const update = await answerBeltUpdate({
    offer,
    belt: original.belt,
    answer: { choice: "update" },
    library,
  });
  assert.equal(update.status, "invalid");

  const afterRejectedUpdate = await openLibrary(root).get(initial.entry.id);
  assert.ok(afterRejectedUpdate);
  assert.equal(afterRejectedUpdate.text, originalText);
  assert.equal(afterRejectedUpdate.origin, "imported");
  const unchanged = readBelt(afterRejectedUpdate.text, "portable");
  assert.equal(unchanged.ok, true);
  if (!unchanged.ok) return;
  assert.equal(unchanged.belt.version, "2.4.1");
  assert.equal(unchanged.belt.name, "portable-belt");

  const saved = await answerBeltUpdate({
    offer,
    belt: original.belt,
    answer: { choice: "save-as-new", name: "portable-belt-local" },
    library,
  });
  assert.equal(saved.status, "saved");
  if (saved.status !== "saved") return;
  assert.equal(saved.entry.origin, "saved");

  const reopenedLibrary = openLibrary(root);
  const reopenedOriginal = await reopenedLibrary.get(initial.entry.id);
  assert.ok(reopenedOriginal);
  assert.equal(reopenedOriginal.text, originalText);
  assert.equal(reopenedOriginal.origin, "imported");

  const reopenedCopy = await reopenedLibrary.get(saved.entry.id);
  assert.ok(reopenedCopy);
  assert.equal(reopenedCopy.origin, "saved");
  const local = readBelt(reopenedCopy.text, "local");
  assert.equal(local.ok, true);
  if (!local.ok) return;
  assert.equal(local.belt.name, "portable-belt-local");
  assert.equal(local.belt.version, "1.0.0");
  assert.equal(local.belt.description, original.belt.description);
  assert.equal(local.belt.license, original.belt.license);
  assert.deepEqual(local.belt.tasks, original.belt.tasks);
  assert.equal(local.belt.category, original.belt.category);
  assert.deepEqual(local.belt.items, [...original.belt.items, gainedTool]);
});
