import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reviewLibraryReplacement } from "../packages/core/src/library-replacement-review.ts";

const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const NOW = () => new Date("2026-01-01T00:00:00.000Z");

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function makeBelt({ version = "1.0.0", servers = [] } = {}) {
  const lines = [
    "format_version: 1",
    "name: origin-belt",
    `version: ${version}`,
    "items:",
  ];
  for (const server of servers) {
    lines.push("  - kind: tool", `    server: ${server.name}`);
    if (server.package !== undefined) {
      lines.push(`    package: ${server.package}`);
    }
    if (server.url !== undefined) {
      lines.push(`    url: ${server.url}`);
    }
    lines.push("    tools:");
    for (const tool of server.tools) {
      lines.push(
        `      - name: ${tool.name}`,
        `        fingerprint: ${tool.fingerprint}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

function makeEntry(text, origin = "saved", version = "1.0.0") {
  return {
    id: "entry-id",
    origin,
    storedAt: "2026-01-01T00:00:00.000Z",
    name: "origin-belt",
    version,
    text,
  };
}

test("same-version npm version change reports origin move with unchanged fingerprints", () => {
  const oldText = makeBelt({
    version: "1.0.0",
    servers: [
      {
        name: "build-server",
        package: "npm:@example/build-server@1.0.0",
        tools: [
          { name: "lint", fingerprint: FP_A },
          { name: "compile", fingerprint: FP_A },
        ],
      },
    ],
  });
  const nextText = makeBelt({
    version: "1.0.0",
    servers: [
      {
        name: "build-server",
        package: "npm:@example/build-server@1.0.1",
        tools: [
          { name: "compile", fingerprint: FP_A },
          { name: "lint", fingerprint: FP_A },
        ],
      },
    ],
  });

  const result = reviewLibraryReplacement(
    makeEntry(oldText, "imported"),
    nextText,
    "imported",
  );

  assert.equal(result.status, "preview");
  assert.equal(result.oldVersion, "1.0.0");
  assert.equal(result.proposedVersion, "1.0.0");
  assert.equal(result.formattingOnly, false);
  assert.deepEqual(result.changedTools, []);
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.changedServerOrigins, [
    {
      server: "build-server",
      from: { kind: "package", value: "npm:@example/build-server@1.0.0" },
      to: { kind: "package", value: "npm:@example/build-server@1.0.1" },
      tools: ["compile", "lint"],
    },
  ]);
});

test("package to URL switch lists only retained tools once per server and keeps added/removed separate", () => {
  const oldText = makeBelt({
    version: "1.0.0",
    servers: [
      {
        name: "docs-server",
        package: "npm:@example/docs@2.0.0",
        tools: [
          { name: "search", fingerprint: FP_A },
          { name: "old_tool", fingerprint: FP_A },
          { name: "read", fingerprint: FP_A },
        ],
      },
    ],
  });
  const nextText = makeBelt({
    version: "1.1.0",
    servers: [
      {
        name: "docs-server",
        url: "https://tools.example.com/mcp",
        tools: [
          { name: "read", fingerprint: FP_B },
          { name: "search", fingerprint: FP_A },
          { name: "new_tool", fingerprint: FP_B },
        ],
      },
    ],
  });

  const result = reviewLibraryReplacement(
    makeEntry(oldText, "imported"),
    nextText,
    "imported",
  );

  assert.equal(result.status, "preview");
  assert.equal(result.formattingOnly, false);
  assert.deepEqual(result.changedTools, [
    { server: "docs-server", name: "read", from: FP_A, to: FP_B },
  ]);
  assert.deepEqual(result.added, [
    {
      kind: "tool",
      server: "docs-server",
      name: "new_tool",
      fingerprint: FP_B,
    },
  ]);
  assert.deepEqual(result.removed, [
    {
      kind: "tool",
      server: "docs-server",
      name: "old_tool",
      fingerprint: FP_A,
    },
  ]);
  assert.deepEqual(result.changedServerOrigins, [
    {
      server: "docs-server",
      from: { kind: "package", value: "npm:@example/docs@2.0.0" },
      to: { kind: "url", value: "https://tools.example.com/mcp" },
      tools: ["read", "search"],
    },
  ]);
});

test("URL to package switch is reported accurately", () => {
  const oldText = makeBelt({
    servers: [
      {
        name: "api-server",
        url: "https://api.example.com/v1",
        tools: [{ name: "fetch", fingerprint: FP_A }],
      },
    ],
  });
  const nextText = makeBelt({
    servers: [
      {
        name: "api-server",
        package: "npm:@example/api@1.0.0",
        tools: [{ name: "fetch", fingerprint: FP_A }],
      },
    ],
  });

  const result = reviewLibraryReplacement(
    makeEntry(oldText, "saved"),
    nextText,
    "saved",
  );

  assert.equal(result.status, "preview");
  assert.deepEqual(result.changedServerOrigins, [
    {
      server: "api-server",
      from: { kind: "url", value: "https://api.example.com/v1" },
      to: { kind: "package", value: "npm:@example/api@1.0.0" },
      tools: ["fetch"],
    },
  ]);
});

test("saved belts report local-only transitions in both directions", () => {
  const localText = makeBelt({
    servers: [
      {
        name: "local-a",
        tools: [{ name: "ping", fingerprint: FP_A }],
      },
      {
        name: "local-b",
        package: "npm:@example/local-b@1.0.0",
        tools: [{ name: "run", fingerprint: FP_A }],
      },
      {
        name: "local-c",
        tools: [{ name: "stay", fingerprint: FP_A }],
      },
    ],
  });
  const movedText = makeBelt({
    servers: [
      {
        name: "local-a",
        url: "https://local-a.example.com/mcp",
        tools: [{ name: "ping", fingerprint: FP_A }],
      },
      {
        name: "local-b",
        tools: [{ name: "run", fingerprint: FP_A }],
      },
      {
        name: "local-c",
        tools: [{ name: "stay", fingerprint: FP_A }],
      },
    ],
  });

  const result = reviewLibraryReplacement(
    makeEntry(localText, "saved"),
    movedText,
    "saved",
  );

  assert.equal(result.status, "preview");
  assert.equal(result.formattingOnly, false);
  assert.deepEqual(result.changedTools, []);
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.changedServerOrigins, [
    {
      server: "local-a",
      from: { kind: "local-only" },
      to: { kind: "url", value: "https://local-a.example.com/mcp" },
      tools: ["ping"],
    },
    {
      server: "local-b",
      from: { kind: "package", value: "npm:@example/local-b@1.0.0" },
      to: { kind: "local-only" },
      tools: ["run"],
    },
  ]);
});

test("invalid portable proposal without server origin is rejected", () => {
  const storedText = makeBelt({
    servers: [
      {
        name: "portable-server",
        package: "npm:@example/portable@1.0.0",
        tools: [{ name: "check", fingerprint: FP_A }],
      },
    ],
  });
  const invalidProposal = makeBelt({
    servers: [
      {
        name: "portable-server",
        tools: [{ name: "check", fingerprint: FP_A }],
      },
    ],
  });

  const result = reviewLibraryReplacement(
    makeEntry(storedText, "imported"),
    invalidProposal,
    "imported",
  );

  assert.equal(result.status, "invalid");
  assert.equal(result.which, "proposed");
  assert.ok(result.problems.length > 0);
});

test("reordered keys and entries alone leave origin comparison empty", () => {
  const original = JSON.stringify({
    format_version: 1,
    name: "origin-belt",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "alpha",
        package: "npm:@example/alpha@1.0.0",
        tools: [
          { name: "one", fingerprint: FP_A },
          { name: "two", fingerprint: FP_B },
        ],
      },
      {
        kind: "tool",
        server: "beta",
        url: "https://beta.example.com/mcp",
        tools: [{ name: "run", fingerprint: FP_A }],
      },
    ],
  });
  const reordered = JSON.stringify({
    items: [
      {
        tools: [{ fingerprint: FP_A, name: "run" }],
        url: "https://beta.example.com/mcp",
        server: "beta",
        kind: "tool",
      },
      {
        tools: [
          { fingerprint: FP_B, name: "two" },
          { fingerprint: FP_A, name: "one" },
        ],
        package: "npm:@example/alpha@1.0.0",
        server: "alpha",
        kind: "tool",
      },
    ],
    version: "1.0.0",
    name: "origin-belt",
    format_version: 1,
  });

  const result = reviewLibraryReplacement(
    makeEntry(original, "imported"),
    reordered,
    "imported",
  );

  assert.equal(result.status, "preview");
  assert.equal(result.formattingOnly, true);
  assert.deepEqual(result.changedServerOrigins, []);
  assert.deepEqual(result.changedTools, []);
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.removed, []);
});

test("origin comparison still reports moves when all tools on a server are replaced", () => {
  const oldText = makeBelt({
    servers: [
      {
        name: "swap-server",
        package: "npm:@example/swap@1.0.0",
        tools: [{ name: "before", fingerprint: FP_A }],
      },
    ],
  });
  const nextText = makeBelt({
    servers: [
      {
        name: "swap-server",
        url: "https://swap.example.com/mcp",
        tools: [{ name: "after", fingerprint: FP_B }],
      },
    ],
  });

  const result = reviewLibraryReplacement(
    makeEntry(oldText, "imported"),
    nextText,
    "imported",
  );

  assert.equal(result.status, "preview");
  assert.deepEqual(result.added, [
    { kind: "tool", server: "swap-server", name: "after", fingerprint: FP_B },
  ]);
  assert.deepEqual(result.removed, [
    { kind: "tool", server: "swap-server", name: "before", fingerprint: FP_A },
  ]);
  assert.deepEqual(result.changedServerOrigins, [
    {
      server: "swap-server",
      from: { kind: "package", value: "npm:@example/swap@1.0.0" },
      to: { kind: "url", value: "https://swap.example.com/mcp" },
      tools: [],
    },
  ]);
});

test("preview preserves stored text and performs no writes", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-server-origin-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = openBeltLibrary({ root, read: readForLibrary, now: NOW });
  const storedText = makeBelt({
    servers: [
      {
        name: "build-server",
        package: "npm:@example/build-server@1.0.0",
        tools: [{ name: "compile", fingerprint: FP_A }],
      },
    ],
  });
  const stored = await library.put(storedText, "saved");
  assert.equal(stored.status, "stored");
  const entryPath = join(root, `${stored.entry.id}.json`);
  const beforeFiles = (await readdir(root)).sort();
  const beforeRaw = await readFile(entryPath, "utf8");
  const snapshot = structuredClone(stored.entry);

  const proposal = makeBelt({
    servers: [
      {
        name: "build-server",
        url: "https://build.example.com/mcp",
        tools: [{ name: "compile", fingerprint: FP_A }],
      },
    ],
  });
  const result = reviewLibraryReplacement(stored.entry, proposal, "saved");

  assert.equal(result.status, "preview");
  assert.equal(result.changedServerOrigins.length, 1);
  assert.deepEqual(stored.entry, snapshot);
  assert.equal(stored.entry.text, storedText);
  assert.deepEqual((await readdir(root)).sort(), beforeFiles);
  assert.equal(await readFile(entryPath, "utf8"), beforeRaw);
});
