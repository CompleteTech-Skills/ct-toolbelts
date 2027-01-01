import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const BELT_PATH = "portable/multibyte-kit.yaml";
const COMMIT_A = "a".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const FIXED_STORED_AT = "2027-01-01T00:00:00.000Z";

// One portable belt with 2-byte (é), 3-byte (検/証), and 4-byte (🧰) UTF-8
// characters in its description, mixed CRLF/LF/CR line endings, one skill,
// and several tools across two tool servers.
const PORTABLE_BELT_TEXT = [
  "format_version: 1\r\n",
  "name: multibyte-kit\n",
  "version: 1.2.3\r\n",
  "description: Café 検証 toolkit 🧰 for local checks\r\n",
  "license: CC-BY-4.0\n",
  "tasks:\r\n",
  "  - check multibyte files\r",
  "category: testing-and-quality\r\n",
  "items:\n",
  "  - kind: skill\r\n",
  "    name: check-text\n",
  "    repo: github.com/example-org/sample-skills\r\n",
  "    path: skills/check-text\n",
  `    commit: ${COMMIT_A}\r\n`,
  "  - kind: tool\n",
  "    server: text-tools\r\n",
  "    package: npm:@example-org/text-tools@1.2.3\n",
  "    tools:\r\n",
  "      - name: verify_utf8\n",
  `        fingerprint: ${FP_1}\r\n`,
  "      - name: normalize_eol\n",
  `        fingerprint: ${FP_2}\r\n`,
  "  - kind: tool\n",
  "    server: audit-tools\r\n",
  "    url: https://tools.example.org/mcp\n",
  "    tools:\r\n",
  "      - name: report_findings\n",
  `        fingerprint: ${FP_3}\r\n`,
].join("");

const BELT_BYTES = Buffer.from(PORTABLE_BELT_TEXT, "utf8");

function indexOfSubarray(haystack, needle) {
  const index = Buffer.from(haystack).indexOf(Buffer.from(needle));
  assert.notEqual(
    index,
    -1,
    `expected byte sequence for ${JSON.stringify(needle)}`,
  );
  return index;
}

function splitAt(bytes, offsets) {
  const chunks = [];
  let start = 0;
  for (const offset of offsets) {
    assert.ok(
      offset > start && offset < bytes.byteLength,
      `invalid split offset ${offset}`,
    );
    chunks.push(bytes.subarray(start, offset));
    start = offset;
  }
  chunks.push(bytes.subarray(start));
  return chunks;
}

function chunkedFile(t, chunks, options = {}) {
  let index = 0;
  let returned = false;
  const iterator = {
    async next() {
      if (index < chunks.length) {
        const value = Uint8Array.from(chunks[index++]);
        return { done: false, value };
      }
      if (options.interruptAfterChunks) {
        throw new Error(options.interruptAfterChunks);
      }
      return { done: true, value: undefined };
    },
    return: t.mock.fn(async () => {
      returned = true;
      return { done: true, value: undefined };
    }),
  };
  return {
    wasReturned: () => returned,
    returnSpy: iterator.return,
    chunks: {
      [Symbol.asyncIterator]() {
        return iterator;
      },
    },
  };
}

function createDeps(t, file) {
  const openFile = t.mock.fn(async (path) => {
    assert.equal(path, BELT_PATH);
    return { isFile: true, chunks: file.chunks };
  });
  const fetch = t.mock.fn(() => {
    assert.fail("network access and item downloads are forbidden");
  });
  return { openFile, fetch };
}

function createLibrarySpy(t) {
  const entries = new Map();
  const calls = [];
  const put = t.mock.fn(async (text, origin) => {
    calls.push({ text, origin });
    assert.equal(origin, "imported");
    const id = createHash("sha256")
      .update(`${origin}\0multibyte-kit`)
      .digest("hex");
    if (entries.has(id)) {
      return { status: "exists", entry: entries.get(id) };
    }
    const entry = {
      id,
      origin,
      storedAt: FIXED_STORED_AT,
      name: "multibyte-kit",
      version: "1.2.3",
      text,
    };
    entries.set(id, entry);
    return { status: "stored", entry };
  });
  return { put, entries, calls };
}

test("import preview stream to storage produces identical results across chunk partitions", async (t) => {
  // Locate exact byte positions inside multibyte UTF-8 characters and
  // between CRLF pairs so every partition exercises a distinct boundary.
  const eAcuteOffset = indexOfSubarray(BELT_BYTES, "é"); // 2-byte UTF-8: c3 a9
  const kanjiOffset = indexOfSubarray(BELT_BYTES, "検"); // 3-byte UTF-8: e6 a4 9c
  const toolboxOffset = indexOfSubarray(BELT_BYTES, "🧰"); // 4-byte UTF-8: f0 9f a7 b0
  const firstCrlfOffset = indexOfSubarray(BELT_BYTES, "format_version: 1\r\n");
  const firstCrBetween = firstCrlfOffset + "format_version: 1\r".length;
  const secondCrlfOffset = indexOfSubarray(BELT_BYTES, "version: 1.2.3\r\n");
  const secondCrBetween = secondCrlfOffset + "version: 1.2.3\r".length;
  const itemCrlfOffset = indexOfSubarray(BELT_BYTES, "verify_utf8\n");
  const toolCrlfOffset = indexOfSubarray(
    BELT_BYTES,
    `fingerprint: ${FP_1}\r\n`,
  );
  const toolCrBetween = toolCrlfOffset + `fingerprint: ${FP_1}\r`.length;

  const partitions = [
    { name: "single chunk", chunks: [BELT_BYTES] },
    {
      name: "split inside 2-byte, 3-byte, and 4-byte UTF-8 characters",
      chunks: splitAt(BELT_BYTES, [
        eAcuteOffset + 1,
        kanjiOffset + 1,
        kanjiOffset + 2,
        toolboxOffset + 1,
        toolboxOffset + 2,
        toolboxOffset + 3,
      ]),
    },
    {
      name: "split between CRLF line endings",
      chunks: splitAt(BELT_BYTES, [
        firstCrBetween,
        secondCrBetween,
        toolCrBetween,
      ]),
    },
    {
      name: "mixed multibyte and line-ending splits",
      chunks: splitAt(BELT_BYTES, [
        firstCrBetween,
        eAcuteOffset + 1,
        kanjiOffset + 2,
        toolboxOffset + 2,
        itemCrlfOffset + "verify_utf8".length,
        toolCrBetween,
      ]),
    },
    {
      name: "one byte per chunk",
      chunks: Array.from(BELT_BYTES, (_, i) => BELT_BYTES.subarray(i, i + 1)),
    },
  ];

  // Reassembled chunks must reproduce the original bytes exactly for every partition.
  for (const partition of partitions) {
    assert.deepEqual(
      Buffer.concat(partition.chunks.map((c) => Buffer.from(c))),
      BELT_BYTES,
      `partition ${partition.name} altered bytes`,
    );
  }

  let baseline = null;

  for (const partition of partitions) {
    await t.test(partition.name, async (st) => {
      const file = chunkedFile(st, partition.chunks);
      const deps = createDeps(st, file);
      const library = createLibrarySpy(st);

      const preview = await previewImport(
        { kind: "file", path: BELT_PATH },
        deps,
        { maxBytes: BELT_BYTES.byteLength },
      );

      assert.equal(preview.status, "preview");
      assert.equal(deps.openFile.mock.callCount(), 1);
      assert.equal(deps.fetch.mock.callCount(), 0);
      assert.equal(preview.text, PORTABLE_BELT_TEXT);
      assert.equal(
        preview.description,
        "Café 検証 toolkit 🧰 for local checks",
      );
      assert.equal(preview.rows.length, 4);

      const view = importReviewView(preview);
      const previewId = importPreviewBinding(preview);
      const actionResult = readImportReviewAction(
        {
          action: [IMPORT_REVIEW_CONTINUE_ACTION],
          previewId: [previewId],
        },
        preview,
      );
      assert.equal(actionResult.status, "continue");
      assert.equal(actionResult.previewId, previewId);
      assert.equal(library.put.mock.callCount(), 0);

      const stored = await storeReviewedImport({
        preview: actionResult.preview,
        choice: "save",
        library,
      });

      assert.equal(stored.status, "stored");
      assert.equal(library.put.mock.callCount(), 1);
      assert.deepEqual(library.calls, [
        { text: PORTABLE_BELT_TEXT, origin: "imported" },
      ]);
      assert.equal(deps.fetch.mock.callCount(), 0);

      const rendered = renderUpdate(view);
      const snapshot = {
        rows: preview.rows,
        text: preview.text,
        description: preview.description,
        previewId,
        view,
        rendered,
        entry: stored.entry,
      };

      if (baseline === null) {
        baseline = snapshot;
        assert.deepEqual(preview.rows, [
          {
            kind: "skill",
            name: "check-text",
            provider: "example-org",
            repo: "github.com/example-org/sample-skills",
            path: "skills/check-text",
            commit: COMMIT_A,
          },
          {
            kind: "tool",
            server: "text-tools",
            tool: "verify_utf8",
            fingerprint: FP_1,
            address: "npm:@example-org/text-tools@1.2.3",
          },
          {
            kind: "tool",
            server: "text-tools",
            tool: "normalize_eol",
            fingerprint: FP_2,
            address: "npm:@example-org/text-tools@1.2.3",
          },
          {
            kind: "tool",
            server: "audit-tools",
            tool: "report_findings",
            fingerprint: FP_3,
            address: "https://tools.example.org/mcp",
          },
        ]);
      } else {
        assert.deepEqual(snapshot.rows, baseline.rows);
        assert.equal(snapshot.text, baseline.text);
        assert.equal(snapshot.description, baseline.description);
        assert.equal(snapshot.previewId, baseline.previewId);
        assert.deepEqual(snapshot.view, baseline.view);
        assert.deepEqual(snapshot.rendered, baseline.rendered);
        assert.deepEqual(snapshot.entry, baseline.entry);
      }
    });
  }
});

test("stream interrupted after a complete-looking first item cannot produce a stored preview", async (t) => {
  // Slice right after the complete first skill item, before the tool servers.
  const cutMarker = `commit: ${COMMIT_A}\r\n`;
  const cutOffset = indexOfSubarray(BELT_BYTES, cutMarker) + cutMarker.length;
  const partialFirstItem = BELT_BYTES.subarray(0, cutOffset);

  const file = chunkedFile(t, [partialFirstItem], {
    interruptAfterChunks: "synthetic stream interruption",
  });
  const deps = createDeps(t, file);
  const library = createLibrarySpy(t);

  const result = await previewImport({ kind: "file", path: BELT_PATH }, deps, {
    maxBytes: BELT_BYTES.byteLength,
  });

  assert.equal(result.status, "failed");
  assert.equal(result.reason, "unreachable");
  assert.equal(file.wasReturned(), true);
  assert.equal(deps.openFile.mock.callCount(), 1);
  assert.equal(deps.fetch.mock.callCount(), 0);

  const view = importReviewView(result);
  assert.match(view.announcement, /^Import failed:/);
  assert.doesNotMatch(
    renderUpdate(view).main,
    new RegExp(IMPORT_REVIEW_CONTINUE_ACTION),
  );

  const continueAttempt = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: ["stale-or-fabricated"],
    },
    result,
  );
  assert.equal(continueAttempt.status, "refreshed");
  assert.equal(continueAttempt.reason, "not-previewable");

  const storeAttempt = await storeReviewedImport({
    preview: result,
    choice: "save",
    library,
  });
  assert.deepEqual(storeAttempt, { status: "invalid-preview" });
  assert.equal(library.put.mock.callCount(), 0);
  assert.equal(library.entries.size, 0);
  assert.equal(deps.fetch.mock.callCount(), 0);
});

test("cancelling after a complete review stores nothing and makes no network requests", async (t) => {
  const file = chunkedFile(t, [BELT_BYTES]);
  const deps = createDeps(t, file);
  const library = createLibrarySpy(t);

  const preview = await previewImport({ kind: "file", path: BELT_PATH }, deps, {
    maxBytes: BELT_BYTES.byteLength,
  });
  assert.equal(preview.status, "preview");
  assert.equal(deps.openFile.mock.callCount(), 1);
  assert.equal(deps.fetch.mock.callCount(), 0);

  const view = importReviewView(preview);
  assert.match(view.announcement, /4 items/);

  const cancelledReview = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    preview,
  );
  assert.equal(cancelledReview.status, "cancelled");
  assert.match(cancelledReview.message, /Import cancelled/i);
  assert.match(renderUpdate(cancelledReview.view).main, /Import cancelled/i);

  const storeAttempt = await storeReviewedImport({
    preview,
    choice: "cancel",
    library,
  });
  assert.deepEqual(storeAttempt, { status: "cancelled" });
  assert.equal(library.put.mock.callCount(), 0);
  assert.equal(library.entries.size, 0);
  assert.equal(deps.fetch.mock.callCount(), 0);
});
