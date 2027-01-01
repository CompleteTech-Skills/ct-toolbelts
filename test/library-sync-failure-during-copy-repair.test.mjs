import assert from "node:assert/strict";
import {
  mkdtemp,
  open as fsOpen,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const NAME = "sync-repair-copy-belt";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";

const SEED_TIME = "2026-12-30T10:00:00.000Z";
const REJECTED_TIME = "2026-12-30T10:05:00.000Z";
const FAIL_SYNC_TIME = "2026-12-30T10:10:00.000Z";
const PARTIAL_WRITE_TIME = "2026-12-30T10:15:00.000Z";
const RETRY_TIME = "2026-12-30T10:20:00.000Z";

function readForOrigin(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function savedBelt({ version, description, fingerprint }) {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - inspect local saved copy",
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: local-tools",
    "    tools:",
    "      - name: inspect_local",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

function importedBelt({ version, description, fingerprint, commit }) {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - inspect portable imported copy",
    "category: documents-and-files",
    "items:",
    "  - kind: tool",
    "    server: portable-tools",
    "    package: npm:@example-org/portable-tools@1.2.3",
    "    tools:",
    "      - name: inspect_portable",
    `        fingerprint: ${fingerprint}`,
    "  - kind: skill",
    "    name: inspect-portable-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/inspect-portable",
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

function beltText(origin, { version, description, fingerprint, commit }) {
  return origin === "saved"
    ? savedBelt({ version, description, fingerprint })
    : importedBelt({ version, description, fingerprint, commit });
}

function openHandle(root, isoTime, fs) {
  return openBeltLibrary({
    root,
    read: readForOrigin,
    now: () => new Date(isoTime),
    ...(fs ? { fs } : {}),
  });
}

async function assertNoTempFiles(root, expectedIds) {
  const names = (await readdir(root)).sort();
  assert.deepEqual(
    names.filter((name) => name.endsWith(".tmp")),
    [],
  );
  assert.deepEqual(names, expectedIds.map((id) => `${id}.json`).sort());
}

async function assertRejectedAndUsableAgree(
  root,
  targetOrigin,
  targetId,
  otherEntry,
) {
  const reader = openHandle(root, RETRY_TIME);
  const detailed = await reader.listDetailed();
  const listed = await reader.list();

  assert.deepEqual(detailed.unreadable, []);
  assert.equal(detailed.rejected.length, 1);
  assert.equal(detailed.rejected[0].file, `${targetId}.json`);
  assert.equal(detailed.rejected[0].origin, targetOrigin);
  assert.ok(detailed.rejected[0].problems.length > 0);
  assert.ok(
    detailed.rejected[0].problems.some(
      (problem) =>
        typeof problem.field === "string" &&
        problem.field.includes("fingerprint") &&
        typeof problem.message === "string" &&
        typeof problem.fix === "string",
    ),
  );
  assert.equal(detailed.entries.length, 1);
  assert.equal(detailed.entries[0].id, otherEntry.id);
  assert.equal(detailed.entries[0].origin, otherEntry.origin);
  assert.equal(detailed.entries[0].storedAt, otherEntry.storedAt);
  assert.equal(detailed.entries[0].name, otherEntry.name);
  assert.equal(detailed.entries[0].version, otherEntry.version);
  assert.equal("text" in detailed.entries[0], false);

  assert.deepEqual(listed.unreadable, [`${targetId}.json`]);
  assert.deepEqual(listed.entries, [otherEntry]);

  assert.equal(await reader.get(targetId), undefined);
  await assert.rejects(reader.readOrThrow(targetId), /unreadable/i);
  assert.deepEqual(await reader.get(otherEntry.id), otherEntry);
  assert.deepEqual(await reader.readOrThrow(otherEntry.id), otherEntry);
}

for (const targetOrigin of ["saved", "imported"]) {
  const otherOrigin = targetOrigin === "saved" ? "imported" : "saved";

  test(`atomic repair of rejected ${targetOrigin} copy preserves readable ${otherOrigin} copy across sync and partial-write failures`, async (t) => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), `library-sync-repair-${targetOrigin}-`)),
    );
    t.after(() => rm(root, { recursive: true, force: true }));

    const initialTargetText = beltText(targetOrigin, {
      version: "1.0.0",
      description: `Initial ${targetOrigin} copy`,
      fingerprint: FINGERPRINT_A,
      commit: COMMIT_A,
    });
    const otherText = beltText(otherOrigin, {
      version: "1.2.0",
      description: `Readable ${otherOrigin} copy`,
      fingerprint: FINGERPRINT_A,
      commit: COMMIT_A,
    });
    const repairedTargetText = beltText(targetOrigin, {
      version: "2.0.0",
      description: `Repaired ${targetOrigin} copy`,
      fingerprint: FINGERPRINT_B,
      commit: COMMIT_B,
    });
    const rejectedTargetText = initialTargetText.replace(
      FINGERPRINT_A,
      "not-a-sha256-fingerprint",
    );

    assert.equal(readForOrigin(initialTargetText, targetOrigin).ok, true);
    assert.equal(readForOrigin(otherText, otherOrigin).ok, true);
    assert.equal(readForOrigin(repairedTargetText, targetOrigin).ok, true);
    assert.equal(readForOrigin(rejectedTargetText, targetOrigin).ok, false);
    assert.equal(/\borigin\s*:/.test(otherText), false);
    assert.equal(/\borigin\s*:/.test(repairedTargetText), false);

    const seed = openHandle(root, SEED_TIME);
    const targetSeed = await seed.put(initialTargetText, targetOrigin);
    const otherSeed = await seed.put(otherText, otherOrigin);
    assert.equal(targetSeed.status, "stored");
    assert.equal(otherSeed.status, "stored");
    assert.equal(targetSeed.entry.name, NAME);
    assert.equal(otherSeed.entry.name, NAME);
    assert.notEqual(targetSeed.entry.id, otherSeed.entry.id);

    const targetPath = join(root, `${targetSeed.entry.id}.json`);
    const otherPath = join(root, `${otherSeed.entry.id}.json`);
    const rejectedEnvelope = JSON.stringify({
      format: 1,
      origin: targetOrigin,
      storedAt: REJECTED_TIME,
      text: rejectedTargetText,
    });
    await writeFile(targetPath, rejectedEnvelope, "utf8");

    const rejectedBytes = await readFile(targetPath);
    const originalOtherBytes = await readFile(otherPath);
    assert.deepEqual(await readFile(targetPath, "utf8"), rejectedEnvelope);

    await assertRejectedAndUsableAgree(
      root,
      targetOrigin,
      targetSeed.entry.id,
      otherSeed.entry,
    );
    await assertNoTempFiles(root, [targetSeed.entry.id, otherSeed.entry.id]);

    // 1. Fail temporary file sync after a full replacement write.
    const syncFault = {
      tempName: "",
      writtenData: "",
      writeCount: 0,
      syncCount: 0,
      closeCount: 0,
      renameCount: 0,
    };
    const syncFailureWriter = openHandle(root, FAIL_SYNC_TIME, {
      async open(path, flags, mode) {
        const handle = await fsOpen(path, flags, mode);
        syncFault.tempName = basename(path);
        return {
          async writeFile(data) {
            syncFault.writeCount += 1;
            syncFault.writtenData = data;
            await handle.writeFile(data);
          },
          async sync() {
            syncFault.syncCount += 1;
            throw new Error("injected temp sync failure");
          },
          async close() {
            syncFault.closeCount += 1;
            await handle.close();
          },
        };
      },
      async rename() {
        syncFault.renameCount += 1;
        throw new Error("rename must not run after sync failure");
      },
    });

    await assert.rejects(
      syncFailureWriter.put(repairedTargetText, targetOrigin, {
        replace: true,
      }),
      /injected temp sync failure/,
    );
    assert.equal(syncFault.writeCount, 1);
    assert.equal(syncFault.syncCount, 1);
    assert.equal(syncFault.closeCount, 1);
    assert.equal(syncFault.renameCount, 0);
    assert.match(syncFault.tempName, /^\.belt-[a-f0-9]{32}\.tmp$/);
    const fullTempPayload = JSON.parse(syncFault.writtenData);
    assert.deepEqual(fullTempPayload, {
      format: 1,
      origin: targetOrigin,
      storedAt: FAIL_SYNC_TIME,
      text: repairedTargetText,
    });

    await assertNoTempFiles(root, [targetSeed.entry.id, otherSeed.entry.id]);
    assert.deepEqual(await readFile(targetPath), rejectedBytes);
    assert.deepEqual(await readFile(otherPath), originalOtherBytes);
    await assertRejectedAndUsableAgree(
      root,
      targetOrigin,
      targetSeed.entry.id,
      otherSeed.entry,
    );

    // 2. Fail with a partial write before sync.
    const partialFault = {
      tempName: "",
      writtenPrefix: "",
      fullLength: 0,
      writeCount: 0,
      syncCount: 0,
      closeCount: 0,
      renameCount: 0,
    };
    const partialWriter = openHandle(root, PARTIAL_WRITE_TIME, {
      async open(path, flags, mode) {
        const handle = await fsOpen(path, flags, mode);
        partialFault.tempName = basename(path);
        return {
          async writeFile(data) {
            partialFault.writeCount += 1;
            partialFault.fullLength = data.length;
            const prefix = data.slice(0, Math.floor(data.length / 2));
            partialFault.writtenPrefix = prefix;
            await handle.writeFile(prefix);
            throw new Error("injected partial write failure");
          },
          async sync() {
            partialFault.syncCount += 1;
            await handle.sync();
          },
          async close() {
            partialFault.closeCount += 1;
            await handle.close();
          },
        };
      },
      async rename() {
        partialFault.renameCount += 1;
        throw new Error("rename must not run after partial write failure");
      },
    });

    await assert.rejects(
      partialWriter.put(repairedTargetText, targetOrigin, { replace: true }),
      /injected partial write failure/,
    );
    assert.equal(partialFault.writeCount, 1);
    assert.ok(partialFault.writtenPrefix.length > 0);
    assert.ok(partialFault.writtenPrefix.length < partialFault.fullLength);
    assert.equal(partialFault.syncCount, 0);
    assert.equal(partialFault.closeCount, 1);
    assert.equal(partialFault.renameCount, 0);
    assert.match(partialFault.tempName, /^\.belt-[a-f0-9]{32}\.tmp$/);

    await assertNoTempFiles(root, [targetSeed.entry.id, otherSeed.entry.id]);
    assert.deepEqual(await readFile(targetPath), rejectedBytes);
    assert.deepEqual(await readFile(otherPath), originalOtherBytes);
    await assertRejectedAndUsableAgree(
      root,
      targetOrigin,
      targetSeed.entry.id,
      otherSeed.entry,
    );

    // 3. Clean retry repairs only the intended origin.
    const cleanWriter = openHandle(root, RETRY_TIME);
    const repaired = await cleanWriter.put(repairedTargetText, targetOrigin, {
      replace: true,
    });
    assert.equal(repaired.status, "stored");
    assert.equal(repaired.entry.id, targetSeed.entry.id);
    assert.equal(repaired.entry.origin, targetOrigin);
    assert.equal(repaired.entry.storedAt, RETRY_TIME);
    assert.equal(repaired.entry.name, NAME);
    assert.equal(repaired.entry.version, "2.0.0");
    assert.equal(repaired.entry.text, repairedTargetText);

    await assertNoTempFiles(root, [targetSeed.entry.id, otherSeed.entry.id]);
    assert.deepEqual(await readFile(otherPath), originalOtherBytes);

    const repairedEnvelope = JSON.parse(await readFile(targetPath, "utf8"));
    assert.deepEqual(repairedEnvelope, {
      format: 1,
      origin: targetOrigin,
      storedAt: RETRY_TIME,
      text: repairedTargetText,
    });
    assert.equal(/\borigin\s*:/.test(repairedEnvelope.text), false);

    const reopened = openHandle(root, RETRY_TIME);
    const detailed = await reopened.listDetailed();
    const listed = await reopened.list();
    assert.deepEqual(detailed.unreadable, []);
    assert.deepEqual(detailed.rejected, []);
    assert.equal(detailed.entries.length, 2);
    assert.deepEqual(listed.unreadable, []);
    assert.equal(listed.entries.length, 2);

    const detailedByOrigin = new Map(
      detailed.entries.map((entry) => [entry.origin, entry]),
    );
    const listedByOrigin = new Map(
      listed.entries.map((entry) => [entry.origin, entry]),
    );
    for (const expected of [repaired.entry, otherSeed.entry]) {
      const summary = detailedByOrigin.get(expected.origin);
      assert.ok(summary);
      assert.equal(summary.id, expected.id);
      assert.equal(summary.origin, expected.origin);
      assert.equal(summary.storedAt, expected.storedAt);
      assert.equal(summary.name, expected.name);
      assert.equal(summary.version, expected.version);
      assert.equal("text" in summary, false);
      assert.deepEqual(listedByOrigin.get(expected.origin), expected);
      assert.deepEqual(await reopened.get(expected.id), expected);
      assert.deepEqual(await reopened.readOrThrow(expected.id), expected);
    }
  });
}
