import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { resolveBeltMatch } from "../packages/core/src/belt-result-resolution.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";

const SAVED_COMMIT = "111111111111111111111111111111111111111a";
const IMPORTED_COMMIT = "222222222222222222222222222222222222222b";
const REVISED_COMMIT = "333333333333333333333333333333333333333c";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const NOW = new Date("2026-12-30T12:00:00.000Z");

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeLibrary(root) {
  return openBeltLibrary({
    root,
    now: () => NOW,
    read: readForLibrary,
  });
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "belt-portable-discovery-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function beltText({ version, commit, packageName, packageVersion }) {
  const serverOrigin = packageName
    ? `    package: npm:@example-org/${packageName}@${packageVersion}`
    : undefined;
  return [
    "format_version: 1",
    "name: shared-check",
    `version: ${version}`,
    "description: Check a website before release.",
    "tasks:",
    "  - check a website",
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/site-skills",
    "    path: skills/site-check",
    `    commit: ${commit}`,
    "  - kind: tool",
    "    server: shared-tools",
    ...(serverOrigin ? [serverOrigin] : []),
    "    tools:",
    "      - name: check_page",
    `        fingerprint: ${FINGERPRINT_A}`,
    "      - name: check_links",
    `        fingerprint: ${FINGERPRINT_B}`,
    "",
  ].join("\n");
}

function resolve(match, entries) {
  const result = resolveBeltMatch({ match, libraryEntries: entries });
  assert.equal(result.status, "resolved");
  assert.equal(result.refreshRequired, false);
  return result;
}

function assertSharedToolsAndPins(
  belt,
  { commit, packageName, packageVersion },
) {
  assert.deepEqual(belt.items[0], {
    kind: "skill",
    name: "site-check",
    repo: "github.com/example-org/site-skills",
    path: "skills/site-check",
    commit,
  });
  assert.deepEqual(belt.items[1], {
    kind: "tool",
    server: "shared-tools",
    ...(packageName
      ? { package: `npm:@example-org/${packageName}@${packageVersion}` }
      : {}),
    tools: [
      { name: "check_page", fingerprint: FINGERPRINT_A },
      { name: "check_links", fingerprint: FINGERPRINT_B },
    ],
  });
}

test("discovers and resolves same-named saved and imported belts across reopen and replacement", async (t) => {
  const root = await makeRoot(t);
  const writer = makeLibrary(root);
  const reader = makeLibrary(root);
  const savedText = beltText({ version: "1.0.0", commit: SAVED_COMMIT });
  const importedText = beltText({
    version: "2.0.0",
    commit: IMPORTED_COMMIT,
    packageName: "site-tools",
    packageVersion: "4.5.6",
  });

  assert.equal(savedText.includes("saved"), false);
  assert.equal(savedText.includes("imported"), false);
  assert.equal(importedText.includes("saved"), false);
  assert.equal(importedText.includes("imported"), false);
  const saved = await writer.put(savedText, "saved");
  const imported = await writer.put(importedText, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.notEqual(saved.entry.id, imported.entry.id);

  const reopenedEntries = (await makeLibrary(root).list()).entries;
  assert.deepEqual(
    reopenedEntries.map(({ origin, name, version }) => [origin, name, version]),
    [
      ["imported", "shared-check", "2.0.0"],
      ["saved", "shared-check", "1.0.0"],
    ],
  );
  const discovery = await discoverBelts({
    needs: ["check a website"],
    library: reader,
  });
  assert.deepEqual(
    discovery.matches.map(({ candidate }) => [
      candidate.source,
      candidate.entry.id,
      candidate.entry.name,
      candidate.entry.version,
      candidate.entry.sources.value,
    ]),
    [
      ["saved", saved.entry.id, "shared-check", "1.0.0", ["saved"]],
      ["imported", imported.entry.id, "shared-check", "2.0.0", ["imported"]],
    ],
  );
  const [savedMatch, importedMatch] = discovery.matches;
  const savedResolved = resolve(savedMatch, reopenedEntries);
  const importedResolved = resolve(importedMatch, reopenedEntries);
  assert.equal(savedResolved.source, "saved");
  assert.equal(savedResolved.id, saved.entry.id);
  assert.equal(savedResolved.version, "1.0.0");
  assertSharedToolsAndPins(savedResolved.belt, { commit: SAVED_COMMIT });
  assert.equal(importedResolved.source, "imported");
  assert.equal(importedResolved.id, imported.entry.id);
  assert.equal(importedResolved.version, "2.0.0");
  assertSharedToolsAndPins(importedResolved.belt, {
    commit: IMPORTED_COMMIT,
    packageName: "site-tools",
    packageVersion: "4.5.6",
  });

  const revisedText = beltText({
    version: "1.1.0",
    commit: REVISED_COMMIT,
    packageName: "local-tools",
    packageVersion: "7.8.9",
  });
  const replaced = await writer.replaceIfUnchanged(
    saved.entry.id,
    savedText,
    revisedText,
    "saved",
  );
  assert.equal(replaced.status, "stored");
  assert.equal(replaced.entry.id, saved.entry.id);
  assert.equal(replaced.entry.origin, "saved");

  const afterReplacementEntries = (await reader.list()).entries;
  assert.equal(afterReplacementEntries.length, 2);
  const afterReplacement = await discoverBelts({
    needs: ["check a website"],
    library: reader,
  });
  assert.deepEqual(
    afterReplacement.matches.map(({ candidate }) => [
      candidate.source,
      candidate.entry.id,
      candidate.entry.version,
    ]),
    [
      ["saved", saved.entry.id, "1.1.0"],
      ["imported", imported.entry.id, "2.0.0"],
    ],
  );
  const [revisedSavedMatch, stillImportedMatch] = afterReplacement.matches;
  const revisedSaved = resolve(revisedSavedMatch, afterReplacementEntries);
  const stillImported = resolve(stillImportedMatch, afterReplacementEntries);
  assert.equal(revisedSaved.source, "saved");
  assert.equal(revisedSaved.id, saved.entry.id);
  assert.equal(revisedSaved.version, "1.1.0");
  assertSharedToolsAndPins(revisedSaved.belt, {
    commit: REVISED_COMMIT,
    packageName: "local-tools",
    packageVersion: "7.8.9",
  });
  assert.equal(stillImported.source, "imported");
  assert.equal(stillImported.id, imported.entry.id);
  assert.equal(stillImported.version, "2.0.0");
  assertSharedToolsAndPins(stillImported.belt, {
    commit: IMPORTED_COMMIT,
    packageName: "site-tools",
    packageVersion: "4.5.6",
  });
});
