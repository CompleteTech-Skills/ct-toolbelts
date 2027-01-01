import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";

const enc = new TextEncoder();
const UTF8_BOM = Uint8Array.from([0xef, 0xbb, 0xbf]);

const COMMIT_FIRST = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_LAST = "fedcba9876543210fedcba9876543210fedcba98";
const FP_LINKS = `sha256:${"a".repeat(64)}`;
const FP_HEADERS = `sha256:${"b".repeat(64)}`;
const FP_DOCS = `sha256:${"c".repeat(64)}`;

const mixedBelt = {
  format_version: 1,
  name: "bom-limit-parity-belt",
  version: "1.2.3",
  description: "Verify BOM transport counting and preview parity.",
  items: [
    {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example-org/review-skills",
      path: "skills/site-check",
      commit: COMMIT_FIRST,
    },
    {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example-org/site-tools@1.2.3",
      tools: [
        { name: "check_links", fingerprint: FP_LINKS },
        { name: "check_headers", fingerprint: FP_HEADERS },
      ],
    },
    {
      kind: "tool",
      server: "docs-tools",
      url: "https://tools.example.org/mcp",
      tools: [{ name: "search_docs", fingerprint: FP_DOCS }],
    },
    {
      kind: "skill",
      name: "docs-audit",
      repo: "github.com/other-owner/docs-skills",
      path: ".",
      commit: COMMIT_LAST,
    },
  ],
};

const compactJson = JSON.stringify(mixedBelt);

const restrictedYaml = [
  "format_version: 1",
  "name: bom-limit-parity-belt",
  "version: 1.2.3",
  "description: Verify BOM transport counting and preview parity.",
  "items:",
  "  - kind: skill",
  "    name: site-check",
  "    repo: github.com/example-org/review-skills",
  "    path: skills/site-check",
  `    commit: ${COMMIT_FIRST}`,
  "  - kind: tool",
  "    server: site-tools",
  "    package: npm:@example-org/site-tools@1.2.3",
  "    tools:",
  "      - name: check_links",
  `        fingerprint: ${FP_LINKS}`,
  "      - name: check_headers",
  `        fingerprint: ${FP_HEADERS}`,
  "  - kind: tool",
  "    server: docs-tools",
  "    url: https://tools.example.org/mcp",
  "    tools:",
  "      - name: search_docs",
  `        fingerprint: ${FP_DOCS}`,
  "  - kind: skill",
  "    name: docs-audit",
  "    repo: github.com/other-owner/docs-skills",
  "    path: .",
  `    commit: ${COMMIT_LAST}`,
  "",
].join("\n");

const expectedRows = [
  {
    kind: "skill",
    name: "site-check",
    provider: "example-org",
    repo: "github.com/example-org/review-skills",
    path: "skills/site-check",
    commit: COMMIT_FIRST,
  },
  {
    kind: "tool",
    server: "site-tools",
    tool: "check_links",
    fingerprint: FP_LINKS,
    address: "npm:@example-org/site-tools@1.2.3",
  },
  {
    kind: "tool",
    server: "site-tools",
    tool: "check_headers",
    fingerprint: FP_HEADERS,
    address: "npm:@example-org/site-tools@1.2.3",
  },
  {
    kind: "tool",
    server: "docs-tools",
    tool: "search_docs",
    fingerprint: FP_DOCS,
    address: "https://tools.example.org/mcp",
  },
  {
    kind: "skill",
    name: "docs-audit",
    provider: "other-owner",
    repo: "github.com/other-owner/docs-skills",
    path: ".",
    commit: COMMIT_LAST,
  },
];

const BOM_SPLIT_PLANS = [
  { label: "split-1-2", sizes: [1, 2] },
  { label: "split-2-1", sizes: [2, 1] },
  { label: "split-1-1-1", sizes: [1, 1, 1] },
  { label: "split-3-0", sizes: [3] },
];

const FORBIDDEN_PREVIEW_KEYS = [
  "belt",
  "description",
  "rows",
  "text",
  "trusted",
  "trust",
  "approved",
  "approvals",
  "overrides",
];

function concatBytes(...parts) {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function splitByPrefix(bytes, prefixSizes, bodyChunkSize = 29) {
  const chunks = [];
  let offset = 0;
  for (const size of prefixSizes) {
    if (offset >= bytes.byteLength) break;
    const end = Math.min(offset + size, bytes.byteLength);
    chunks.push(bytes.slice(offset, end));
    offset = end;
  }
  while (offset < bytes.byteLength) {
    const end = Math.min(offset + bodyChunkSize, bytes.byteLength);
    chunks.push(bytes.slice(offset, end));
    offset = end;
  }
  return chunks;
}

function makeFileHarness(chunks) {
  let openCalls = 0;
  let fetchCalls = 0;
  let returned = false;
  return {
    get openCalls() {
      return openCalls;
    },
    get fetchCalls() {
      return fetchCalls;
    },
    get cancelled() {
      return returned;
    },
    deps: {
      openFile: async () => {
        openCalls++;
        let i = 0;
        return {
          isFile: true,
          chunks: {
            [Symbol.asyncIterator]() {
              return {
                async next() {
                  if (i < chunks.length) {
                    return { done: false, value: chunks[i++] };
                  }
                  return { done: true, value: undefined };
                },
                async return() {
                  returned = true;
                  return { done: true, value: undefined };
                },
              };
            },
          },
        };
      },
      fetch: async () => {
        fetchCalls++;
        throw new Error("fetch must not be called for file imports");
      },
    },
  };
}

function makeLinkHarness(chunks, contentType, { expectCancel = false } = {}) {
  let openCalls = 0;
  let cancelled = false;
  const fetchCalls = [];
  return {
    get openCalls() {
      return openCalls;
    },
    get fetchCalls() {
      return fetchCalls;
    },
    get cancelled() {
      return cancelled;
    },
    deps: {
      openFile: async () => {
        openCalls++;
        throw new Error("openFile must not be called for link imports");
      },
      fetch: async (input, init) => {
        fetchCalls.push({ url: String(input), init });
        let i = 0;
        const body = new ReadableStream({
          pull(controller) {
            if (i < chunks.length) {
              controller.enqueue(chunks[i++]);
            } else if (!expectCancel) {
              controller.close();
            }
          },
          cancel() {
            cancelled = true;
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "content-type": contentType },
        });
      },
    },
  };
}

function assertSourceIsolation(harness, transport, sourceUrl, label) {
  if (transport === "file") {
    assert.equal(harness.openCalls, 1, `${label}: openCalls`);
    assert.equal(harness.fetchCalls, 0, `${label}: fetchCalls`);
  } else {
    assert.equal(harness.openCalls, 0, `${label}: openCalls`);
    assert.equal(harness.fetchCalls.length, 1, `${label}: fetchCalls`);
    assert.equal(harness.fetchCalls[0].url, sourceUrl, `${label}: fetch url`);
    assert.equal(
      harness.fetchCalls[0].init?.redirect,
      "manual",
      `${label}: redirect policy`,
    );
    assert.equal(
      harness.fetchCalls[0].init?.credentials,
      "omit",
      `${label}: credentials policy`,
    );
  }
}

function assertNoReviewFields(result, label) {
  for (const key of FORBIDDEN_PREVIEW_KEYS) {
    assert.equal(
      Object.hasOwn(result, key),
      false,
      `${label}: unexpected ${key}`,
    );
  }
}

function assertSuccessfulPreview(result, expectedText, label) {
  assert.equal(result.status, "preview", label);
  assert.equal(
    result.text.startsWith("\ufeff"),
    false,
    `${label}: BOM stripped`,
  );
  assert.equal(result.text, expectedText, `${label}: decoded text`);
  assert.equal(
    result.description,
    mixedBelt.description,
    `${label}: description`,
  );
  assert.deepEqual(result.belt, mixedBelt, `${label}: belt`);
  assert.deepEqual(result.rows, expectedRows, `${label}: rows`);

  assert.equal(
    result.rows[0].provider,
    "example-org",
    `${label}: skill 0 provider`,
  );
  assert.equal(
    result.rows[0].path,
    "skills/site-check",
    `${label}: skill 0 path`,
  );
  assert.equal(result.rows[0].commit, COMMIT_FIRST, `${label}: skill 0 pin`);
  assert.equal(
    result.rows[1].address,
    "npm:@example-org/site-tools@1.2.3",
    `${label}: tool 1 address`,
  );
  assert.equal(
    result.rows[1].fingerprint,
    FP_LINKS,
    `${label}: tool 1 fingerprint`,
  );
  assert.equal(
    result.rows[2].address,
    "npm:@example-org/site-tools@1.2.3",
    `${label}: tool 2 address`,
  );
  assert.equal(
    result.rows[2].fingerprint,
    FP_HEADERS,
    `${label}: tool 2 fingerprint`,
  );
  assert.equal(
    result.rows[3].address,
    "https://tools.example.org/mcp",
    `${label}: tool 3 address`,
  );
  assert.equal(
    result.rows[3].fingerprint,
    FP_DOCS,
    `${label}: tool 3 fingerprint`,
  );
  assert.equal(
    result.rows[4].provider,
    "other-owner",
    `${label}: skill 4 provider`,
  );
  assert.equal(result.rows[4].path, ".", `${label}: skill 4 path`);
  assert.equal(result.rows[4].commit, COMMIT_LAST, `${label}: skill 4 pin`);

  for (const key of [
    "trusted",
    "trust",
    "approved",
    "approvals",
    "overrides",
  ]) {
    assert.equal(Object.hasOwn(result, key), false, `${label}: ${key}`);
  }
}

const formats = [
  {
    name: "json",
    text: compactJson,
    contentType: "application/json; charset=utf-8",
    filePath: "/virtual/bom-limit-parity.json",
    linkUrl: "https://belts.example.org/bom-limit-parity.json",
  },
  {
    name: "yaml",
    text: restrictedYaml,
    contentType: "application/yaml; charset=utf-8",
    filePath: "/virtual/bom-limit-parity.yaml",
    linkUrl: "https://belts.example.org/bom-limit-parity.yaml",
  },
];

function makeHarness(transport, chunks, contentType, options) {
  return transport === "file"
    ? makeFileHarness(chunks)
    : makeLinkHarness(chunks, contentType, options);
}

function makeSource(transport, format) {
  return transport === "file"
    ? { kind: "file", path: format.filePath }
    : { kind: "link", url: format.linkUrl };
}

test("counts a split leading UTF-8 BOM in transport byte limit while removing it on decode", async () => {
  assert.notEqual(compactJson, restrictedYaml);

  let baselineReview = null;

  for (const format of formats) {
    const bodyBytes = enc.encode(format.text);
    const bomBytes = concatBytes(UTF8_BOM, bodyBytes);
    assert.equal(bomBytes.byteLength, bodyBytes.byteLength + 3);

    for (const transport of ["file", "link"]) {
      const source = makeSource(transport, format);

      // Control without BOM: exact bodyBytes succeeds, one byte less fails.
      const controlChunks = splitByPrefix(bodyBytes, [17, 31]);
      const controlExactHarness = makeHarness(
        transport,
        controlChunks,
        format.contentType,
      );
      const controlExact = await previewImport(
        source,
        controlExactHarness.deps,
        { maxBytes: bodyBytes.byteLength },
      );
      assertSourceIsolation(
        controlExactHarness,
        transport,
        format.linkUrl,
        `${format.name}-${transport}-control-exact`,
      );
      assertSuccessfulPreview(
        controlExact,
        format.text,
        `${format.name}-${transport}-control-exact`,
      );

      const controlUnderHarness = makeHarness(
        transport,
        controlChunks,
        format.contentType,
        { expectCancel: true },
      );
      const controlUnder = await previewImport(
        source,
        controlUnderHarness.deps,
        { maxBytes: bodyBytes.byteLength - 1 },
      );
      assertSourceIsolation(
        controlUnderHarness,
        transport,
        format.linkUrl,
        `${format.name}-${transport}-control-under`,
      );
      assert.equal(controlUnder.status, "failed");
      assert.equal(controlUnder.reason, "too-large");
      assert.equal(
        controlUnderHarness.cancelled,
        true,
        `${format.name}-${transport}-control-under: stream cancelled`,
      );
      assertNoReviewFields(
        controlUnder,
        `${format.name}-${transport}-control-under`,
      );

      if (baselineReview === null) {
        baselineReview = {
          belt: controlExact.belt,
          description: controlExact.description,
          rows: controlExact.rows,
        };
      } else {
        assert.deepEqual(
          {
            belt: controlExact.belt,
            description: controlExact.description,
            rows: controlExact.rows,
          },
          baselineReview,
          `${format.name}-${transport}-control matches baseline`,
        );
      }

      // With BOM split across reads: exact transport size succeeds, one byte less fails,
      // and decoded-size allowance (bodyBytes.byteLength) also fails because BOM counts.
      for (const plan of BOM_SPLIT_PLANS) {
        const chunks = splitByPrefix(bomBytes, plan.sizes);
        const label = `${format.name}-${transport}-bom-${plan.label}`;

        const exactHarness = makeHarness(transport, chunks, format.contentType);
        const exactResult = await previewImport(source, exactHarness.deps, {
          maxBytes: bomBytes.byteLength,
        });
        assertSourceIsolation(
          exactHarness,
          transport,
          format.linkUrl,
          `${label}-exact`,
        );
        assertSuccessfulPreview(exactResult, format.text, `${label}-exact`);
        assert.deepEqual(
          {
            belt: exactResult.belt,
            description: exactResult.description,
            rows: exactResult.rows,
          },
          baselineReview,
          `${label}-exact matches control baseline`,
        );

        for (const [limitLabel, maxBytes] of [
          ["minus-one", bomBytes.byteLength - 1],
          ["decoded-body-size", bodyBytes.byteLength],
        ]) {
          const overHarness = makeHarness(
            transport,
            chunks,
            format.contentType,
            { expectCancel: true },
          );
          const overResult = await previewImport(source, overHarness.deps, {
            maxBytes,
          });
          assertSourceIsolation(
            overHarness,
            transport,
            format.linkUrl,
            `${label}-${limitLabel}`,
          );
          assert.equal(overResult.status, "failed", `${label}-${limitLabel}`);
          assert.equal(
            overResult.reason,
            "too-large",
            `${label}-${limitLabel}`,
          );
          assert.equal(
            overHarness.cancelled,
            true,
            `${label}-${limitLabel}: stream cancelled`,
          );
          assertNoReviewFields(overResult, `${label}-${limitLabel}`);
        }
      }
    }
  }
});

test("rejects incomplete UTF-8 BOM marker bytes at end of input without review rows", async () => {
  const bareCases = [
    { label: "single-ef", chunks: [Uint8Array.from([0xef])] },
    { label: "pair-ef-bb", chunks: [Uint8Array.from([0xef, 0xbb])] },
    {
      label: "split-ef-bb",
      chunks: [Uint8Array.from([0xef]), Uint8Array.from([0xbb])],
    },
  ];

  for (const transport of ["file", "link"]) {
    const source = makeSource(transport, formats[0]);

    for (const item of bareCases) {
      const label = `${transport}-bare-${item.label}`;
      const harness = makeHarness(
        transport,
        item.chunks,
        formats[0].contentType,
      );
      const result = await previewImport(source, harness.deps, {
        maxBytes: 1024,
      });
      assertSourceIsolation(harness, transport, formats[0].linkUrl, label);
      assert.equal(result.status, "failed", label);
      assert.equal(result.reason, "not-text", label);
      assertNoReviewFields(result, label);
    }

    // Complete 3-byte BOM with no document body is invalid and produces no review rows.
    const emptyBomLabel = `${transport}-empty-complete-bom`;
    const emptyBomHarness = makeHarness(
      transport,
      [
        Uint8Array.from([0xef]),
        Uint8Array.from([0xbb]),
        Uint8Array.from([0xbf]),
      ],
      formats[0].contentType,
    );
    const emptyBomResult = await previewImport(source, emptyBomHarness.deps, {
      maxBytes: 3,
    });
    assertSourceIsolation(
      emptyBomHarness,
      transport,
      formats[0].linkUrl,
      emptyBomLabel,
    );
    assert.equal(emptyBomResult.status, "invalid", emptyBomLabel);
    assert.ok(emptyBomResult.problems.length > 0, emptyBomLabel);
    assertNoReviewFields(emptyBomResult, emptyBomLabel);
  }

  // Valid document bytes followed by incomplete trailing marker bytes fail as not-text.
  for (const format of formats) {
    const bodyBytes = enc.encode(format.text);
    for (const [tailLabel, tailChunks] of [
      ["ef", [Uint8Array.from([0xef])]],
      ["ef-bb", [Uint8Array.from([0xef, 0xbb])]],
      ["split-ef-bb", [Uint8Array.from([0xef]), Uint8Array.from([0xbb])]],
    ]) {
      const tailLength = tailChunks.reduce((sum, c) => sum + c.byteLength, 0);
      const chunks = [...splitByPrefix(bodyBytes, [23]), ...tailChunks];
      for (const transport of ["file", "link"]) {
        const label = `${format.name}-${transport}-trailing-${tailLabel}`;
        const source = makeSource(transport, format);
        const harness = makeHarness(transport, chunks, format.contentType);
        const result = await previewImport(source, harness.deps, {
          maxBytes: bodyBytes.byteLength + tailLength,
        });
        assertSourceIsolation(harness, transport, format.linkUrl, label);
        assert.equal(result.status, "failed", label);
        assert.equal(result.reason, "not-text", label);
        assertNoReviewFields(result, label);
      }
    }
  }
});
