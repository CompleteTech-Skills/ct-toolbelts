import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareSameLabelLibraryCopiesForPicker } from "../packages/picker/src/library-same-label-copy-picker.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;
const SAME_TIME = "2026-06-01T12:00:00.000Z";

function beltId(origin, name) {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeBelt({ name = "shared-belt", version = "1.2.3", servers = [] }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "items:",
    ...servers.flatMap((server) => [
      "  - kind: tool",
      `    server: ${server.server}`,
      `    package: ${server.package}`,
      "    tools:",
      ...server.tools.flatMap((tool) => [
        `      - name: ${tool.name}`,
        `        fingerprint: ${tool.fingerprint}`,
      ]),
    ]),
  ];
  return `${lines.join("\n")}\n`;
}

async function createTempLibrary(t, nowIso = SAME_TIME) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "same-label-copy-picker-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date(nowIso),
  });
  return { root, library };
}

async function snapshotDir(root) {
  const names = (await readdir(root)).sort();
  const entries = [];
  for (const name of names) {
    entries.push([name, await readFile(join(root, name), "utf8")]);
  }
  return entries;
}

function extractRows(html) {
  return [...html.matchAll(/<tr>(.*?)<\/tr>/g)].map((match) =>
    [...match[1].matchAll(/<(?:td|th)[^>]*>(.*?)<\/(?:td|th)>/g)].map((cell) =>
      cell[1].replace(/<[^>]+>/g, ""),
    ),
  );
}

test("distinguishes shared tool names across two servers with identical label, version, and timestamp", async (t) => {
  const { root, library } = await createTempLibrary(t);
  const name = "shared-belt";
  const savedText = makeBelt({
    name,
    version: "1.2.3",
    servers: [
      {
        server: "alpha-tools",
        package: "npm:@example/alpha@1.0.0",
        tools: [{ name: "inspect", fingerprint: FP_A }],
      },
      {
        server: "beta-tools",
        package: "npm:@example/beta@1.0.0",
        tools: [{ name: "inspect", fingerprint: FP_A }],
      },
    ],
  });
  const importedText = makeBelt({
    name,
    version: "1.2.3",
    servers: [
      {
        server: "alpha-tools",
        package: "npm:@example/alpha@1.0.0",
        tools: [{ name: "inspect", fingerprint: FP_A }],
      },
      {
        server: "beta-tools",
        package: "npm:@example/beta@1.0.0",
        tools: [
          { name: "inspect", fingerprint: FP_B },
          { name: "export", fingerprint: FP_C },
        ],
      },
    ],
  });

  await library.put(savedText, "saved");
  await library.put(importedText, "imported");
  const before = await snapshotDir(root);

  const readOnlyHandle = {
    get: (id) => library.get(id),
    listDetailed: () => library.listDetailed(),
  };
  const result = await compareSameLabelLibraryCopiesForPicker(
    readOnlyHandle,
    name,
  );
  const after = await snapshotDir(root);
  assert.deepEqual(after, before);

  assert.equal(result.sameLabelAndVersion, true);
  assert.equal(result.sameTimestamp, true);
  assert.equal(result.hasServerDifferences, true);

  const savedId = beltId("saved", name);
  const importedId = beltId("imported", name);
  const html = renderNodes([result.element]);
  const rows = extractRows(html);

  assert.deepEqual(rows[1], [
    "saved",
    savedId,
    "present",
    name,
    "1.2.3",
    SAME_TIME,
  ]);
  assert.deepEqual(rows[2], [
    "imported",
    importedId,
    "present",
    name,
    "1.2.3",
    SAME_TIME,
  ]);
  assert.match(html, /Use origin and ID to tell them apart/);

  const alphaSection = html.match(
    /<section aria-label="Server alpha-tools">.*?<\/section>/,
  )?.[0];
  const betaSection = html.match(
    /<section aria-label="Server beta-tools">.*?<\/section>/,
  )?.[0];
  assert.ok(alphaSection);
  assert.ok(betaSection);

  assert.deepEqual(extractRows(alphaSection).slice(1), [
    ["Unchanged", "inspect", FP_A, FP_A],
  ]);
  assert.deepEqual(extractRows(betaSection).slice(1), [
    ["Added", "export", "Not present", FP_C],
    ["Changed fingerprint", "inspect", FP_A, FP_B],
  ]);
});

test("reordered equivalent tool groups report unchanged membership and keep origin and ID visible", async (t) => {
  const { root, library } = await createTempLibrary(t);
  const name = "shared-belt";
  const savedText = makeBelt({
    name,
    version: "1.2.3",
    servers: [
      {
        server: "alpha-tools",
        package: "npm:@example/alpha@1.0.0",
        tools: [
          { name: "first", fingerprint: FP_A },
          { name: "second", fingerprint: FP_B },
        ],
      },
      {
        server: "beta-tools",
        package: "npm:@example/beta@1.0.0",
        tools: [{ name: "verify", fingerprint: FP_C }],
      },
    ],
  });
  const importedText = makeBelt({
    name,
    version: "1.2.3",
    servers: [
      {
        server: "beta-tools",
        package: "npm:@example/beta@1.0.0",
        tools: [{ name: "verify", fingerprint: FP_C }],
      },
      {
        server: "alpha-tools",
        package: "npm:@example/alpha@1.0.0",
        tools: [
          { name: "second", fingerprint: FP_B },
          { name: "first", fingerprint: FP_A },
        ],
      },
    ],
  });

  await library.put(savedText, "saved");
  await library.put(importedText, "imported");
  const before = await snapshotDir(root);

  const result = await compareSameLabelLibraryCopiesForPicker(library, name);
  const after = await snapshotDir(root);
  assert.deepEqual(after, before);

  assert.equal(result.sameLabelAndVersion, true);
  assert.equal(result.sameTimestamp, true);
  assert.equal(result.hasServerDifferences, false);

  const alpha = result.servers.find((s) => s.server === "alpha-tools");
  const beta = result.servers.find((s) => s.server === "beta-tools");
  assert.ok(alpha && beta);
  assert.equal(alpha.orderChanged, true);
  assert.equal(beta.orderChanged, false);
  assert.equal(alpha.addedInImported.length, 0);
  assert.equal(alpha.removedFromImported.length, 0);
  assert.equal(alpha.changedFingerprints.length, 0);
  assert.equal(alpha.unchangedTools.length, 2);

  const html = renderNodes([result.element]);
  assert.match(
    html,
    /Tool order differs between saved and imported copies, but reordered matching tools remain unchanged\./,
  );
  assert.match(html, new RegExp(beltId("saved", name)));
  assert.match(html, new RegExp(beltId("imported", name)));
  const alphaSection = html.match(
    /<section aria-label="Server alpha-tools">.*?<\/section>/,
  )?.[0];
  assert.ok(alphaSection);
  assert.deepEqual(extractRows(alphaSection).slice(1), [
    ["Unchanged", "first", FP_A, FP_A],
    ["Unchanged", "second", FP_B, FP_B],
  ]);
});

test("detects a difference on the last tool of a server group", async (t) => {
  const { root, library } = await createTempLibrary(t);
  const name = "shared-belt";
  const savedText = makeBelt({
    name,
    version: "1.2.3",
    servers: [
      {
        server: "build-tools",
        package: "npm:@example/build@1.0.0",
        tools: [
          { name: "alpha", fingerprint: FP_A },
          { name: "beta", fingerprint: FP_A },
          { name: "gamma", fingerprint: FP_A },
          { name: "zeta", fingerprint: FP_A },
        ],
      },
    ],
  });
  const importedText = makeBelt({
    name,
    version: "1.2.3",
    servers: [
      {
        server: "build-tools",
        package: "npm:@example/build@1.0.0",
        tools: [
          { name: "alpha", fingerprint: FP_A },
          { name: "beta", fingerprint: FP_A },
          { name: "gamma", fingerprint: FP_A },
          { name: "zeta", fingerprint: FP_B },
        ],
      },
    ],
  });

  await library.put(savedText, "saved");
  await library.put(importedText, "imported");
  const before = await snapshotDir(root);

  const result = await compareSameLabelLibraryCopiesForPicker(library, name);
  assert.deepEqual(await snapshotDir(root), before);

  assert.equal(result.hasServerDifferences, true);
  const html = renderNodes([result.element]);
  const buildSection = html.match(
    /<section aria-label="Server build-tools">.*?<\/section>/,
  )?.[0];
  assert.ok(buildSection);
  assert.match(
    buildSection,
    /Added: 0, Removed: 0, Changed fingerprints: 1, Unchanged: 3\./,
  );
  assert.deepEqual(extractRows(buildSection).slice(1), [
    ["Changed fingerprint", "zeta", FP_A, FP_B],
    ["Unchanged", "alpha", FP_A, FP_A],
    ["Unchanged", "beta", FP_A, FP_A],
    ["Unchanged", "gamma", FP_A, FP_A],
  ]);
});

test("reports an unreadable copy when it becomes corrupt before comparison without writing", async (t) => {
  const { root, library } = await createTempLibrary(t);
  const name = "shared-belt";
  const server = {
    server: "build-tools",
    package: "npm:@example/build@1.0.0",
    tools: [{ name: "compile", fingerprint: FP_A }],
  };

  await library.put(makeBelt({ name, servers: [server] }), "saved");
  await library.put(
    makeBelt({
      name,
      servers: [
        {
          ...server,
          tools: [{ name: "compile", fingerprint: FP_B }],
        },
      ],
    }),
    "imported",
  );

  const first = await compareSameLabelLibraryCopiesForPicker(library, name);
  assert.equal(first.hasServerDifferences, true);

  const importedId = beltId("imported", name);
  const savedId = beltId("saved", name);
  await writeFile(join(root, `${importedId}.json`), "{not-valid-json", "utf8");
  const before = await snapshotDir(root);

  const second = await compareSameLabelLibraryCopiesForPicker(library, name);
  assert.deepEqual(await snapshotDir(root), before);

  assert.equal(second.comparison.status, "incomplete");
  assert.equal(second.copies[0].status, "present");
  assert.equal(second.copies[1].status, "unreadable");
  assert.equal(second.copies[1].reason, "corrupt-record");
  assert.equal(second.servers.length, 0);

  const html = renderNodes([second.element]);
  const rows = extractRows(html);
  assert.deepEqual(rows[1], [
    "saved",
    savedId,
    "present",
    name,
    "1.2.3",
    SAME_TIME,
  ]);
  assert.deepEqual(rows[2], [
    "imported",
    importedId,
    "unreadable (corrupt-record)",
    "Unavailable",
    "Unavailable",
    "Unavailable",
  ]);
  assert.match(
    html,
    /Cannot compare tool groups until both copies are readable/,
  );
  assert.doesNotMatch(html, /Server build-tools/);
  assert.doesNotMatch(html, /Changed fingerprint/);
});

test("reports a read failure when a copy throws during read", async () => {
  const name = "shared-belt";
  const savedId = beltId("saved", name);
  const importedId = beltId("imported", name);
  const handle = {
    async get(id) {
      if (id === savedId) {
        return {
          id: savedId,
          origin: "saved",
          storedAt: SAME_TIME,
          name,
          version: "1.2.3",
          text: makeBelt({
            name,
            servers: [
              {
                server: "build-tools",
                package: "npm:@example/build@1.0.0",
                tools: [{ name: "compile", fingerprint: FP_A }],
              },
            ],
          }),
        };
      }
      throw new Error("disk error");
    },
  };

  const result = await compareSameLabelLibraryCopiesForPicker(handle, name);
  assert.equal(result.comparison.status, "incomplete");
  assert.equal(result.copies[0].status, "present");
  assert.equal(result.copies[1].status, "unreadable");
  assert.equal(result.copies[1].reason, "read-failed");

  const html = renderNodes([result.element]);
  assert.match(html, new RegExp(savedId));
  assert.match(html, new RegExp(importedId));
  assert.match(html, /unreadable \(read-failed\)/);
  assert.doesNotMatch(html, /Server build-tools/);
});
