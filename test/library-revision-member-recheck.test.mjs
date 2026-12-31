import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reviewLibraryReplacement } from "../packages/core/src/library-replacement-review.ts";
import { reconcileLibraryRevisionSelection } from "../packages/core/src/library-revision-selection.ts";

const NAME = "shared-belt";
const VERSION = "1.0.0";
const FP_ALPHA = `sha256:${"a".repeat(64)}`;
const FP_BETA = `sha256:${"b".repeat(64)}`;
const FP_GAMMA = `sha256:${"c".repeat(64)}`;
const FP_BETA_CHANGED = `sha256:${"d".repeat(64)}`;

function belt(betaFingerprint = FP_BETA) {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${VERSION}`,
    "items:",
    "  - kind: tool",
    "    server: build-server",
    "    package: npm:build-server@1.0.0",
    "    tools:",
    "      - name: alpha",
    `        fingerprint: ${FP_ALPHA}`,
    "      - name: beta",
    `        fingerprint: ${betaFingerprint}`,
    "      - name: gamma",
    `        fingerprint: ${FP_GAMMA}`,
    "",
  ].join("\n");
}

const readForLibrary = (contents, origin) =>
  readBelt(contents, origin === "saved" ? "local" : "portable");
const options = (root) => ({
  root,
  read: readForLibrary,
  now: () => new Date("2026-12-30T12:00:00.000Z"),
});

function members(entry) {
  const result = readBelt(entry.text, "local");
  assert.equal(result.ok, true);
  return result.belt.items.flatMap((item) =>
    item.kind === "tool"
      ? item.tools.map((tool) => ({
          server: item.server,
          name: tool.name,
          fingerprint: tool.fingerprint,
        }))
      : [],
  );
}

async function assertChangedMemberReview(selected, reader, imported) {
  const selection = await reconcileLibraryRevisionSelection(selected, reader);
  assert.equal(selection.status, "revised");
  assert.deepEqual(selection.differences, {
    text: true,
    version: false,
    origin: false,
  });
  assert.deepEqual(members(selection.entry), [
    { server: "build-server", name: "alpha", fingerprint: FP_ALPHA },
    {
      server: "build-server",
      name: "beta",
      fingerprint: FP_BETA_CHANGED,
    },
    { server: "build-server", name: "gamma", fingerprint: FP_GAMMA },
  ]);
  assert.equal(imported.text, selected.text);

  const review = reviewLibraryReplacement(
    selected,
    selection.entry.text,
    "saved",
  );
  assert.equal(review.status, "preview");
  assert.equal(review.oldVersion, VERSION);
  assert.equal(review.proposedVersion, VERSION);
  assert.deepEqual(review.changedTools, [
    {
      server: "build-server",
      name: "beta",
      from: FP_BETA,
      to: FP_BETA_CHANGED,
    },
  ]);
  assert.deepEqual(review.added, []);
  assert.deepEqual(review.removed, []);
}

test("rechecks one changed server tool across live and reopened library readers", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-member-recheck-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  let selectingReader = openBeltLibrary(options(root));
  let changingReader = openBeltLibrary(options(root));
  const originalText = belt();
  const saved = await selectingReader.put(originalText, "saved");
  const imported = await changingReader.put(originalText, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.equal(saved.entry.name, imported.entry.name);
  assert.equal(saved.entry.version, imported.entry.version);
  assert.notEqual(saved.entry.id, imported.entry.id);

  const selected = (await selectingReader.list()).entries.find(
    (entry) => entry.id === saved.entry.id,
  );
  assert.deepEqual(selected, saved.entry);
  const changedText = belt(FP_BETA_CHANGED);
  const changed = await changingReader.replaceIfUnchanged(
    saved.entry.id,
    originalText,
    changedText,
    "saved",
  );
  assert.equal(changed.status, "stored");
  await assertChangedMemberReview(selected, selectingReader, imported.entry);

  const restored = await changingReader.replaceIfUnchanged(
    saved.entry.id,
    changedText,
    originalText,
    "saved",
  );
  assert.equal(restored.status, "stored");
  selectingReader = openBeltLibrary(options(root));
  changingReader = openBeltLibrary(options(root));
  const reopenedSelection = (await selectingReader.list()).entries.find(
    (entry) => entry.id === saved.entry.id,
  );
  assert.deepEqual(reopenedSelection, saved.entry);
  assert.deepEqual(members(reopenedSelection), members(imported.entry));

  const changedAgain = await changingReader.replaceIfUnchanged(
    saved.entry.id,
    originalText,
    changedText,
    "saved",
  );
  assert.equal(changedAgain.status, "stored");
  await assertChangedMemberReview(
    reopenedSelection,
    selectingReader,
    imported.entry,
  );
});
