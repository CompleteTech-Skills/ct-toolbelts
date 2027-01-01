import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  buildCorpus,
  codePointLength,
  computeEntryInputBytes,
  CORPUS_VARIANTS,
  DEFAULT_DESCRIPTION_CODE_POINTS,
  DEFAULT_ENTRY_COUNT,
  jsonEncodedStringBytes,
  jsonEscapingOverheadBytes,
  parseCliArgs,
  runTextEscapingExperiment,
  utf8ByteLength,
} from "../experiments/index-storage-text-escaping.ts";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";

const execFileAsync = promisify(execFile);
const scriptPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../experiments/index-storage-text-escaping.ts",
);

async function withTempDir(fn) {
  const base = await realpath(os.tmpdir());
  const dir = await realpath(
    await mkdtemp(path.join(base, "ct-index-text-escaping-test-")),
  );
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function flattenScopes(scopes) {
  return scopes
    .flatMap((scope) =>
      scope.entries.map((entry) => ({ scope: scope.scope, entry })),
    )
    .sort((a, b) => (a.entry.id < b.entry.id ? -1 : 1));
}

test("byte accounting helpers measure code points, UTF-8 bytes, and JSON escaping overhead", () => {
  assert.equal(codePointLength("abcd"), 4);
  assert.equal(codePointLength('""""'), 4);
  assert.equal(codePointLength("\\\\\\\\"), 4);
  assert.equal(codePointLength("文書記録"), 4);
  // Surrogate pair counts as one code point and four UTF-8 bytes.
  assert.equal(codePointLength("a😀b"), 3);
  assert.equal(utf8ByteLength("a😀b"), 6);

  assert.equal(utf8ByteLength("abcd"), 4);
  assert.equal(utf8ByteLength('""""'), 4);
  assert.equal(utf8ByteLength("\\\\\\\\"), 4);
  assert.equal(utf8ByteLength("文書記録"), 12);

  assert.equal(jsonEncodedStringBytes("abcd"), 6);
  assert.equal(jsonEscapingOverheadBytes("abcd"), 0);

  assert.equal(jsonEncodedStringBytes('""""'), 10);
  assert.equal(jsonEscapingOverheadBytes('""""'), 4);

  assert.equal(jsonEncodedStringBytes("\\\\\\\\"), 10);
  assert.equal(jsonEscapingOverheadBytes("\\\\\\\\"), 4);

  assert.equal(jsonEncodedStringBytes("文書記録"), 14);
  assert.equal(jsonEscapingOverheadBytes("文書記録"), 0);

  const plainEntry = checkIndexEntry({
    id: "skill:byte-check",
    name: "Byte check",
    description: "abcd",
    version: "1.0.0",
    kind: { value: "skill", origin: "stated" },
    category: { value: "data-and-analysis", origin: "stated" },
    tasks: {
      value: [{ verb: "measure", object: "storage" }],
      origin: "stated",
    },
    useCases: { value: ["disk check"], origin: "stated" },
    sources: { value: ["synthetic"], origin: "stated" },
    sourceTags: ["sample"],
    private: false,
    mayBeSaved: true,
  });
  const quotedEntry = checkIndexEntry({ ...plainEntry, description: '""""' });
  const backslashEntry = checkIndexEntry({
    ...plainEntry,
    description: "\\\\\\\\",
  });
  const multibyteEntry = checkIndexEntry({
    ...plainEntry,
    description: "文書記録",
  });

  const plainBytes = computeEntryInputBytes(plainEntry);
  const quotedBytes = computeEntryInputBytes(quotedEntry);
  const backslashBytes = computeEntryInputBytes(backslashEntry);
  const multibyteBytes = computeEntryInputBytes(multibyteEntry);

  assert.equal(plainBytes.descriptionCodePoints, 4);
  assert.equal(plainBytes.descriptionUtf8Bytes, 4);
  assert.equal(plainBytes.descriptionJsonEscapedBytes, 0);

  assert.equal(quotedBytes.descriptionCodePoints, 4);
  assert.equal(quotedBytes.descriptionUtf8Bytes, 4);
  assert.equal(quotedBytes.descriptionJsonEscapedBytes, 4);
  assert.equal(quotedBytes.totalValueUtf8Bytes, plainBytes.totalValueUtf8Bytes);
  assert.equal(
    quotedBytes.totalValueJsonEscapedBytes -
      plainBytes.totalValueJsonEscapedBytes,
    4,
  );

  assert.equal(backslashBytes.descriptionCodePoints, 4);
  assert.equal(backslashBytes.descriptionUtf8Bytes, 4);
  assert.equal(backslashBytes.descriptionJsonEscapedBytes, 4);
  assert.equal(
    backslashBytes.totalValueUtf8Bytes,
    plainBytes.totalValueUtf8Bytes,
  );
  assert.equal(
    backslashBytes.totalValueJsonEscapedBytes -
      plainBytes.totalValueJsonEscapedBytes,
    4,
  );

  assert.equal(multibyteBytes.descriptionCodePoints, 4);
  assert.equal(multibyteBytes.descriptionUtf8Bytes, 12);
  assert.equal(multibyteBytes.descriptionJsonEscapedBytes, 0);
  assert.equal(
    multibyteBytes.totalValueUtf8Bytes - plainBytes.totalValueUtf8Bytes,
    8,
  );
  assert.equal(
    multibyteBytes.totalValueJsonEscapedBytes,
    plainBytes.totalValueJsonEscapedBytes,
  );
});

test("buildCorpus keeps record counts, scope layout, IDs, and non-description fields identical", () => {
  assert.equal(DEFAULT_ENTRY_COUNT, 10_000);
  assert.deepEqual(CORPUS_VARIANTS, [
    "plain",
    "quoted",
    "backslash",
    "multibyte",
  ]);

  const descriptionCodePoints = 24;
  const corpora = CORPUS_VARIANTS.map((variant) =>
    buildCorpus(variant, {
      entryCount: 15,
      descriptionCodePoints,
      unsavedEvery: 5,
    }),
  );
  const plainRows = flattenScopes(corpora[0].scopes);
  assert.equal(plainRows.length, 15);

  for (const corpus of corpora) {
    const rows = flattenScopes(corpus.scopes);
    assert.equal(rows.length, plainRows.length);
    for (let index = 0; index < rows.length; index += 1) {
      const base = plainRows[index];
      const current = rows[index];
      assert.equal(current.scope, base.scope);
      checkIndexEntry(current.entry);

      const { description: baseDesc, ...baseRest } = base.entry;
      const { description: currentDesc, ...currentRest } = current.entry;
      assert.deepEqual(currentRest, baseRest);
      assert.equal(codePointLength(baseDesc), descriptionCodePoints);
      assert.equal(codePointLength(currentDesc), descriptionCodePoints);
    }
  }
});

test("runTextEscapingExperiment rejects invalid option boundaries", async () => {
  await assert.rejects(
    () => runTextEscapingExperiment({ entryCount: 0 }),
    RangeError,
  );
  await assert.rejects(
    () => runTextEscapingExperiment({ descriptionCodePoints: 0 }),
    RangeError,
  );
  await assert.rejects(
    () => runTextEscapingExperiment({ descriptionCodePoints: 2001 }),
    RangeError,
  );
  await assert.rejects(
    () => runTextEscapingExperiment({ unsavedEvery: 1 }),
    RangeError,
  );
  await assert.rejects(
    () => runTextEscapingExperiment({ unsavedEvery: -1 }),
    RangeError,
  );
});

test("runTextEscapingExperiment writes real local indexes, checks exact reopen parity, and accounts for escaping and UTF-8 bytes", async () => {
  await withTempDir(async (tempRoot) => {
    let tick = 0;
    const clock = () => {
      const value = tick;
      tick += 2;
      return value;
    };
    const entryCount = 12;
    const descriptionCodePoints = 20;
    const unsavedEvery = 4; // entries 0, 4, 8 -> 3 unsaved, 9 persisted

    const report = await runTextEscapingExperiment({
      entryCount,
      descriptionCodePoints,
      unsavedEvery,
      tempRoot,
      clock,
    });

    assert.equal(report.entryCount, entryCount);
    assert.equal(report.descriptionCodePoints, descriptionCodePoints);
    assert.equal(report.unsavedEvery, unsavedEvery);
    assert.equal(report.corpora.length, 4);

    const byVariant = new Map(
      report.corpora.map((item) => [item.variant, item]),
    );
    const plain = byVariant.get("plain");
    const quoted = byVariant.get("quoted");
    const backslash = byVariant.get("backslash");
    const multibyte = byVariant.get("multibyte");

    assert.ok(plain && quoted && backslash && multibyte);

    for (const item of report.corpora) {
      assert.equal(item.inputCount, entryCount);
      assert.equal(item.acceptedCount, entryCount);
      assert.equal(item.expectedPersistedCount, 9);
      assert.equal(item.expectedUnsavedCount, 3);
      assert.equal(item.reopenedCount, 9);
      assert.equal(item.unsavedOmittedOnReopen, 3);
      assert.equal(item.persistedMatchedExact, true);
      assert.equal(item.descriptionCodePoints, descriptionCodePoints);
      assert.equal(
        item.inputValueUtf8Bytes.persisted + item.inputValueUtf8Bytes.unsaved,
        item.inputValueUtf8Bytes.all,
      );
      assert.equal(item.queries.length, 2);
      for (const query of item.queries) {
        assert.equal(query.elapsedMs, 2);
        assert.ok(query.total > 0);
        assert.ok(query.hitCount > 0);
      }
    }

    assert.equal(
      quoted.descriptionUtf8Bytes.persisted,
      plain.descriptionUtf8Bytes.persisted,
    );
    assert.equal(
      backslash.descriptionUtf8Bytes.persisted,
      plain.descriptionUtf8Bytes.persisted,
    );
    assert.equal(
      multibyte.descriptionUtf8Bytes.persisted,
      plain.descriptionUtf8Bytes.persisted * 3,
    );

    const expectedEscapeDelta = 9 * descriptionCodePoints;
    const expectedMultibyteDelta = 9 * descriptionCodePoints * 2;
    assert.equal(quoted.deltaVsPlainBytes, expectedEscapeDelta);
    assert.equal(backslash.deltaVsPlainBytes, expectedEscapeDelta);
    assert.equal(multibyte.deltaVsPlainBytes, expectedMultibyteDelta);

    assert.equal(
      quoted.descriptionEscapingOverheadBytes.persisted,
      expectedEscapeDelta,
    );
    assert.equal(
      backslash.descriptionEscapingOverheadBytes.persisted,
      expectedEscapeDelta,
    );
    assert.equal(plain.descriptionEscapingOverheadBytes.persisted, 0);
    assert.equal(multibyte.descriptionEscapingOverheadBytes.persisted, 0);

    // Ensure temporary index files were cleaned up.
    assert.deepEqual(await readdir(tempRoot), []);
  });
});

test("parseCliArgs parses valid flags and rejects invalid arguments", () => {
  assert.deepEqual(parseCliArgs([]), {
    entryCount: DEFAULT_ENTRY_COUNT,
    descriptionCodePoints: DEFAULT_DESCRIPTION_CODE_POINTS,
    unsavedEvery: 10,
    json: false,
  });
  assert.deepEqual(
    parseCliArgs([
      "--entries",
      "20",
      "--description-code-points",
      "40",
      "--unsaved-every",
      "0",
      "--json",
    ]),
    {
      entryCount: 20,
      descriptionCodePoints: 40,
      unsavedEvery: 0,
      json: true,
    },
  );
  assert.throws(() => parseCliArgs(["--unknown"]), RangeError);
  assert.throws(() => parseCliArgs(["--entries"]), RangeError);
});

test("experiment script runs offline with --json and prints all four corpora", async () => {
  const { stdout } = await execFileAsync(process.execPath, [
    "--experimental-strip-types",
    scriptPath,
    "--entries",
    "12",
    "--description-code-points",
    "16",
    "--unsaved-every",
    "4",
    "--json",
  ]);
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.entryCount, 12);
  assert.equal(parsed.descriptionCodePoints, 16);
  assert.deepEqual(
    parsed.corpora.map((item) => item.variant),
    ["plain", "quoted", "backslash", "multibyte"],
  );
  assert.ok(parsed.corpora.every((item) => item.persistedMatchedExact));
});
