import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const COMMIT = "c".repeat(40);

function toolBelt(name, fingerprint, origin) {
  const portableAddress =
    origin === "imported" ? "    package: npm:@example/tools@1.2.3\n" : "";
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    'description: "Synthetic replacement retry fixture"',
    "license: CC-BY-4.0",
    "tasks:",
    "  - check a synthetic tool",
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: local-tools",
    ...(portableAddress ? [portableAddress.trimEnd()] : []),
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

function readForOrigin(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

async function tempRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "format-retry-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function open(root, now) {
  return openBeltLibrary({
    root,
    read: readForOrigin,
    now,
  });
}

for (const origin of ["saved", "imported"]) {
  await test(`${origin} invalid format replacement can be corrected using the original revision`, async (t) => {
    const root = await tempRoot(t);
    let tick = 0;
    const times = [
      "2026-12-30T12:00:00.000Z",
      "2026-12-30T12:01:00.000Z",
      "2026-12-30T12:02:00.000Z",
    ];
    const now = () => new Date(times[Math.min(tick++, times.length - 1)]);
    const writer = open(root, now);
    const independent = open(root, now);
    const originalText = toolBelt(
      `format-retry-${origin}`,
      FINGERPRINT_A,
      origin,
    );
    const invalidText = originalText.replace(
      FINGERPRINT_A,
      "not-a-sha256-fingerprint",
    );
    const correctedText = originalText.replace(FINGERPRINT_A, FINGERPRINT_B);
    const neighborText = toolBelt(
      `format-retry-neighbor-${origin}`,
      FINGERPRINT_A,
      origin,
    );

    const original = await writer.put(originalText, origin);
    const neighbor = await writer.put(neighborText, origin);
    assert.equal(original.status, "stored");
    assert.equal(neighbor.status, "stored");
    assert.notEqual(original.entry.id, neighbor.entry.id);

    const rejected = await independent.replaceIfUnchanged(
      original.entry.id,
      originalText,
      invalidText,
      origin,
    );
    assert.equal(rejected.status, "invalid");
    assert.ok(rejected.problems.length > 0);
    assert.ok(
      rejected.problems.some(
        (problem) =>
          problem.field.includes("fingerprint") &&
          problem.message &&
          problem.fix,
      ),
    );

    const afterRejection = await writer.get(original.entry.id);
    assert.deepEqual(afterRejection, original.entry);
    assert.equal(afterRejection.text, originalText);
    assert.equal(afterRejection.storedAt, original.entry.storedAt);

    const corrected = await independent.replaceIfUnchanged(
      original.entry.id,
      originalText,
      correctedText,
      origin,
    );
    assert.equal(corrected.status, "stored");
    assert.equal(corrected.entry.id, original.entry.id);
    assert.equal(corrected.entry.origin, origin);
    assert.equal(corrected.entry.text, correctedText);
    assert.notEqual(corrected.entry.storedAt, original.entry.storedAt);

    const reopened = open(root, now);
    assert.deepEqual(await reopened.get(original.entry.id), corrected.entry);
    assert.deepEqual(await reopened.get(neighbor.entry.id), neighbor.entry);
    const listing = await reopened.list();
    assert.deepEqual(listing.unreadable, []);
    assert.equal(listing.entries.length, 2);
  });
}
