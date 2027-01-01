import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const name = "release-check";
const version = "1.0.0";
const original = `# Initial layout
format_version: 1
name: ${name}
version: "${version}"`;
const reformatted = `# Revised layout
version: ${version}
name: '${name}'
format_version: 1`;
const proposed = `# Editor's layout
name: "${name}"
format_version: 1
version: ${version}`;

function yaml(header, origin) {
  return [
    header,
    "items:",
    "  - kind: tool",
    "    server: release-tools",
    ...(origin === "imported"
      ? ["    package: npm:@example/release-tools@1.0.0"]
      : []),
    "    tools:",
    "      - name: check_release",
    `        fingerprint: sha256:${"a".repeat(64)}`,
    "",
  ].join("\n");
}

function read(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

async function seed(library, origin, storedAt) {
  const text = yaml(original, origin);
  const result = await library.put(text, origin);
  assert.equal(result.status, "stored");
  const entry = { id: result.entry.id, origin, storedAt, name, version, text };
  assert.deepEqual(result.entry, entry);
  return entry;
}

async function assertPair(library, target, other) {
  assert.deepEqual(await library.get(target.id), target);
  assert.deepEqual(await library.get(other.id), other);
  assert.deepEqual(await library.list(), {
    entries: [target, other].sort((a, b) => a.id.localeCompare(b.id)),
    unreadable: [],
  });
}

for (const origin of ["saved", "imported"]) {
  test(`a format-only edit to the ${origin} copy blocks stale writes and survives a failed retry`, async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "belt-format-")));
    t.after(() => rm(root, { recursive: true, force: true }));
    let time = "2026-12-30T10:00:00.000Z";
    const options = { root, read, now: () => new Date(time) };
    const saver = openBeltLibrary(options);
    const importer = openBeltLibrary(options);
    const saved = await seed(saver, "saved", time);
    time = "2026-12-30T10:01:00.000Z";
    const imported = await seed(importer, "imported", time);
    assert.notEqual(saved.id, imported.id);

    const [writer, editor, target, other] =
      origin === "saved"
        ? [saver, importer, saved, imported]
        : [importer, saver, imported, saved];
    const { id } = target;
    const targetFile = join(root, `${id}.json`);
    const otherFile = join(root, `${other.id}.json`);
    const otherBytes = await readFile(otherFile);
    const earlier = await editor.get(id);
    assert.deepEqual(earlier, target);

    const text = yaml(reformatted, origin);
    const proposal = yaml(proposed, origin);
    assert.notEqual(text, earlier.text);
    assert.equal(Buffer.byteLength(text), Buffer.byteLength(earlier.text));
    const parsed = read(earlier.text, origin);
    assert.equal(parsed.ok, true);
    assert.deepEqual(read(text, origin), parsed);
    assert.deepEqual(read(proposal, origin), parsed);

    time = "2026-12-30T10:02:00.000Z";
    const formatted = { ...target, text, storedAt: time };
    assert.deepEqual(
      await writer.replaceIfUnchanged(id, earlier.text, text, origin),
      {
        status: "stored",
        entry: formatted,
      },
    );
    await assertPair(writer, formatted, other);
    const formattedBytes = await readFile(targetFile);
    const files = [`${id}.json`, `${other.id}.json`].sort();
    async function assertUnchanged() {
      assert.deepEqual(await readFile(targetFile), formattedBytes);
      assert.deepEqual(await readFile(otherFile), otherBytes);
      assert.deepEqual((await readdir(root)).sort(), files);
      await assertPair(openBeltLibrary(options), formatted, other);
    }

    time = "2026-12-30T10:03:00.000Z";
    assert.deepEqual(
      await editor.replaceIfUnchanged(id, earlier.text, proposal, origin),
      { status: "changed" },
    );
    await assertUnchanged();

    const fresh = await editor.get(id);
    assert.deepEqual(fresh, formatted);
    const failure = new Error("interrupted before publication");
    const interrupted = openBeltLibrary({
      ...options,
      fs: {
        async rename(source, destination) {
          assert.equal(destination, targetFile);
          assert.equal(
            JSON.parse(await readFile(source, "utf8")).text,
            proposal,
          );
          await assertPair(writer, formatted, other);
          throw failure;
        },
      },
    });
    await assert.rejects(
      interrupted.replaceIfUnchanged(id, fresh.text, proposal, origin),
      (error) => error === failure,
    );
    await assertUnchanged();

    time = "2026-12-30T10:04:00.000Z";
    const intended = { ...target, text: proposal, storedAt: time };
    assert.deepEqual(
      await editor.replaceIfUnchanged(id, fresh.text, proposal, origin),
      { status: "stored", entry: intended },
    );
    await assertPair(openBeltLibrary(options), intended, other);
    assert.deepEqual(await readFile(otherFile), otherBytes);
    assert.deepEqual((await readdir(root)).sort(), files);
  });
}
