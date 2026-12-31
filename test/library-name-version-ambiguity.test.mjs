import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";

const NAME = "name-version-ambiguity";
const VERSION = "1.0.0";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

function beltText(origin, detail) {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${VERSION}`,
    `description: ${JSON.stringify(detail)}`,
    "license: CC-BY-4.0",
    "category: testing-and-quality",
    "tasks:",
    `  - ${JSON.stringify(`inspect ${detail}`)}`,
    "items:",
    "  - kind: tool",
    "    server: local-checks",
    ...(origin === "imported"
      ? ["    package: npm:@example/local-checks@1.0.0"]
      : []),
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${FINGERPRINT}`,
    "",
  ].join("\n");
}

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");
const open = (root) =>
  openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });

for (const targetOrigin of ["saved", "imported"]) {
  test(`same-name, same-version ${targetOrigin} correction is isolated by entry ID`, async (t) => {
    const root = await realpath(
      await mkdtemp(join(await realpath(tmpdir()), "library-name-version-")),
    );
    t.after(() => rm(root, { recursive: true, force: true }));

    const otherOrigin = targetOrigin === "saved" ? "imported" : "saved";
    const originalText = beltText(
      targetOrigin,
      `${targetOrigin} original copy`,
    );
    const otherText = beltText(otherOrigin, `${otherOrigin} independent copy`);
    const correctionText = beltText(
      targetOrigin,
      `${targetOrigin} corrected copy`,
    );
    const staleText = beltText(
      targetOrigin,
      `${targetOrigin} stale replacement`,
    );
    const writer = open(root);
    const original = await writer.put(originalText, targetOrigin);
    const other = await writer.put(otherText, otherOrigin);
    assert.equal(original.status, "stored");
    assert.equal(other.status, "stored");
    assert.notEqual(original.entry.id, other.entry.id);
    assert.equal(original.entry.version, other.entry.version);

    const secondHandle = open(root);
    const listing = await secondHandle.list();
    assert.deepEqual(listing.unreadable, []);
    assert.equal(listing.entries.length, 2);
    assert.equal(
      (await secondHandle.get(original.entry.id))?.text,
      originalText,
    );
    assert.equal((await secondHandle.get(other.entry.id))?.text, otherText);

    const replaced = await secondHandle.replaceIfUnchanged(
      original.entry.id,
      originalText,
      correctionText,
      targetOrigin,
    );
    assert.equal(replaced.status, "stored");
    assert.equal(replaced.entry.id, original.entry.id);
    assert.equal(replaced.entry.origin, targetOrigin);
    assert.equal(replaced.entry.version, VERSION);

    const stale = await open(root).replaceIfUnchanged(
      original.entry.id,
      originalText,
      staleText,
      targetOrigin,
    );
    assert.deepEqual(stale, { status: "changed" });

    const reopened = open(root);
    const current = await reopened.get(original.entry.id);
    const untouched = await reopened.get(other.entry.id);
    assert.equal(current?.origin, targetOrigin);
    assert.equal(current?.version, VERSION);
    assert.equal(current?.text, correctionText);
    assert.equal(untouched?.origin, otherOrigin);
    assert.equal(untouched?.text, otherText);
    const saved = targetOrigin === "saved" ? current : untouched;
    assert.equal(saved?.origin, "saved");
    assert.equal(
      saved?.text,
      targetOrigin === "saved" ? correctionText : otherText,
    );
  });
}
