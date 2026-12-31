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
import { compareLibraryOriginCopies } from "../packages/core/src/library-origin-copy-comparison.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FIXED_TIME = "2026-01-01T00:00:00.000Z";
const LATER_TIME = "2026-01-02T00:00:00.000Z";

function beltId(origin, name) {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeBelt({
  name = "shared-belt",
  version = "1.0.0",
  description,
  comment,
  skills = [],
  tools = [],
  order,
  crlf = false,
} = {}) {
  const lines = [];
  if (comment) lines.push(`# ${comment}`);
  lines.push("format_version: 1", `name: ${name}`, `version: ${version}`);
  if (description !== undefined) lines.push(`description: ${description}`);
  lines.push("items:");

  const skillBlocks = skills.map((skill) => [
    "  - kind: skill",
    `    name: ${skill.name}`,
    `    repo: ${skill.repo}`,
    `    path: ${skill.path}`,
    `    commit: ${skill.commit}`,
  ]);
  const toolBlocks = tools.map((server) => [
    "  - kind: tool",
    `    server: ${server.server}`,
    `    package: ${server.package}`,
    "    tools:",
    ...server.tools.flatMap((tool) => [
      `      - name: ${tool.name}`,
      `        fingerprint: ${tool.fingerprint}`,
    ]),
  ]);

  const ordered = order ?? [
    ...skillBlocks.map((_, index) => ["skill", index]),
    ...toolBlocks.map((_, index) => ["tool", index]),
  ];
  for (const [kind, index] of ordered) {
    lines.push(...(kind === "skill" ? skillBlocks[index] : toolBlocks[index]));
  }
  const eol = crlf ? "\r\n" : "\n";
  return `${lines.join(eol)}${eol}`;
}

function baseItems() {
  return {
    skills: [
      {
        name: "lint-skill",
        repo: "github.com/example/skills",
        path: "skills/lint",
        commit: COMMIT_A,
      },
    ],
    tools: [
      {
        server: "build-tools",
        package: "npm:@example/build-tools@1.0.0",
        tools: [
          { name: "compile", fingerprint: FP_A },
          { name: "check", fingerprint: FP_A },
        ],
      },
    ],
  };
}

async function createTempLibrary(t, nowIso = FIXED_TIME) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "origin-copy-compare-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  let current = new Date(nowIso);
  const library = openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => current,
  });
  return {
    root,
    library,
    setNow(iso) {
      current = new Date(iso);
    },
  };
}

test("reports exact text match and preserves entry IDs and origins", async (t) => {
  const { library } = await createTempLibrary(t);
  const text = makeBelt(baseItems());
  const saved = await library.put(text, "saved");
  const imported = await library.put(text, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");

  const result = await compareLibraryOriginCopies(library, "shared-belt");
  assert.equal(result.status, "exact-match");
  assert.equal(result.sameText, true);
  assert.equal(result.sameVersion, true);
  assert.equal(result.formattingOnly, false);
  assert.deepEqual(result.differences, []);
  assert.equal(result.saved.status, "present");
  assert.equal(result.imported.status, "present");
  assert.equal(result.saved.id, saved.entry.id);
  assert.equal(result.saved.origin, "saved");
  assert.equal(result.imported.id, imported.entry.id);
  assert.equal(result.imported.origin, "imported");
  assert.notEqual(result.saved.id, result.imported.id);
});

test("treats comments and CRLF differences with equal versions as formatting-only", async (t) => {
  const { library } = await createTempLibrary(t);
  const savedText = makeBelt(baseItems());
  const importedText = makeBelt({
    ...baseItems(),
    comment: "Imported with notes",
    crlf: true,
  });
  assert.notEqual(savedText, importedText);
  await library.put(savedText, "saved");
  await library.put(importedText, "imported");

  const result = await compareLibraryOriginCopies(library, "shared-belt");
  assert.equal(result.status, "formatting-only");
  assert.equal(result.sameText, false);
  assert.equal(result.sameVersion, true);
  assert.equal(result.formattingOnly, true);
  assert.deepEqual(result.differences, []);
  assert.match(result.summary, /formatting or comments/i);
});

test("reports changed version pins and description even when belt versions agree", async (t) => {
  const { library } = await createTempLibrary(t);
  const savedItems = baseItems();
  const importedItems = {
    skills: [
      {
        ...savedItems.skills[0],
        commit: COMMIT_B,
      },
    ],
    tools: [
      {
        ...savedItems.tools[0],
        package: "npm:@example/build-tools@1.0.1",
        tools: [
          { name: "compile", fingerprint: FP_B },
          { name: "check", fingerprint: FP_A },
        ],
      },
    ],
  };
  await library.put(
    makeBelt({ ...savedItems, version: "1.0.0", description: "Saved copy" }),
    "saved",
  );
  await library.put(
    makeBelt({
      ...importedItems,
      version: "1.0.0",
      description: "Imported copy",
    }),
    "imported",
  );

  const result = await compareLibraryOriginCopies(library, "shared-belt");
  assert.equal(result.status, "different");
  assert.equal(result.sameText, false);
  assert.equal(result.sameVersion, true);
  assert.equal(result.formattingOnly, false);

  const byField = new Map(result.differences.map((d) => [d.field, d]));
  assert.equal(byField.get("description")?.kind, "field-changed");
  assert.equal(
    byField.get(
      'items[["skill","github.com/example/skills","skills/lint"]].commit',
    )?.kind,
    "version-pin-changed",
  );
  assert.equal(
    byField.get('items[["tool","build-tools"]].package')?.kind,
    "version-pin-changed",
  );
  assert.equal(
    byField.get('items[["tool","build-tools"]].tools["compile"].fingerprint')
      ?.kind,
    "version-pin-changed",
  );
  assert.match(result.summary, /version 1\.0\.0/);
});

test("reports reordered items and reordered tools as differences when versions agree", async (t) => {
  const { library } = await createTempLibrary(t);
  const savedItems = baseItems();
  const reorderedTools = {
    skills: savedItems.skills,
    tools: [
      {
        ...savedItems.tools[0],
        tools: [
          { name: "check", fingerprint: FP_A },
          { name: "compile", fingerprint: FP_A },
        ],
      },
    ],
  };
  await library.put(
    makeBelt({
      ...savedItems,
      order: [
        ["skill", 0],
        ["tool", 0],
      ],
    }),
    "saved",
  );
  await library.put(
    makeBelt({
      ...reorderedTools,
      order: [
        ["tool", 0],
        ["skill", 0],
      ],
    }),
    "imported",
  );

  const result = await compareLibraryOriginCopies(library, "shared-belt");
  assert.equal(result.status, "different");
  assert.equal(result.sameVersion, true);
  assert.equal(result.formattingOnly, false);

  const itemOrder = result.differences.find((d) => d.field === "items");
  assert.ok(itemOrder);
  assert.equal(itemOrder.kind, "order-changed");

  const toolOrder = result.differences.find(
    (d) => d.field === 'items[["tool","build-tools"]].tools',
  );
  assert.ok(toolOrder);
  assert.equal(toolOrder.kind, "order-changed");
  assert.deepEqual(toolOrder.saved, ["compile", "check"]);
  assert.deepEqual(toolOrder.imported, ["check", "compile"]);
});

test("keeps missing, unreadable, and empty copies distinct", async (t) => {
  const { root, library } = await createTempLibrary(t);
  await library.put(makeBelt(baseItems()), "saved");

  // 1. Imported is missing.
  const missingResult = await compareLibraryOriginCopies(
    library,
    "shared-belt",
  );
  assert.equal(missingResult.status, "incomplete");
  assert.equal(missingResult.saved.status, "present");
  assert.equal(missingResult.imported.status, "missing");
  assert.equal(missingResult.imported.id, beltId("imported", "shared-belt"));
  assert.equal(missingResult.imported.origin, "imported");

  // 2. Imported is corrupt JSON on disk (unreadable).
  const importedPath = join(root, `${beltId("imported", "shared-belt")}.json`);
  await writeFile(importedPath, "{not-json", "utf8");
  const corruptResult = await compareLibraryOriginCopies(
    library,
    "shared-belt",
  );
  assert.equal(corruptResult.status, "incomplete");
  assert.equal(corruptResult.imported.status, "unreadable");
  assert.equal(corruptResult.imported.reason, "corrupt-record");

  // 3. Imported has invalid belt content (unreadable with problems).
  await writeFile(
    importedPath,
    JSON.stringify({
      format: 1,
      origin: "imported",
      storedAt: FIXED_TIME,
      text: "format_version: 1\nname: shared-belt\n",
    }),
    "utf8",
  );
  const invalidResult = await compareLibraryOriginCopies(
    library,
    "shared-belt",
  );
  assert.equal(invalidResult.status, "incomplete");
  assert.equal(invalidResult.imported.status, "unreadable");
  assert.equal(invalidResult.imported.reason, "invalid-belt");
  assert.ok((invalidResult.imported.problems ?? []).length > 0);

  // 4. Imported has empty belt text on disk (distinct from missing and unreadable).
  await writeFile(
    importedPath,
    JSON.stringify({
      format: 1,
      origin: "imported",
      storedAt: FIXED_TIME,
      text: "   \n",
    }),
    "utf8",
  );
  const emptyDiskResult = await compareLibraryOriginCopies(
    library,
    "shared-belt",
  );
  assert.equal(emptyDiskResult.status, "incomplete");
  assert.equal(emptyDiskResult.imported.status, "empty");
  assert.equal(emptyDiskResult.imported.reason, "empty-text");

  // 5. Injected handle returning empty text or throwing read error.
  const emptyId = beltId("imported", "shared-belt");
  const emptyHandle = {
    async get(id) {
      if (id === emptyId) {
        return {
          id,
          origin: "imported",
          storedAt: FIXED_TIME,
          name: "shared-belt",
          version: "1.0.0",
          text: "",
        };
      }
      throw new Error("disk offline");
    },
  };
  const injectedResult = await compareLibraryOriginCopies(
    emptyHandle,
    "shared-belt",
  );
  assert.equal(injectedResult.status, "incomplete");
  assert.equal(injectedResult.saved.status, "unreadable");
  assert.equal(injectedResult.saved.reason, "read-failed");
  assert.equal(injectedResult.imported.status, "empty");
  assert.equal(injectedResult.imported.reason, "empty-text");
});

test("reflects replacing only one copy between comparisons and stays read-only", async (t) => {
  const { root, library, setNow } = await createTempLibrary(t);
  const original = makeBelt(baseItems());
  const savedPut = await library.put(original, "saved");
  const importedPut = await library.put(original, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");

  const beforeFiles = (await readdir(root)).sort();
  const savedPath = join(root, `${savedPut.entry.id}.json`);
  const beforeSavedRaw = await readFile(savedPath, "utf8");

  const first = await compareLibraryOriginCopies(library, "shared-belt");
  assert.equal(first.status, "exact-match");
  assert.deepEqual((await readdir(root)).sort(), beforeFiles);
  assert.equal(await readFile(savedPath, "utf8"), beforeSavedRaw);

  // Replace only the imported copy with a changed commit pin (same belt version).
  setNow(LATER_TIME);
  const updatedItems = {
    ...baseItems(),
    skills: [{ ...baseItems().skills[0], commit: COMMIT_B }],
  };
  const replaced = await library.put(makeBelt(updatedItems), "imported", {
    replace: true,
  });
  assert.equal(replaced.status, "stored");

  const second = await compareLibraryOriginCopies(library, "shared-belt");
  assert.equal(second.status, "different");
  assert.equal(second.sameVersion, true);
  assert.equal(second.saved.status, "present");
  assert.equal(second.imported.status, "present");
  assert.equal(second.saved.storedAt, FIXED_TIME);
  assert.equal(second.imported.storedAt, LATER_TIME);
  assert.equal(second.saved.id, savedPut.entry.id);
  assert.equal(second.imported.id, importedPut.entry.id);
  assert.equal(second.differences.length, 1);
  assert.equal(second.differences[0]?.kind, "version-pin-changed");
  assert.equal(await readFile(savedPath, "utf8"), beforeSavedRaw);
});

test("rejects blank belt names", async (t) => {
  const { library } = await createTempLibrary(t);
  await assert.rejects(() => compareLibraryOriginCopies(library, "   "), {
    message: /non-empty/,
  });
});
