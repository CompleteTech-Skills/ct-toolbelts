import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";

const enc = new TextEncoder();

const COMMIT_FIRST = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_LAST = "fedcba9876543210fedcba9876543210fedcba98";
const FP_LINKS = `sha256:${"1".repeat(64)}`;
const FP_HEADERS = `sha256:${"2".repeat(64)}`;
const FP_DOCS = `sha256:${"3".repeat(64)}`;

const portableBelt = {
  format_version: 1,
  name: "portable-review-belt",
  version: "1.2.3",
  description: "Review skills and tools across block YAML and compact JSON.",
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

const compactJson = JSON.stringify(portableBelt);

const blockYaml = [
  "format_version: 1",
  "name: portable-review-belt",
  "version: 1.2.3",
  "description: Review skills and tools across block YAML and compact JSON.",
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

const invalidLastItemBelt = {
  ...portableBelt,
  items: portableBelt.items.map((item, index, all) => {
    if (index !== all.length - 1) return item;
    const { commit: _removed, ...withoutCommit } = item;
    return withoutCommit;
  }),
};

const invalidCompactJson = JSON.stringify(invalidLastItemBelt);

const invalidBlockYaml = blockYaml.replace(`    commit: ${COMMIT_LAST}\n`, "");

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

function chunkedBytes(text, chunkSize = 24) {
  const bytes = enc.encode(text);
  const chunks = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(bytes.slice(i, i + chunkSize));
  }
  return chunks;
}

function makeFileHarness(text) {
  const chunks = chunkedBytes(text);
  let openCalls = 0;
  let fetchCalls = 0;
  return {
    get openCalls() {
      return openCalls;
    },
    get fetchCalls() {
      return fetchCalls;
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
              };
            },
          },
        };
      },
      fetch: async () => {
        fetchCalls++;
        throw new Error("fetch must not be called for file previews");
      },
    },
  };
}

function makeLinkHarness(text, contentType) {
  const chunks = chunkedBytes(text);
  let openCalls = 0;
  const fetchCalls = [];
  return {
    get openCalls() {
      return openCalls;
    },
    get fetchCalls() {
      return fetchCalls;
    },
    deps: {
      openFile: async () => {
        openCalls++;
        throw new Error("openFile must not be called for link previews");
      },
      fetch: async (input, init) => {
        fetchCalls.push({ url: String(input), init });
        let i = 0;
        const body = new ReadableStream({
          pull(controller) {
            if (i < chunks.length) {
              controller.enqueue(chunks[i++]);
            } else {
              controller.close();
            }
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

function reviewDataOf(result) {
  return {
    belt: result.belt,
    description: result.description,
    rows: result.rows,
  };
}

function assertNoPartialReview(result, label) {
  for (const key of [
    "belt",
    "description",
    "rows",
    "text",
    "trusted",
    "trust",
    "approved",
    "approvals",
    "overrides",
  ]) {
    assert.equal(
      Object.hasOwn(result, key),
      false,
      `${label}: unexpected ${key}`,
    );
  }
}

test("block YAML and compact JSON produce matching previews across file and synthetic link sources", async () => {
  assert.notEqual(blockYaml, compactJson);

  const cases = [
    {
      label: "yaml-file",
      source: { kind: "file", path: "/virtual/portable-review-belt.yaml" },
      document: blockYaml,
      harness: makeFileHarness(blockYaml),
      transport: "file",
    },
    {
      label: "yaml-link",
      source: {
        kind: "link",
        url: "https://belts.example.org/portable-review-belt.yaml",
      },
      document: blockYaml,
      harness: makeLinkHarness(blockYaml, "application/yaml; charset=utf-8"),
      transport: "link",
    },
    {
      label: "json-file",
      source: { kind: "file", path: "/virtual/portable-review-belt.json" },
      document: compactJson,
      harness: makeFileHarness(compactJson),
      transport: "file",
    },
    {
      label: "json-link",
      source: {
        kind: "link",
        url: "https://belts.example.org/portable-review-belt.json",
      },
      document: compactJson,
      harness: makeLinkHarness(compactJson, "application/json; charset=utf-8"),
      transport: "link",
    },
  ];

  const results = new Map();
  for (const entry of cases) {
    const result = await previewImport(entry.source, entry.harness.deps);
    assert.equal(result.status, "preview", entry.label);

    // Original document is preserved verbatim and separately from review data.
    assert.equal(result.text, entry.document, entry.label);
    assert.equal(Object.hasOwn(result.belt, "text"), false, entry.label);

    // Description and ordered review rows match expectations.
    assert.equal(result.description, portableBelt.description, entry.label);
    assert.deepEqual(result.rows, expectedRows, entry.label);
    assert.deepEqual(result.belt, portableBelt, entry.label);

    // Explicit origin, owner, folder, commit, and fingerprint checks.
    assert.equal(result.rows[0].provider, "example-org", entry.label);
    assert.equal(result.rows[0].path, "skills/site-check", entry.label);
    assert.equal(result.rows[0].commit, COMMIT_FIRST, entry.label);
    assert.equal(
      result.rows[1].address,
      "npm:@example-org/site-tools@1.2.3",
      entry.label,
    );
    assert.equal(result.rows[1].fingerprint, FP_LINKS, entry.label);
    assert.equal(
      result.rows[2].address,
      "npm:@example-org/site-tools@1.2.3",
      entry.label,
    );
    assert.equal(result.rows[2].fingerprint, FP_HEADERS, entry.label);
    assert.equal(
      result.rows[3].address,
      "https://tools.example.org/mcp",
      entry.label,
    );
    assert.equal(result.rows[3].fingerprint, FP_DOCS, entry.label);
    assert.equal(result.rows[4].provider, "other-owner", entry.label);
    assert.equal(result.rows[4].path, ".", entry.label);
    assert.equal(result.rows[4].commit, COMMIT_LAST, entry.label);

    // Preview must never attach trust, approval, or override fields.
    for (const key of [
      "trusted",
      "trust",
      "approved",
      "approvals",
      "overrides",
    ]) {
      assert.equal(Object.hasOwn(result, key), false, `${entry.label}: ${key}`);
    }

    // Source isolation: file never fetches, link never opens files.
    if (entry.transport === "file") {
      assert.equal(entry.harness.openCalls, 1, entry.label);
      assert.equal(entry.harness.fetchCalls, 0, entry.label);
    } else {
      assert.equal(entry.harness.openCalls, 0, entry.label);
      assert.equal(entry.harness.fetchCalls.length, 1, entry.label);
      assert.equal(
        entry.harness.fetchCalls[0].url,
        entry.source.url,
        entry.label,
      );
      assert.equal(
        entry.harness.fetchCalls[0].init?.redirect,
        "manual",
        entry.label,
      );
      assert.equal(
        entry.harness.fetchCalls[0].init?.credentials,
        "omit",
        entry.label,
      );
    }

    results.set(entry.label, result);
  }

  // All four cases yield identical review data while preserving each original document.
  const baselineReview = reviewDataOf(results.get("yaml-file"));
  for (const label of ["yaml-link", "json-file", "json-link"]) {
    assert.deepEqual(reviewDataOf(results.get(label)), baselineReview, label);
  }
  assert.notEqual(results.get("yaml-file").text, results.get("json-file").text);
  assert.notEqual(results.get("yaml-link").text, results.get("json-link").text);
});

test("removing a required field from the last item yields invalid with no partial review across all four cases", async () => {
  assert.notEqual(invalidBlockYaml, blockYaml);
  assert.notEqual(invalidCompactJson, compactJson);

  const cases = [
    {
      label: "invalid-yaml-file",
      source: { kind: "file", path: "/virtual/invalid-last.yaml" },
      harness: makeFileHarness(invalidBlockYaml),
      transport: "file",
    },
    {
      label: "invalid-yaml-link",
      source: {
        kind: "link",
        url: "https://belts.example.org/invalid-last.yaml",
      },
      harness: makeLinkHarness(
        invalidBlockYaml,
        "application/yaml; charset=utf-8",
      ),
      transport: "link",
    },
    {
      label: "invalid-json-file",
      source: { kind: "file", path: "/virtual/invalid-last.json" },
      harness: makeFileHarness(invalidCompactJson),
      transport: "file",
    },
    {
      label: "invalid-json-link",
      source: {
        kind: "link",
        url: "https://belts.example.org/invalid-last.json",
      },
      harness: makeLinkHarness(
        invalidCompactJson,
        "application/json; charset=utf-8",
      ),
      transport: "link",
    },
  ];

  for (const entry of cases) {
    const result = await previewImport(entry.source, entry.harness.deps);
    assert.equal(result.status, "invalid", entry.label);
    assert.ok(Array.isArray(result.problems), entry.label);
    assert.ok(result.problems.length > 0, entry.label);
    assert.ok(
      result.problems.some(
        (problem) =>
          problem.field.includes("items[3]") &&
          problem.field.includes("commit"),
      ),
      `${entry.label}: expected missing items[3].commit problem, got ${JSON.stringify(result.problems)}`,
    );
    assertNoPartialReview(result, entry.label);

    if (entry.transport === "file") {
      assert.equal(entry.harness.openCalls, 1, entry.label);
      assert.equal(entry.harness.fetchCalls, 0, entry.label);
    } else {
      assert.equal(entry.harness.openCalls, 0, entry.label);
      assert.equal(entry.harness.fetchCalls.length, 1, entry.label);
    }
  }
});
