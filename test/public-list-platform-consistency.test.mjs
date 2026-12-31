import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

function beltDocuments() {
  return new Map([
    [
      "cafe.yaml",
      [
        "format_version: 1",
        "name: cafe",
        "version: 1.0.0",
        'description: "Review café menus and seasonal notes."',
        "license: CC-BY-4.0",
        "tasks:",
        "  - review seasonal menus",
        "  - compare allergen notes",
        "category: research-and-search",
        "items:",
        "  - kind: skill",
        "    name: cafe-review",
        "    repo: github.com/example-org/public-skills",
        "    path: skills/cafe-review",
        `    commit: ${COMMIT}`,
        "    found_on:",
        '      - "skills.sh"',
        '      - "agentskill.sh"',
      ].join("\n"),
    ],
    [
      "tools.yaml",
      [
        "format_version: 1",
        "name: tools",
        "version: 2.1.0",
        "description: Utilities with multiline collections.",
        "license: CC-BY-4.0",
        "tasks:",
        "  - check links",
        "  - summarize results",
        "category: testing-and-quality",
        "items:",
        "  - kind: tool",
        "    server: review-tools",
        "    package: npm:@example-org/review-tools@1.2.3",
        "    tools:",
        "      - name: check_links",
        `        fingerprint: ${FINGERPRINT}`,
        "      - name: summarize",
        `        fingerprint: sha256:${"b".repeat(64)}`,
      ].join("\n") + "\n",
    ],
    [
      "unicode.yaml",
      [
        "format_version: 1",
        "name: unicode",
        "version: 1.0.0",
        'description: "Résumé 🧭 — 東京"',
        "license: CC-BY-4.0",
        "tasks:",
        '  - "整理された資料を確認する"',
        "category: documents-and-files",
        "items:",
        "  - kind: skill",
        "    name: unicode-notes",
        "    repo: github.com/example-org/public-skills",
        "    path: skills/unicode-notes",
        `    commit: ${COMMIT}`,
      ].join("\n"),
    ],
  ]);
}

function withLineEndings(text, lineEnding) {
  return text.replace(/\n/g, lineEnding);
}

async function writeCheckout(folder, documents, creationOrder, lineEnding) {
  await mkdir(folder);
  for (const name of creationOrder) {
    await writeFile(
      path.join(folder, name),
      withLineEndings(documents.get(name), lineEnding),
      "utf8",
    );
  }
  for (const name of [".gitkeep", "LICENSING.md", "index.json"]) {
    await writeFile(path.join(folder, name), `ignored ${name}\n`, "utf8");
  }
}

test("public belt list is stable across line endings and checkout order", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-platform-consistency-"),
  );
  const root = await realpath(temporary);
  t.after(() => rm(root, { recursive: true, force: true }));

  const documents = beltDocuments();
  const names = [...documents.keys()];
  const lfFolder = path.join(root, "lf", "belts");
  const crlfFolder = path.join(root, "crlf", "belts");
  await mkdir(path.dirname(lfFolder));
  await mkdir(path.dirname(crlfFolder));
  await writeCheckout(lfFolder, documents, names, "\n");
  await writeCheckout(crlfFolder, documents, [...names].reverse(), "\r\n");

  const lfFiles = await readBeltFolder(lfFolder);
  const crlfFiles = await readBeltFolder(crlfFolder);
  assert.deepEqual(
    lfFiles.map(({ name }) => name),
    [...names].sort(),
  );
  assert.deepEqual(
    lfFiles.map(({ name, text }) => ({
      name,
      text: withLineEndings(text, "\n"),
    })),
    crlfFiles.map(({ name, text }) => ({
      name,
      text: withLineEndings(text.replace(/\r\n/g, "\n"), "\n"),
    })),
  );

  const lfBuilt = buildBeltList(lfFiles);
  const crlfBuilt = buildBeltList(crlfFiles);
  assert.equal(lfBuilt.ok, true);
  assert.equal(crlfBuilt.ok, true);
  assert.equal(lfBuilt.text, crlfBuilt.text);
  assert.deepEqual(lfBuilt.list, crlfBuilt.list);
  assert.deepEqual(
    lfBuilt.list.belts.map(({ file, sha256 }) => ({ file, sha256 })),
    crlfBuilt.list.belts.map(({ file, sha256 }) => ({ file, sha256 })),
  );
  assert.equal(isListCurrent(lfBuilt.text, crlfBuilt.text), true);

  const changedDocuments = new Map(documents);
  changedDocuments.set(
    "cafe.yaml",
    documents
      .get("cafe.yaml")
      .replace("version: 1.0.0", "version: 1.1.0")
      .replace("review seasonal menus", "review updated seasonal menus"),
  );
  const changedFolder = path.join(root, "changed", "belts");
  await mkdir(path.dirname(changedFolder));
  await writeCheckout(changedFolder, changedDocuments, names, "\r\n");
  const changedBuilt = buildBeltList(await readBeltFolder(changedFolder));
  assert.equal(changedBuilt.ok, true);
  assert.equal(isListCurrent(lfBuilt.text, changedBuilt.text), false);

  const changedEntries = new Map(
    changedBuilt.list.belts.map((entry) => [entry.file, entry]),
  );
  const originalEntries = new Map(
    lfBuilt.list.belts.map((entry) => [entry.file, entry]),
  );
  for (const file of originalEntries.keys()) {
    if (file === "belts/cafe.yaml") {
      assert.notDeepEqual(changedEntries.get(file), originalEntries.get(file));
      assert.notEqual(
        changedEntries.get(file).sha256,
        originalEntries.get(file).sha256,
      );
    } else {
      assert.deepEqual(changedEntries.get(file), originalEntries.get(file));
    }
  }
});
