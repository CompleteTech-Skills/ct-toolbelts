import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const COMMIT_A = "a".repeat(40);
const FINGERPRINT_A = `sha256:${"1".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"2".repeat(64)}`;

const originAwareRead = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");
const portableOnlyRead = (text) => readBelt(text, "portable");

function makeBelt({
  name,
  version,
  description,
  server,
  packageRef,
  url,
  fingerprint = FINGERPRINT_A,
}) {
  const toolItem = {
    kind: "tool",
    server,
    tools: [{ name: "inspect_item", fingerprint }],
  };
  if (packageRef !== undefined) toolItem.package = packageRef;
  if (url !== undefined) toolItem.url = url;
  return JSON.stringify(
    {
      format_version: 1,
      name,
      version,
      description,
      items: [
        {
          kind: "skill",
          name: "check-step",
          repo: "github.com/example-org/sample-skills",
          path: "skills/check-step",
          commit: COMMIT_A,
        },
        toolItem,
      ],
    },
    null,
    2,
  );
}

function createClock(timestamps) {
  let index = 0;
  return () => new Date(timestamps[Math.min(index++, timestamps.length - 1)]);
}

function openWithPolicy(root, read, timestamps) {
  return openBeltLibrary({
    root,
    read,
    now: createClock(timestamps),
  });
}

async function snapshotDir(root) {
  const files = (await readdir(root)).sort();
  const contents = new Map();
  for (const file of files) {
    contents.set(file, await readFile(join(root, file), "utf8"));
  }
  return { files, contents };
}

function assertNoOriginInBeltText(text) {
  const parsed = JSON.parse(text);
  assert.equal(Object.hasOwn(parsed, "origin"), false);
  for (const item of parsed.items) {
    assert.equal(Object.hasOwn(item, "origin"), false);
  }
}

async function assertEnvelopesClean(root, expectedById) {
  const snapshot = await snapshotDir(root);
  const expectedFiles = [...expectedById.keys()]
    .map((id) => `${id}.json`)
    .sort();
  assert.deepEqual(snapshot.files, expectedFiles);

  for (const [id, expected] of expectedById) {
    const raw = snapshot.contents.get(`${id}.json`);
    assert.equal(typeof raw, "string");
    const envelope = JSON.parse(raw);
    assert.deepEqual(Object.keys(envelope).sort(), [
      "format",
      "origin",
      "storedAt",
      "text",
    ]);
    assert.equal(envelope.format, 1);
    assert.equal(envelope.origin, expected.origin);
    assert.equal(envelope.text, expected.text);
    assert.equal(new Date(envelope.storedAt).toISOString(), envelope.storedAt);
    assertNoOriginInBeltText(envelope.text);
  }
  return snapshot;
}

function assertSummaryMatchesEntry(summary, entry) {
  assert.equal("text" in summary, false);
  assert.deepEqual(summary, {
    id: entry.id,
    origin: entry.origin,
    storedAt: entry.storedAt,
    name: entry.name,
    version: entry.version,
  });
}

function assertPortableOriginDiagnostic(rejectedItem, expectedId) {
  assert.equal(rejectedItem.file, `${expectedId}.json`);
  assert.equal(rejectedItem.origin, "saved");
  assert.ok(rejectedItem.problems.length >= 1);
  assert.ok(
    rejectedItem.problems.some(
      (problem) =>
        problem.field === "items[1]" &&
        problem.message === "Portable tool servers require an origin.",
    ),
  );
}

test("mixed reader policies preserve data, clear stale diagnostics on recovery, and isolate origin text across reopen", async (t) => {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "belt-mixed-policy-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const beltName = "mixed-policy-belt";
  const savedLocalV1 = makeBelt({
    name: beltName,
    version: "1.0.0",
    description: "Initial local-only saved belt",
    server: "local-runner",
  });
  const savedPortableV2 = makeBelt({
    name: beltName,
    version: "1.1.0",
    description: "Portable replacement for saved belt",
    server: "local-runner",
    packageRef: "npm:@example-org/local-runner@1.1.0",
  });
  const savedLocalV3 = makeBelt({
    name: beltName,
    version: "1.2.0",
    description: "Restored local-only saved belt",
    server: "restored-local-runner",
    fingerprint: FINGERPRINT_B,
  });
  const importedPortable = makeBelt({
    name: beltName,
    version: "2.0.0",
    description: "Portable imported copy",
    server: "remote-runner",
    url: "https://mcp.example.org/tools",
    fingerprint: FINGERPRINT_B,
  });

  // Verify supported reader policy boundaries directly.
  assert.equal(originAwareRead(savedLocalV1, "saved").ok, true);
  assert.equal(portableOnlyRead(savedLocalV1, "saved").ok, false);
  assert.equal(originAwareRead(savedPortableV2, "saved").ok, true);
  assert.equal(portableOnlyRead(savedPortableV2, "saved").ok, true);
  assert.equal(originAwareRead(savedLocalV3, "saved").ok, true);
  assert.equal(portableOnlyRead(savedLocalV3, "saved").ok, false);
  assert.equal(originAwareRead(importedPortable, "imported").ok, true);
  assert.equal(portableOnlyRead(importedPortable, "imported").ok, true);

  const originalHandle = openWithPolicy(root, originAwareRead, [
    "2026-04-01T10:00:00.000Z",
    "2026-04-01T10:01:00.000Z",
    "2026-04-01T10:10:00.000Z",
    "2026-04-01T10:20:00.000Z",
  ]);
  const strictHandle = openWithPolicy(root, portableOnlyRead, [
    "2026-04-01T10:05:00.000Z",
  ]);

  // Phase 1: store local-only saved belt alongside portable imported copy.
  const putSaved = await originalHandle.put(savedLocalV1, "saved");
  const putImported = await originalHandle.put(importedPortable, "imported");
  assert.equal(putSaved.status, "stored");
  assert.equal(putImported.status, "stored");

  const savedId = putSaved.entry.id;
  const importedId = putImported.entry.id;
  assert.notEqual(savedId, importedId);

  const expectedPhase1 = new Map([
    [savedId, { origin: "saved", text: savedLocalV1 }],
    [importedId, { origin: "imported", text: importedPortable }],
  ]);
  const beforeStrictRead = await assertEnvelopesClean(root, expectedPhase1);

  async function verifyPhase1(originLib, strictLib) {
    const originDetailed = await originLib.listDetailed();
    assert.deepEqual(originDetailed.unreadable, []);
    assert.deepEqual(originDetailed.rejected, []);
    assert.equal(originDetailed.entries.length, 2);

    const originSaved = await originLib.get(savedId);
    const originImported = await originLib.get(importedId);
    assert.deepEqual(originSaved, putSaved.entry);
    assert.deepEqual(originImported, putImported.entry);
    assert.deepEqual(await originLib.readOrThrow(savedId), putSaved.entry);
    assert.deepEqual(
      await originLib.readOrThrow(importedId),
      putImported.entry,
    );
    assert.equal(originSaved.text, savedLocalV1);
    assert.equal(originImported.text, importedPortable);

    for (const summary of originDetailed.entries) {
      const full = summary.id === savedId ? putSaved.entry : putImported.entry;
      assertSummaryMatchesEntry(summary, full);
    }

    const strictDetailed = await strictLib.listDetailed();
    assert.deepEqual(strictDetailed.unreadable, []);
    assert.equal(strictDetailed.entries.length, 1);
    assertSummaryMatchesEntry(strictDetailed.entries[0], putImported.entry);
    assert.equal(strictDetailed.rejected.length, 1);
    assertPortableOriginDiagnostic(strictDetailed.rejected[0], savedId);

    // Detailed listing must not embed raw belt text for accepted or rejected records.
    const strictDetailedJson = JSON.stringify(strictDetailed);
    assert.equal(strictDetailedJson.includes("Initial local-only"), false);
    assert.equal(strictDetailedJson.includes("Portable imported"), false);

    const strictCompat = await strictLib.list();
    assert.deepEqual(strictCompat.unreadable, [`${savedId}.json`]);
    assert.deepEqual(strictCompat.entries, [putImported.entry]);

    assert.equal(await strictLib.get(savedId), undefined);
    await assert.rejects(() => strictLib.readOrThrow(savedId));
    assert.deepEqual(await strictLib.get(importedId), putImported.entry);
    assert.deepEqual(
      await strictLib.readOrThrow(importedId),
      putImported.entry,
    );

    const strictRefusedPut = await strictLib.put(savedLocalV1, "saved", {
      replace: true,
    });
    assert.equal(strictRefusedPut.status, "invalid");
    assert.ok(strictRefusedPut.problems.length >= 1);
  }

  await verifyPhase1(originalHandle, strictHandle);
  // Stricter reader rejections must never delete or rewrite stored files.
  const afterStrictRead = await snapshotDir(root);
  assert.deepEqual(afterStrictRead.files, beforeStrictRead.files);
  for (const [file, content] of beforeStrictRead.contents) {
    assert.equal(afterStrictRead.contents.get(file), content);
  }

  await verifyPhase1(
    openWithPolicy(root, originAwareRead, ["2026-04-01T10:06:00.000Z"]),
    openWithPolicy(root, portableOnlyRead, ["2026-04-01T10:07:00.000Z"]),
  );

  // Phase 2: replace saved belt with portable content via original handle.
  const replacedPortable = await originalHandle.replaceIfUnchanged(
    savedId,
    savedLocalV1,
    savedPortableV2,
    "saved",
  );
  assert.equal(replacedPortable.status, "stored");
  assert.equal(replacedPortable.entry.id, savedId);
  assert.equal(replacedPortable.entry.origin, "saved");
  assert.equal(replacedPortable.entry.version, "1.1.0");
  assert.equal(replacedPortable.entry.text, savedPortableV2);

  const expectedPhase2 = new Map([
    [savedId, { origin: "saved", text: savedPortableV2 }],
    [importedId, { origin: "imported", text: importedPortable }],
  ]);
  const phase2Snapshot = await assertEnvelopesClean(root, expectedPhase2);
  // Imported copy file remains byte-for-byte untouched.
  assert.equal(
    phase2Snapshot.contents.get(`${importedId}.json`),
    beforeStrictRead.contents.get(`${importedId}.json`),
  );

  async function verifyPhase2(originLib, strictLib) {
    for (const lib of [originLib, strictLib]) {
      const detailed = await lib.listDetailed();
      assert.deepEqual(detailed.unreadable, []);
      assert.deepEqual(detailed.rejected, []);
      assert.equal(detailed.entries.length, 2);

      const savedRead = await lib.get(savedId);
      const importedRead = await lib.get(importedId);
      assert.deepEqual(savedRead, replacedPortable.entry);
      assert.deepEqual(importedRead, putImported.entry);
      assert.deepEqual(await lib.readOrThrow(savedId), replacedPortable.entry);
      assert.deepEqual(await lib.readOrThrow(importedId), putImported.entry);
      assert.equal(savedRead.text, savedPortableV2);
      assert.equal(importedRead.text, importedPortable);

      for (const summary of detailed.entries) {
        const full =
          summary.id === savedId ? replacedPortable.entry : putImported.entry;
        assertSummaryMatchesEntry(summary, full);
      }

      const compat = await lib.list();
      assert.deepEqual(compat.unreadable, []);
      assert.equal(compat.entries.length, 2);
    }
  }

  await verifyPhase2(originalHandle, strictHandle);
  await verifyPhase2(
    openWithPolicy(root, originAwareRead, ["2026-04-01T10:15:00.000Z"]),
    openWithPolicy(root, portableOnlyRead, ["2026-04-01T10:16:00.000Z"]),
  );

  // Phase 3: restore a local-only server on the saved belt via original handle.
  const restoredLocal = await originalHandle.replaceIfUnchanged(
    savedId,
    savedPortableV2,
    savedLocalV3,
    "saved",
  );
  assert.equal(restoredLocal.status, "stored");
  assert.equal(restoredLocal.entry.id, savedId);
  assert.equal(restoredLocal.entry.origin, "saved");
  assert.equal(restoredLocal.entry.version, "1.2.0");
  assert.equal(restoredLocal.entry.text, savedLocalV3);

  const expectedPhase3 = new Map([
    [savedId, { origin: "saved", text: savedLocalV3 }],
    [importedId, { origin: "imported", text: importedPortable }],
  ]);
  const beforePhase3Strict = await assertEnvelopesClean(root, expectedPhase3);
  assert.equal(
    beforePhase3Strict.contents.get(`${importedId}.json`),
    beforeStrictRead.contents.get(`${importedId}.json`),
  );

  async function verifyPhase3(originLib, strictLib) {
    const originDetailed = await originLib.listDetailed();
    assert.deepEqual(originDetailed.unreadable, []);
    assert.deepEqual(originDetailed.rejected, []);
    assert.equal(originDetailed.entries.length, 2);

    const originSaved = await originLib.get(savedId);
    const originImported = await originLib.get(importedId);
    assert.deepEqual(originSaved, restoredLocal.entry);
    assert.deepEqual(originImported, putImported.entry);
    assert.deepEqual(await originLib.readOrThrow(savedId), restoredLocal.entry);
    assert.deepEqual(
      await originLib.readOrThrow(importedId),
      putImported.entry,
    );
    assert.equal(originSaved.text, savedLocalV3);
    assert.equal(originImported.text, importedPortable);

    for (const summary of originDetailed.entries) {
      const full =
        summary.id === savedId ? restoredLocal.entry : putImported.entry;
      assertSummaryMatchesEntry(summary, full);
    }

    const strictDetailed = await strictLib.listDetailed();
    assert.deepEqual(strictDetailed.unreadable, []);
    assert.equal(strictDetailed.entries.length, 1);
    assertSummaryMatchesEntry(strictDetailed.entries[0], putImported.entry);
    assert.equal(strictDetailed.rejected.length, 1);
    assertPortableOriginDiagnostic(strictDetailed.rejected[0], savedId);

    const strictCompat = await strictLib.list();
    assert.deepEqual(strictCompat.unreadable, [`${savedId}.json`]);
    assert.deepEqual(strictCompat.entries, [putImported.entry]);

    assert.equal(await strictLib.get(savedId), undefined);
    await assert.rejects(() => strictLib.readOrThrow(savedId));
    assert.deepEqual(await strictLib.get(importedId), putImported.entry);
    assert.deepEqual(
      await strictLib.readOrThrow(importedId),
      putImported.entry,
    );
  }

  await verifyPhase3(originalHandle, strictHandle);
  await verifyPhase3(
    openWithPolicy(root, originAwareRead, ["2026-04-01T10:25:00.000Z"]),
    openWithPolicy(root, portableOnlyRead, ["2026-04-01T10:26:00.000Z"]),
  );

  // Confirm no files were deleted or rewritten after reopening under strict policy.
  const afterPhase3Strict = await snapshotDir(root);
  assert.deepEqual(afterPhase3Strict.files, beforePhase3Strict.files);
  for (const [file, content] of beforePhase3Strict.contents) {
    assert.equal(afterPhase3Strict.contents.get(file), content);
  }
});
