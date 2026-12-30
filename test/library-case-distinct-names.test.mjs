import assert from "node:assert/strict";
import {
  lstat,
  link,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

function beltText(name, version, description) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(`check ${description}`)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${COMMIT}`,
    "  - kind: tool",
    "    server: sample-tools",
    "    url: https://tools.example.org/mcp",
    "    tools:",
    "      - name: run_check",
    `        fingerprint: ${FINGERPRINT}`,
    "",
  ].join("\n");
}

function caseInsensitiveFs(root) {
  async function existingPath(filename) {
    if (path.dirname(filename) !== root) return filename;
    const names = await readdir(root).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const match = names.find(
      (name) => name.toLowerCase() === path.basename(filename).toLowerCase(),
    );
    return match ? path.join(root, match) : filename;
  }

  return {
    async lstat(filename) {
      return lstat(await existingPath(filename));
    },
    async readFile(filename, encoding) {
      return readFile(await existingPath(filename), encoding);
    },
    async link(source, target) {
      return link(source, await existingPath(target));
    },
    async rename(source, target) {
      return rename(source, await existingPath(target));
    },
  };
}

test("case-distinct personal belts remain independent on case-insensitive storage", async (t) => {
  const rawRoot = await mkdtemp(path.join(os.tmpdir(), "library-case-names-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(root, { recursive: true, force: true }));

  const options = {
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-06-01T12:00:00.000Z"),
    fs: caseInsensitiveFs(root),
  };
  const firstHandle = openBeltLibrary(options);
  const secondHandle = openBeltLibrary(options);

  const upperV1 = beltText("Case-Belt", "1.0.0", "uppercase original");
  const lowerV1 = beltText("case-belt", "2.0.0", "lowercase untouched");
  const controlV1 = beltText("control-belt", "3.0.0", "duplicate control");
  const upper = await firstHandle.put(upperV1, "saved");
  const lower = await firstHandle.put(lowerV1, "saved");
  const control = await firstHandle.put(controlV1, "saved");
  assert.equal(upper.status, "stored");
  assert.equal(lower.status, "stored");
  assert.equal(control.status, "stored");
  assert.notEqual(upper.entry.id, lower.entry.id);

  const sameSpellingDuplicate = await secondHandle.put(
    beltText("control-belt", "9.0.0", "duplicate must not replace"),
    "saved",
  );
  assert.equal(sameSpellingDuplicate.status, "exists");
  assert.equal(sameSpellingDuplicate.entry.id, control.entry.id);
  assert.equal(sameSpellingDuplicate.entry.version, "3.0.0");

  const upperV2 = beltText("Case-Belt", "1.1.0", "uppercase replacement");
  const replaced = await secondHandle.replaceIfUnchanged(
    upper.entry.id,
    upperV1,
    upperV2,
    "saved",
  );
  assert.equal(replaced.status, "stored");
  assert.equal(replaced.entry.id, upper.entry.id);
  assert.equal(replaced.entry.origin, "saved");
  assert.equal(replaced.entry.name, "Case-Belt");
  assert.equal(replaced.entry.version, "1.1.0");
  assert.equal(replaced.entry.text, upperV2);

  const listed = await firstHandle.list();
  assert.deepEqual(listed.unreadable, []);
  assert.deepEqual(
    listed.entries.map(({ id, name, version, origin, text }) => ({
      id,
      name,
      version,
      origin,
      text,
    })),
    [
      {
        id: upper.entry.id,
        name: "Case-Belt",
        version: "1.1.0",
        origin: "saved",
        text: upperV2,
      },
      {
        id: lower.entry.id,
        name: "case-belt",
        version: "2.0.0",
        origin: "saved",
        text: lowerV1,
      },
      {
        id: control.entry.id,
        name: "control-belt",
        version: "3.0.0",
        origin: "saved",
        text: controlV1,
      },
    ],
  );

  const reopened = openBeltLibrary(options);
  for (const [id, expected] of [
    [upper.entry.id, ["Case-Belt", "1.1.0", upperV2]],
    [lower.entry.id, ["case-belt", "2.0.0", lowerV1]],
    [control.entry.id, ["control-belt", "3.0.0", controlV1]],
  ]) {
    const entry = await reopened.get(id);
    assert.ok(entry);
    assert.deepEqual(
      [entry.name, entry.version, entry.text, entry.origin],
      [...expected, "saved"],
    );
  }
});
