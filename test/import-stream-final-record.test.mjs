import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";

const enc = new TextEncoder();

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_FINAL = `sha256:${"0123456789abcdef".repeat(4)}`;

const DESCRIPTION = "Mixed café belt 🧰";

const MIXED_BELT_YAML = [
  "format_version: 1",
  "name: stream-final-record",
  "version: 1.0.0",
  `description: ${DESCRIPTION}`,
  "items:",
  "  - kind: skill",
  "    name: first-skill",
  "    repo: github.com/example-org/alpha-skills",
  "    path: skills/first-skill",
  `    commit: ${COMMIT_A}`,
  "  - kind: tool",
  "    server: alpha-tools",
  "    package: npm:@example-org/alpha-tools@1.2.3",
  "    tools:",
  "      - name: check_links",
  `        fingerprint: ${FP_A}`,
  "      - name: check_meta",
  `        fingerprint: ${FP_B}`,
  "  - kind: skill",
  "    name: second-skill",
  "    repo: github.com/example-org/beta-skills",
  "    path: skills/second-skill",
  `    commit: ${COMMIT_B}`,
  "  - kind: tool",
  "    server: omega-tools",
  "    url: https://tools.example.com/mcp",
  "    tools:",
  "      - name: final_check",
  `        fingerprint: ${FP_FINAL}`,
].join("\r\n");

const MALFORMED_FINAL_ITEM_YAML = [
  "format_version: 1",
  "name: stream-final-record",
  "version: 1.0.0",
  `description: ${DESCRIPTION}`,
  "items:",
  "  - kind: skill",
  "    name: first-skill",
  "    repo: github.com/example-org/alpha-skills",
  "    path: skills/first-skill",
  `    commit: ${COMMIT_A}`,
  "  - kind: tool",
  "    server: alpha-tools",
  "    package: npm:@example-org/alpha-tools@1.2.3",
  "    tools:",
  "      - name: check_links",
  `        fingerprint: ${FP_A}`,
  "      - name: check_meta",
  `        fingerprint: ${FP_B}`,
  "  - kind: tool",
  "    server: omega-tools",
  "    url: https://tools.example.com/mcp",
  "    tools:",
  "      - name: final_check",
  "        fingerprint: sha256:not-a-valid-fingerprint",
].join("\r\n");

const EXPECTED_ROWS = [
  {
    kind: "skill",
    name: "first-skill",
    provider: "example-org",
    repo: "github.com/example-org/alpha-skills",
    path: "skills/first-skill",
    commit: COMMIT_A,
  },
  {
    kind: "tool",
    server: "alpha-tools",
    tool: "check_links",
    fingerprint: FP_A,
    address: "npm:@example-org/alpha-tools@1.2.3",
  },
  {
    kind: "tool",
    server: "alpha-tools",
    tool: "check_meta",
    fingerprint: FP_B,
    address: "npm:@example-org/alpha-tools@1.2.3",
  },
  {
    kind: "skill",
    name: "second-skill",
    provider: "example-org",
    repo: "github.com/example-org/beta-skills",
    path: "skills/second-skill",
    commit: COMMIT_B,
  },
  {
    kind: "tool",
    server: "omega-tools",
    tool: "final_check",
    fingerprint: FP_FINAL,
    address: "https://tools.example.com/mcp",
  },
];

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

function indexOfBytes(haystack, needle, from = 0) {
  outer: for (let i = from; i <= haystack.byteLength - needle.byteLength; i++) {
    for (let j = 0; j < needle.byteLength; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function splitAtOffsets(bytes, offsets) {
  const sorted = [...new Set(offsets)]
    .filter((offset) => offset > 0 && offset < bytes.byteLength)
    .sort((a, b) => a - b);
  const chunks = [];
  let start = 0;
  for (const end of sorted) {
    chunks.push(bytes.slice(start, end));
    start = end;
  }
  chunks.push(bytes.slice(start));
  return chunks;
}

function splitMixedBelt(text, finalNeedle) {
  const bytes = enc.encode(text);
  const eAcute = enc.encode("é");
  const toolbox = enc.encode("🧰");
  const crlf = enc.encode("\r\n");
  const finalBytes = enc.encode(finalNeedle);

  const eAcuteAt = indexOfBytes(bytes, eAcute);
  const toolboxAt = indexOfBytes(bytes, toolbox);
  const firstCrlfAt = indexOfBytes(bytes, crlf);
  const lastCrlfAt = indexOfBytes(
    bytes,
    crlf,
    Math.max(0, bytes.byteLength - 200),
  );
  const finalAt = indexOfBytes(bytes, finalBytes);

  assert.ok(eAcuteAt > 0, "expected multibyte accented character");
  assert.ok(toolboxAt > eAcuteAt, "expected 4-byte emoji character");
  assert.ok(firstCrlfAt > 0, "expected CRLF line ending");
  assert.ok(lastCrlfAt > firstCrlfAt, "expected CRLF near final item");
  assert.ok(finalAt > lastCrlfAt, "expected final fingerprint needle");

  const offsets = [
    firstCrlfAt + 1, // split "\r" and "\n" on the first line ending
    eAcuteAt + 1, // split 2-byte UTF-8 "é"
    toolboxAt + 2, // split 4-byte UTF-8 "🧰"
    lastCrlfAt + 1, // split "\r" and "\n" right before final fingerprint line
    finalAt + Math.floor(finalBytes.byteLength / 2), // split final fingerprint
    bytes.byteLength - 1, // isolate the very last byte before EOF
  ];

  const chunks = splitAtOffsets(bytes, offsets);
  assert.equal(chunks.length, offsets.length + 1);
  return { bytes, chunks };
}

function assertNoPreviewData(result) {
  for (const key of ["rows", "belt", "text", "description"]) {
    assert.equal(Object.hasOwn(result, key), false, `unexpected key ${key}`);
  }
}

function makeFileDeps({ chunks, onAfterChunks }) {
  let openCalls = 0;
  let pullCalls = 0;
  let returnCalls = 0;
  let fetchCalls = 0;

  const deps = {
    openFile: async () => {
      openCalls++;
      let index = 0;
      return {
        isFile: true,
        chunks: {
          [Symbol.asyncIterator]() {
            return {
              next() {
                pullCalls++;
                if (index < chunks.length) {
                  return Promise.resolve({
                    done: false,
                    value: chunks[index++],
                  });
                }
                if (onAfterChunks) {
                  return onAfterChunks();
                }
                return Promise.resolve({ done: true, value: undefined });
              },
              return() {
                returnCalls++;
                return Promise.resolve({ done: true, value: undefined });
              },
            };
          },
        },
      };
    },
    fetch: async () => {
      fetchCalls++;
      throw new Error("fetch must not be called for local stream imports");
    },
  };

  return {
    deps,
    get openCalls() {
      return openCalls;
    },
    get pullCalls() {
      return pullCalls;
    },
    get returnCalls() {
      return returnCalls;
    },
    get fetchCalls() {
      return fetchCalls;
    },
  };
}

test("mixed belt split across Unicode, CRLF, and final fingerprint matches single-chunk read only after separate EOF", async () => {
  const { bytes, chunks } = splitMixedBelt(MIXED_BELT_YAML, FP_FINAL);
  const singleChunkSource = makeFileDeps({ chunks: [bytes.slice()] });
  const expected = await previewImport(
    { kind: "file", path: "/virtual/single-chunk.yaml" },
    singleChunkSource.deps,
  );

  assert.equal(expected.status, "preview");
  assert.deepEqual(expected.rows, EXPECTED_ROWS);
  assert.equal(expected.description, DESCRIPTION);
  assert.equal(expected.text, MIXED_BELT_YAML);
  assert.equal(singleChunkSource.fetchCalls, 0);

  const eofReached = createDeferred();
  const releaseEof = createDeferred();
  const streamedSource = makeFileDeps({
    chunks,
    onAfterChunks: () => {
      eofReached.resolve();
      return releaseEof.promise;
    },
  });

  let settled = false;
  const resultPromise = previewImport(
    { kind: "file", path: "/virtual/streamed.yaml" },
    streamedSource.deps,
  ).then((value) => {
    settled = true;
    return value;
  });

  await eofReached.promise;
  await flushMicrotasks();
  assert.equal(
    settled,
    false,
    "previewImport must wait for EOF after the final meaningful field",
  );
  assert.equal(streamedSource.pullCalls, chunks.length + 1);

  releaseEof.resolve({ done: true, value: undefined });
  const actual = await resultPromise;

  assert.equal(actual.status, "preview");
  assert.deepEqual(actual, expected);
  assert.deepEqual(actual.rows, EXPECTED_ROWS);
  assert.equal(streamedSource.openCalls, 1);
  assert.equal(streamedSource.returnCalls, 0);
  assert.equal(streamedSource.fetchCalls, 0);
});

test("late read failure after a parseable prefix returns no partial preview and cleans up", async () => {
  const { chunks } = splitMixedBelt(MIXED_BELT_YAML, FP_FINAL);
  const eofReached = createDeferred();
  const releaseFailure = createDeferred();
  const secretDetail = "late-stream-read-failure-sentinel";

  const source = makeFileDeps({
    chunks,
    onAfterChunks: () => {
      eofReached.resolve();
      return releaseFailure.promise;
    },
  });

  let settled = false;
  const resultPromise = previewImport(
    { kind: "file", path: "/virtual/late-failure.yaml" },
    source.deps,
  ).then((value) => {
    settled = true;
    return value;
  });

  await eofReached.promise;
  await flushMicrotasks();
  assert.equal(settled, false);

  releaseFailure.reject(new Error(secretDetail));
  const result = await resultPromise;

  assert.equal(result.status, "failed");
  assert.equal(result.reason, "unreachable");
  assert.equal(result.message.includes(secretDetail), false);
  assertNoPreviewData(result);
  assert.equal(source.returnCalls, 1);
  assert.equal(source.fetchCalls, 0);
});

test("final oversized chunk after a parseable prefix fails as too-large with no partial preview", async () => {
  const { bytes, chunks } = splitMixedBelt(MIXED_BELT_YAML, FP_FINAL);

  const exactSource = makeFileDeps({ chunks });
  const exactResult = await previewImport(
    { kind: "file", path: "/virtual/exact-limit.yaml" },
    exactSource.deps,
    { maxBytes: bytes.byteLength },
  );
  assert.equal(exactResult.status, "preview");
  assert.deepEqual(exactResult.rows, EXPECTED_ROWS);
  assert.equal(exactSource.returnCalls, 0);
  assert.equal(exactSource.fetchCalls, 0);

  const oversizedTail = enc.encode("\r\n# trailing-oversized-tail");
  const oversizedSource = makeFileDeps({
    chunks: [...chunks, oversizedTail],
  });
  const oversizedResult = await previewImport(
    { kind: "file", path: "/virtual/oversized-tail.yaml" },
    oversizedSource.deps,
    { maxBytes: bytes.byteLength },
  );

  assert.equal(oversizedResult.status, "failed");
  assert.equal(oversizedResult.reason, "too-large");
  assertNoPreviewData(oversizedResult);
  assert.equal(oversizedSource.pullCalls, chunks.length + 1);
  assert.equal(oversizedSource.returnCalls, 1);
  assert.equal(oversizedSource.fetchCalls, 0);
});

test("malformed final item after valid earlier items returns invalid with no partial preview after EOF", async () => {
  const { chunks } = splitMixedBelt(
    MALFORMED_FINAL_ITEM_YAML,
    "sha256:not-a-valid-fingerprint",
  );
  const eofReached = createDeferred();
  const releaseEof = createDeferred();

  const source = makeFileDeps({
    chunks,
    onAfterChunks: () => {
      eofReached.resolve();
      return releaseEof.promise;
    },
  });

  let settled = false;
  const resultPromise = previewImport(
    { kind: "file", path: "/virtual/malformed-final.yaml" },
    source.deps,
  ).then((value) => {
    settled = true;
    return value;
  });

  await eofReached.promise;
  await flushMicrotasks();
  assert.equal(settled, false);

  releaseEof.resolve({ done: true, value: undefined });
  const result = await resultPromise;

  assert.equal(result.status, "invalid");
  assert.ok(Array.isArray(result.problems) && result.problems.length > 0);
  assertNoPreviewData(result);
  assert.equal(source.returnCalls, 0);
  assert.equal(source.fetchCalls, 0);
});
