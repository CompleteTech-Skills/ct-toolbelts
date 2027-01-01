import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const MAX_BELT_BYTES = 256 * 1024;
const NAME = "origin-pair-byte-limit";

const PINS = {
  saved: {
    commit: "0123456789abcdef0123456789abcdef01234567",
    fingerprint: `sha256:${"1".repeat(64)}`,
  },
  imported: {
    commit: "fedcba9876543210fedcba9876543210fedcba98",
    package: "npm:@example-org/origin-pair-tools@1.0.0",
    fingerprint: `sha256:${"2".repeat(64)}`,
  },
};

const COMPACT_PINS = {
  saved: {
    commit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    fingerprint: `sha256:${"3".repeat(64)}`,
  },
  imported: {
    commit: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    package: "npm:@example-org/origin-pair-tools@2.0.0",
    fingerprint: `sha256:${"4".repeat(64)}`,
  },
};

const utf8Bytes = (text) => new TextEncoder().encode(text).length;

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function beltText({ version, description, task, commit, pkg, fingerprint }) {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: pair-check",
    "    repo: github.com/example-org/origin-pair-skills",
    "    path: skills/pair-check",
    `    commit: ${commit}`,
    "  - kind: tool",
    "    server: pair-tools",
    ...(pkg ? [`    package: ${pkg}`] : []),
    "    tools:",
    "      - name: inspect_pair",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

function padToUtf8Bytes(baseText, targetBytes) {
  const remaining = targetBytes - utf8Bytes(baseText);
  assert.ok(
    remaining >= 3,
    `base text must leave room for comment padding (remaining=${remaining})`,
  );
  // Build comment lines using only ASCII so the multibyte description drives
  // the UTF-8 byte count past the UTF-16 code unit length.
  const lineBody = "p".repeat(120);
  const fullLine = `# ${lineBody}\n`;
  const fullLineCount = Math.floor(remaining / fullLine.length);
  const tail = remaining - fullLineCount * fullLine.length;
  let suffix = fullLine.repeat(fullLineCount);
  if (tail === 0) {
    // exact match
  } else if (tail === 1) {
    suffix += "\n";
  } else if (tail === 2) {
    suffix += "#\n";
  } else {
    suffix += `# ${"p".repeat(tail - 3)}\n`;
  }
  const padded = baseText + suffix;
  assert.equal(utf8Bytes(padded), targetBytes);
  return padded;
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "library-origin-pair-limit-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openLibrary(root, isoTime) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date(isoTime),
  });
}

async function assertExactState(reader, root, expectedByOrigin) {
  const expectedEntries = Object.values(expectedByOrigin).sort((a, b) =>
    a.name < b.name
      ? -1
      : a.name > b.name
        ? 1
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0,
  );

  for (const origin of ["saved", "imported"]) {
    const expected = expectedByOrigin[origin];
    const fetched = await reader.get(expected.id);
    assert.deepEqual(fetched, expected);

    const raw = JSON.parse(
      await readFile(join(root, `${expected.id}.json`), "utf8"),
    );
    assert.deepEqual(raw, {
      format: 1,
      origin,
      storedAt: expected.storedAt,
      text: expected.text,
    });
  }

  const listing = await reader.list();
  assert.deepEqual(listing.unreadable, []);
  assert.deepEqual(listing.entries, expectedEntries);

  const detailed = await reader.listDetailed();
  assert.deepEqual(detailed.unreadable, []);
  assert.deepEqual(detailed.rejected, []);
  assert.deepEqual(
    detailed.entries,
    expectedEntries.map(({ id, origin, storedAt, name, version }) => ({
      id,
      origin,
      storedAt,
      name,
      version,
    })),
  );
}

for (const targetOrigin of ["saved", "imported"]) {
  test(`oversized ${targetOrigin} replacement preserves both near-limit copies and allows compact conditional recovery`, async (t) => {
    const otherOrigin = targetOrigin === "saved" ? "imported" : "saved";
    const root = await makeRoot(t);

    const initialTexts = {
      saved: padToUtf8Bytes(
        beltText({
          version: "1.0.0",
          description: "Saved copy: résumé — 日本語 🛠️ near limit.",
          task: "inspect saved copy",
          commit: PINS.saved.commit,
          fingerprint: PINS.saved.fingerprint,
        }),
        MAX_BELT_BYTES,
      ),
      imported: padToUtf8Bytes(
        beltText({
          version: "1.1.0",
          description: "Imported copy: café — 한국어 📦 near limit.",
          task: "inspect imported copy",
          commit: PINS.imported.commit,
          pkg: PINS.imported.package,
          fingerprint: PINS.imported.fingerprint,
        }),
        MAX_BELT_BYTES,
      ),
    };

    for (const origin of ["saved", "imported"]) {
      assert.equal(utf8Bytes(initialTexts[origin]), MAX_BELT_BYTES);
      assert.ok(
        initialTexts[origin].length < MAX_BELT_BYTES,
        `${origin} copy must have multibyte UTF-8 expansion`,
      );
      assert.equal(readForLibrary(initialTexts[origin], origin).ok, true);
    }

    const seeder = openLibrary(root, "2026-12-30T12:00:00.000Z");
    const initial = {};
    for (const origin of ["saved", "imported"]) {
      const stored = await seeder.put(initialTexts[origin], origin);
      assert.equal(stored.status, "stored");
      assert.equal(stored.entry.origin, origin);
      assert.equal(stored.entry.name, NAME);
      initial[origin] = stored.entry;
    }
    assert.notEqual(initial.saved.id, initial.imported.id);
    assert.equal(initial.saved.version, "1.0.0");
    assert.equal(initial.imported.version, "1.1.0");

    // 1 byte past the 256 KiB UTF-8 reader limit while remaining under 256 KiB in UTF-16 length.
    const oversizedText = padToUtf8Bytes(
      beltText({
        version: "2.0.0",
        description: `Oversized ${targetOrigin}: naïve — 中文边界测试 🚀 över gränsen.`,
        task: `replace ${targetOrigin} copy`,
        commit: COMPACT_PINS[targetOrigin].commit,
        pkg: COMPACT_PINS[targetOrigin].package,
        fingerprint: COMPACT_PINS[targetOrigin].fingerprint,
      }),
      MAX_BELT_BYTES + 1,
    );
    assert.equal(utf8Bytes(oversizedText), MAX_BELT_BYTES + 1);
    assert.ok(oversizedText.length < MAX_BELT_BYTES);

    const writer = openLibrary(root, "2026-12-30T12:05:00.000Z");
    const rejected = await writer.replaceIfUnchanged(
      initial[targetOrigin].id,
      initialTexts[targetOrigin],
      oversizedText,
      targetOrigin,
    );
    assert.equal(rejected.status, "invalid");
    assert.ok(Array.isArray(rejected.problems) && rejected.problems.length > 0);
    assert.ok(
      rejected.problems.some(
        (problem) =>
          typeof problem === "object" &&
          problem !== null &&
          problem.message === "Belt exceeds the maximum size.",
      ),
    );

    // Reopen through a second handle and verify exact original state.
    const reopened = openLibrary(root, "2026-12-30T12:06:00.000Z");
    await assertExactState(reopened, root, initial);

    // Submit a valid compact replacement against the original revision.
    const compactText = beltText({
      version: "2.0.0",
      description: `Compact ${targetOrigin}: café — 日本語 ✅ recovered.`,
      task: `recover ${targetOrigin} copy`,
      commit: COMPACT_PINS[targetOrigin].commit,
      pkg: COMPACT_PINS[targetOrigin].package,
      fingerprint: COMPACT_PINS[targetOrigin].fingerprint,
    });
    assert.ok(utf8Bytes(compactText) < 2048);
    assert.equal(readForLibrary(compactText, targetOrigin).ok, true);

    const updated = await writer.replaceIfUnchanged(
      initial[targetOrigin].id,
      initialTexts[targetOrigin],
      compactText,
      targetOrigin,
    );
    assert.equal(updated.status, "stored");
    assert.equal(updated.entry.id, initial[targetOrigin].id);
    assert.equal(updated.entry.origin, targetOrigin);
    assert.equal(updated.entry.name, NAME);
    assert.equal(updated.entry.version, "2.0.0");
    assert.equal(updated.entry.storedAt, "2026-12-30T12:05:00.000Z");
    assert.equal(updated.entry.text, compactText);

    const expectedAfterRecovery = {
      [targetOrigin]: updated.entry,
      [otherOrigin]: initial[otherOrigin],
    };
    await assertExactState(reopened, root, expectedAfterRecovery);

    // A stale writer holding the original near-limit revision must be rejected with no side effects.
    const staleWriter = openLibrary(root, "2026-12-30T12:10:00.000Z");
    const staleAttempt = await staleWriter.replaceIfUnchanged(
      initial[targetOrigin].id,
      initialTexts[targetOrigin],
      beltText({
        version: "3.0.0",
        description: `Stale ${targetOrigin} write must be refused.`,
        task: `stale ${targetOrigin} update`,
        commit: COMPACT_PINS[targetOrigin].commit,
        pkg: COMPACT_PINS[targetOrigin].package,
        fingerprint: COMPACT_PINS[targetOrigin].fingerprint,
      }),
      targetOrigin,
    );
    assert.deepEqual(staleAttempt, { status: "changed" });

    // Confirm both copies remain untouched after the refused stale write.
    const finalReader = openLibrary(root, "2026-12-30T12:11:00.000Z");
    await assertExactState(finalReader, root, expectedAfterRecovery);
  });
}
