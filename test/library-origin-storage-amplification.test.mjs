import assert from "node:assert/strict";
import test from "node:test";
import { measureLibraryOriginStorageAmplification } from "../packages/core/src/library-origin-storage-amplification.ts";

test("measures retained bytes by origin across replacement, refusal, and reopen", async () => {
  const report = await measureLibraryOriginStorageAmplification();

  assert.deepEqual(
    report.samples.map((sample) => sample.stage),
    ["created", "replaced", "replaced-again", "stale-refused", "reopened"],
  );
  for (const sample of report.samples) {
    assert.equal(sample.fileCount, 2);
    assert.equal(sample.files.length, 2);
    assert.deepEqual(
      sample.files.map((file) => file.origin),
      ["saved", "imported"],
    );
    assert.equal(
      sample.persistedBytes,
      sample.files.reduce((sum, file) => sum + file.persistedBytes, 0),
    );
    assert.equal(
      sample.submittedTextUtf8Bytes,
      sample.files.reduce((sum, file) => sum + file.textUtf8Bytes, 0),
    );
    assert.equal(
      sample.sharedOverheadBytes,
      sample.persistedBytes - sample.submittedTextUtf8Bytes,
    );
    for (const file of sample.files) {
      assert.equal(
        file.overheadBytes,
        file.persistedBytes - file.textUtf8Bytes,
      );
      assert.ok(file.persistedBytes > file.textUtf8Bytes);
    }
  }

  const [created, replaced, replacedAgain, stale, reopened] = report.samples;
  assert.ok(
    created.files.some((file) => file.textUtf8Bytes > file.characterCount),
  );
  assert.ok(
    replaced.persistedBytes < created.persistedBytes,
    "replacement shrinks stored text",
  );
  assert.ok(
    replacedAgain.persistedBytes > replaced.persistedBytes,
    "next replacement grows stored text",
  );
  assert.deepEqual(stale.files, replacedAgain.files);
  assert.equal(stale.persistedBytes, replacedAgain.persistedBytes);
  assert.deepEqual(reopened.files, replacedAgain.files);
  assert.deepEqual(
    report.retainedEntries.map((entry) => entry.origin),
    ["saved", "imported"],
  );
  assert.ok(report.retainedEntries.every((entry) => entry.readableAfterReopen));
  assert.equal(report.staleReplacementStatus, "changed");
});
