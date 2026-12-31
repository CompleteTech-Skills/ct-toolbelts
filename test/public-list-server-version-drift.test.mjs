import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import {
  comparePublicListServerVersionDrift,
  formatPublicListServerVersionDrift,
} from "../packages/core/src/public-list-server-version-drift.ts";

const FP_A =
  "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const FP_B =
  "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const FP_C =
  "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
const FP_D =
  "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";

function toolItem({ server, pkg, url, tools }) {
  const originLine =
    pkg !== undefined ? `    package: ${pkg}` : `    url: ${url}`;
  const toolLines = tools
    .map(
      (tool) =>
        `      - name: ${tool.name}\n        fingerprint: ${tool.fingerprint}`,
    )
    .join("\n");
  return [
    "  - kind: tool",
    `    server: ${server}`,
    originLine,
    "    tools:",
    toolLines,
  ].join("\n");
}

function beltFile(name, items, { version = "1.0.0", comment = "" } = {}) {
  const header = comment ? `${comment}\n` : "";
  const text = [
    `${header}format_version: 1`,
    `name: ${name}`,
    `version: ${version}`,
    "description: Test belt for server origin drift.",
    "license: CC-BY-4.0",
    "items:",
    ...items,
    "",
  ].join("\n");
  return { name: `${name}.yaml`, text };
}

function buildOk(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

test("rejects failed or malformed buildBeltList results", () => {
  const ok = buildOk([
    beltFile("alpha", [
      toolItem({
        server: "docs",
        pkg: "npm:@org/docs@1.0.0",
        tools: [{ name: "search", fingerprint: FP_A }],
      }),
    ]),
  ]);
  const failed = buildBeltList([{ name: "bad.yaml", text: "not: [valid" }]);
  assert.equal(failed.ok, false);

  assert.throws(
    () => comparePublicListServerVersionDrift(failed, ok),
    TypeError,
  );
  assert.throws(
    () => comparePublicListServerVersionDrift(ok, failed),
    TypeError,
  );
  assert.throws(
    () =>
      comparePublicListServerVersionDrift(
        { ok: true, list: { list_version: 2, belts: [] }, text: "{}" },
        ok,
      ),
    TypeError,
  );
});

test("formatting-only rebuild and CRLF line endings report unchanged drift", () => {
  const base = buildOk([
    beltFile("alpha", [
      toolItem({
        server: "docs",
        pkg: "npm:@org/docs@1.0.0",
        tools: [{ name: "search", fingerprint: FP_A }],
      }),
    ]),
  ]);
  const reformattedFile = beltFile(
    "alpha",
    [
      toolItem({
        server: "docs",
        pkg: "npm:@org/docs@1.0.0",
        tools: [{ name: "search", fingerprint: FP_A }],
      }),
    ],
    { comment: "# formatting-only comment" },
  );
  const reformatted = buildOk([
    {
      name: reformattedFile.name,
      text: reformattedFile.text.replace(/\n/g, "\r\n"),
    },
  ]);

  const drift = comparePublicListServerVersionDrift(base, reformatted);
  assert.equal(drift.status, "unchanged");
  assert.deepEqual(drift.changes, []);
  assert.equal(drift.byServer.length, 0);
  assert.equal(
    formatPublicListServerVersionDrift(drift),
    "No tool server origin or fingerprint changes across belts.",
  );
});

test("reordered belts, server items, and tools report unchanged drift", () => {
  const alphaDocs = toolItem({
    server: "docs",
    pkg: "npm:@org/docs@1.0.0",
    tools: [
      { name: "read", fingerprint: FP_A },
      { name: "search", fingerprint: FP_B },
    ],
  });
  const alphaLint = toolItem({
    server: "lint",
    url: "https://lint.example/mcp",
    tools: [{ name: "check", fingerprint: FP_C }],
  });
  const betaDocs = toolItem({
    server: "docs",
    pkg: "npm:@org/docs@1.0.0",
    tools: [{ name: "search", fingerprint: FP_B }],
  });

  const before = buildOk([
    beltFile("alpha", [alphaDocs, alphaLint]),
    beltFile("beta", [betaDocs]),
  ]);
  const after = buildOk([
    beltFile("beta", [betaDocs]),
    beltFile("alpha", [
      alphaLint,
      toolItem({
        server: "docs",
        pkg: "npm:@org/docs@1.0.0",
        tools: [
          { name: "search", fingerprint: FP_B },
          { name: "read", fingerprint: FP_A },
        ],
      }),
    ]),
  ]);

  const drift = comparePublicListServerVersionDrift(before, after);
  assert.equal(drift.status, "unchanged");
  assert.deepEqual(drift.changes, []);
});

test("separates exact package version change with unchanged vs changed tool fingerprints", () => {
  const before = buildOk([
    beltFile("alpha", [
      toolItem({
        server: "docs",
        pkg: "npm:@org/docs@1.0.0",
        tools: [
          { name: "read", fingerprint: FP_A },
          { name: "search", fingerprint: FP_B },
        ],
      }),
    ]),
    beltFile("beta", [
      toolItem({
        server: "docs",
        pkg: "npm:@org/docs@1.0.0",
        tools: [
          { name: "read", fingerprint: FP_A },
          { name: "search", fingerprint: FP_B },
        ],
      }),
    ]),
  ]);
  const after = buildOk([
    beltFile("alpha", [
      toolItem({
        server: "docs",
        pkg: "npm:@org/docs@1.0.1",
        tools: [
          { name: "read", fingerprint: FP_A },
          { name: "search", fingerprint: FP_B },
        ],
      }),
    ]),
    beltFile("beta", [
      toolItem({
        server: "docs",
        pkg: "npm:@org/docs@1.1.0",
        tools: [
          { name: "read", fingerprint: FP_A },
          { name: "search", fingerprint: FP_C },
          { name: "summarize", fingerprint: FP_D },
        ],
      }),
    ]),
  ]);

  const drift = comparePublicListServerVersionDrift(before, after);
  assert.equal(drift.status, "changed");
  assert.equal(drift.packageVersionChanges.length, 2);
  assert.equal(drift.packageReplacements.length, 0);
  assert.equal(drift.addressChanges.length, 0);
  assert.equal(drift.addedServers.length, 0);
  assert.equal(drift.removedServers.length, 0);

  const alpha = drift.packageVersionChanges[0];
  assert.equal(alpha.file, "belts/alpha.yaml");
  assert.equal(alpha.fingerprintSummary, "unchanged");
  assert.deepEqual(alpha.affectedTools, ["read", "search"]);
  assert.deepEqual(
    alpha.tools.map((tool) => tool.status),
    ["unchanged", "unchanged"],
  );

  const beta = drift.packageVersionChanges[1];
  assert.equal(beta.file, "belts/beta.yaml");
  assert.equal(beta.fingerprintSummary, "changed");
  assert.deepEqual(beta.affectedTools, ["read", "search", "summarize"]);
  assert.deepEqual(
    beta.tools.map((tool) => [tool.name, tool.status]),
    [
      ["read", "unchanged"],
      ["search", "changed"],
      ["summarize", "added"],
    ],
  );

  // Shows all affected belt files without merging into a global server identity.
  assert.deepEqual(drift.byServer, [
    {
      server: "docs",
      affectedFiles: ["belts/alpha.yaml", "belts/beta.yaml"],
      changeCount: 2,
    },
  ]);

  const text = formatPublicListServerVersionDrift(drift);
  assert.match(text, /belts\/alpha\.yaml/);
  assert.match(text, /belts\/beta\.yaml/);
  assert.match(text, /no global identity assumed/);
});

test("classifies npm package scope changes and scheme changes as package replacements", () => {
  const before = buildOk([
    beltFile("alpha", [
      toolItem({
        server: "docs",
        pkg: "npm:@org-a/docs@1.2.3",
        tools: [{ name: "search", fingerprint: FP_A }],
      }),
      toolItem({
        server: "runner",
        pkg: "npm:runner@2.0.0",
        tools: [{ name: "run", fingerprint: FP_B }],
      }),
    ]),
  ]);
  const after = buildOk([
    beltFile("alpha", [
      toolItem({
        server: "docs",
        pkg: "npm:@org-b/docs@1.2.3",
        tools: [{ name: "search", fingerprint: FP_A }],
      }),
      toolItem({
        server: "runner",
        pkg: "oci:ghcr.io/example/runner@2.0.0",
        tools: [{ name: "run", fingerprint: FP_B }],
      }),
    ]),
  ]);

  const drift = comparePublicListServerVersionDrift(before, after);
  assert.equal(drift.packageVersionChanges.length, 0);
  assert.equal(drift.packageReplacements.length, 2);

  const docs = drift.packageReplacements.find((c) => c.server === "docs");
  assert.ok(docs);
  assert.equal(docs.previousOrigin?.kind, "package");
  assert.equal(docs.currentOrigin?.kind, "package");
  assert.equal(docs.previousOrigin.scope, "@org-a");
  assert.equal(docs.currentOrigin.scope, "@org-b");
  assert.equal(docs.fingerprintSummary, "unchanged");

  const runner = drift.packageReplacements.find((c) => c.server === "runner");
  assert.ok(runner);
  assert.equal(runner.previousOrigin?.kind, "package");
  assert.equal(runner.currentOrigin?.kind, "package");
  assert.equal(runner.previousOrigin.scheme, "npm");
  assert.equal(runner.currentOrigin.scheme, "oci");

  const text = formatPublicListServerVersionDrift(drift);
  assert.match(text, /scope @org-a -> @org-b/);
});

test("reports identical tool fingerprint pins with a changed address", () => {
  const before = buildOk([
    beltFile("alpha", [
      toolItem({
        server: "docs",
        url: "https://old.example/mcp",
        tools: [{ name: "search", fingerprint: FP_A }],
      }),
    ]),
  ]);
  const after = buildOk([
    beltFile("alpha", [
      toolItem({
        server: "docs",
        url: "https://new.example/mcp",
        tools: [{ name: "search", fingerprint: FP_A }],
      }),
    ]),
  ]);

  const drift = comparePublicListServerVersionDrift(before, after);
  assert.equal(drift.status, "changed");
  assert.equal(drift.addressChanges.length, 1);
  assert.equal(drift.packageVersionChanges.length, 0);
  assert.equal(drift.packageReplacements.length, 0);

  const change = drift.addressChanges[0];
  assert.equal(change.kind, "address-changed");
  assert.equal(change.fingerprintSummary, "unchanged");
  assert.deepEqual(change.affectedTools, ["search"]);
  assert.equal(change.previousOrigin?.raw, "https://old.example/mcp");
  assert.equal(change.currentOrigin?.raw, "https://new.example/mcp");
});

test("handles repeated server names across belts and inside a single synthetic belt without overwriting", () => {
  const repeatedInOneBelt = buildBeltList([
    beltFile("alpha", [
      toolItem({
        server: "docs",
        pkg: "npm:@org-a/docs@1.0.0",
        tools: [{ name: "search", fingerprint: FP_A }],
      }),
      toolItem({
        server: "docs",
        pkg: "npm:@org-b/docs@2.0.0",
        tools: [{ name: "fetch", fingerprint: FP_B }],
      }),
    ]),
  ]);
  assert.equal(repeatedInOneBelt.ok, false);
  assert.match(
    repeatedInOneBelt.problems[0].message,
    /Server name is repeated/,
  );

  // Direct list comparison still handles repeated server names inside one belt without overwriting.
  const before = {
    ok: true,
    text: "{}",
    list: {
      list_version: 1,
      belts: [
        {
          file: "belts/alpha.yaml",
          sha256: "a".repeat(64),
          belt: {
            format_version: 1,
            name: "alpha",
            version: "1.0.0",
            items: [
              {
                kind: "tool",
                server: "docs",
                package: "npm:@org-a/docs@1.0.0",
                tools: [{ name: "search", fingerprint: FP_A }],
              },
              {
                kind: "tool",
                server: "docs",
                package: "npm:@org-b/docs@2.0.0",
                tools: [{ name: "fetch", fingerprint: FP_B }],
              },
            ],
          },
        },
      ],
    },
  };
  const after = {
    ok: true,
    text: "{}",
    list: {
      list_version: 1,
      belts: [
        {
          file: "belts/alpha.yaml",
          sha256: "b".repeat(64),
          belt: {
            format_version: 1,
            name: "alpha",
            version: "1.0.0",
            items: [
              {
                kind: "tool",
                server: "docs",
                package: "npm:@org-b/docs@2.0.0",
                tools: [{ name: "fetch", fingerprint: FP_B }],
              },
              {
                kind: "tool",
                server: "docs",
                package: "npm:@org-a/docs@1.2.0",
                tools: [{ name: "search", fingerprint: FP_A }],
              },
              {
                kind: "tool",
                server: "docs",
                url: "https://mirror.example/mcp",
                tools: [{ name: "status", fingerprint: FP_C }],
              },
            ],
          },
        },
      ],
    },
  };

  const drift = comparePublicListServerVersionDrift(before, after);
  assert.equal(drift.packageVersionChanges.length, 1);
  assert.equal(drift.addedServers.length, 1);
  assert.equal(drift.removedServers.length, 0);
  assert.equal(
    drift.packageVersionChanges[0].previousOrigin?.raw,
    "npm:@org-a/docs@1.0.0",
  );
  assert.equal(
    drift.packageVersionChanges[0].currentOrigin?.raw,
    "npm:@org-a/docs@1.2.0",
  );
  assert.equal(
    drift.addedServers[0].currentOrigin?.raw,
    "https://mirror.example/mcp",
  );
  assert.deepEqual(drift.addedServers[0].affectedTools, ["status"]);
});

test("separates added/removed servers and tool-only changes without global merging", () => {
  const before = buildOk([
    beltFile("alpha", [
      toolItem({
        server: "shared",
        pkg: "npm:@org/shared@1.0.0",
        tools: [{ name: "ping", fingerprint: FP_A }],
      }),
      toolItem({
        server: "legacy",
        pkg: "npm:@org/legacy@0.9.0",
        tools: [{ name: "export", fingerprint: FP_B }],
      }),
    ]),
    beltFile("beta", [
      toolItem({
        server: "shared",
        pkg: "npm:@other/shared@3.0.0",
        tools: [{ name: "ping", fingerprint: FP_C }],
      }),
    ]),
  ]);
  const after = buildOk([
    beltFile("alpha", [
      toolItem({
        server: "shared",
        pkg: "npm:@org/shared@1.0.0",
        tools: [{ name: "ping", fingerprint: FP_D }],
      }),
    ]),
    beltFile("beta", [
      toolItem({
        server: "shared",
        pkg: "npm:@other/shared@3.0.0",
        tools: [{ name: "ping", fingerprint: FP_C }],
      }),
      toolItem({
        server: "fresh",
        url: "https://fresh.example/mcp",
        tools: [{ name: "hello", fingerprint: FP_A }],
      }),
    ]),
  ]);

  const drift = comparePublicListServerVersionDrift(before, after);
  assert.equal(drift.toolOnlyChanges.length, 1);
  assert.equal(drift.toolOnlyChanges[0].file, "belts/alpha.yaml");
  assert.equal(drift.toolOnlyChanges[0].fingerprintSummary, "changed");
  assert.equal(drift.removedServers.length, 1);
  assert.equal(drift.removedServers[0].server, "legacy");
  assert.equal(drift.removedServers[0].fingerprintSummary, "removed");
  assert.equal(drift.addedServers.length, 1);
  assert.equal(drift.addedServers[0].server, "fresh");
  assert.equal(drift.addedServers[0].fingerprintSummary, "added");

  // beta's unchanged "shared" server does not appear in affectedFiles.
  assert.deepEqual(drift.byServer, [
    { server: "fresh", affectedFiles: ["belts/beta.yaml"], changeCount: 1 },
    { server: "legacy", affectedFiles: ["belts/alpha.yaml"], changeCount: 1 },
    { server: "shared", affectedFiles: ["belts/alpha.yaml"], changeCount: 1 },
  ]);
});
