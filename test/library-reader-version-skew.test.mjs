import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const NAME = "reader-version-skew";
const STORED_AT = "2026-12-30T12:00:00.000Z";

function beltText(origin, revision, version, description) {
  return [
    `format_version: ${revision}`,
    `name: ${NAME}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - check reader compatibility",
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: skew-fixture",
    ...(origin === "imported"
      ? ["    package: npm:@example/skew-fixture@1.0.0"]
      : []),
    "    tools:",
    "      - name: inspect",
    `        fingerprint: sha256:${"a".repeat(64)}`,
    "",
  ].join("\n");
}

function strictRead(text, origin) {
  if (text.startsWith("format_version: 2\n")) {
    return {
      ok: false,
      problems: [
        {
          field: "format_version",
          line: 1,
          message: "This reader supports belt format revision 1 only.",
          fix: "Open this belt with a reader that supports revision 2.",
        },
      ],
    };
  }
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function compatibleRead(text, origin) {
  const normalized = text.replace(/^format_version: 2$/m, "format_version: 1");
  return readBelt(normalized, origin === "imported" ? "portable" : "local");
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-reader-skew-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function open(root, read) {
  return openBeltLibrary({ root, read, now: () => new Date(STORED_AT) });
}

for (const origins of [
  ["saved", "imported"],
  ["imported", "saved"],
]) {
  for (const readerOrder of ["strict-first", "compatible-first"]) {
    test(`version skew preserves ${origins.join(" then ")} copies (${readerOrder})`, async (t) => {
      const root = await makeRoot(t);
      const readers =
        readerOrder === "strict-first"
          ? {
              strict: open(root, strictRead),
              compatible: open(root, compatibleRead),
            }
          : {
              compatible: open(root, compatibleRead),
              strict: open(root, strictRead),
            };
      const byOrigin = new Map();

      for (const origin of origins) {
        const initialText = beltText(origin, 1, "1.0.0", `${origin} original`);
        const stored = await readers.compatible.put(initialText, origin);
        assert.equal(stored.status, "stored");
        byOrigin.set(origin, { entry: stored.entry, initialText });
      }
      assert.notEqual(
        byOrigin.get("saved").entry.id,
        byOrigin.get("imported").entry.id,
      );

      const replacedOrigin = origins[0];
      const untouchedOrigin = origins[1];
      const replaced = byOrigin.get(replacedOrigin);
      const untouched = byOrigin.get(untouchedOrigin);
      const revisionTwoText = beltText(
        replacedOrigin,
        2,
        "2.0.0",
        `${replacedOrigin} revision two`,
      );

      const replacement = await readers.compatible.replaceIfUnchanged(
        replaced.entry.id,
        replaced.initialText,
        revisionTwoText,
        replacedOrigin,
      );
      assert.equal(replacement.status, "stored");
      assert.equal(replacement.entry.id, replaced.entry.id);
      assert.equal(replacement.entry.version, "2.0.0");

      const replacedPath = join(root, `${replaced.entry.id}.json`);
      const untouchedPath = join(root, `${untouched.entry.id}.json`);
      const bytesBeforeRead = new Map([
        [replacedPath, await readFile(replacedPath)],
        [untouchedPath, await readFile(untouchedPath)],
      ]);

      const strictDetailed = await readers.strict.listDetailed();
      assert.deepEqual(
        strictDetailed.entries.map(({ id, origin }) => ({ id, origin })),
        [{ id: untouched.entry.id, origin: untouchedOrigin }],
      );
      assert.deepEqual(strictDetailed.unreadable, []);
      assert.deepEqual(strictDetailed.rejected, [
        {
          file: `${replaced.entry.id}.json`,
          origin: replacedOrigin,
          problems: [
            {
              field: "format_version",
              line: 1,
              message: "This reader supports belt format revision 1 only.",
              fix: "Open this belt with a reader that supports revision 2.",
            },
          ],
        },
      ]);
      assert.deepEqual(await readers.strict.get(replaced.entry.id), undefined);
      assert.deepEqual(
        await readers.strict.get(untouched.entry.id),
        untouched.entry,
      );
      assert.deepEqual(
        await readFile(replacedPath),
        bytesBeforeRead.get(replacedPath),
      );
      assert.deepEqual(
        await readFile(untouchedPath),
        bytesBeforeRead.get(untouchedPath),
      );

      const compatibleDetailed = await readers.compatible.listDetailed();
      assert.deepEqual(compatibleDetailed.rejected, []);
      assert.deepEqual(compatibleDetailed.unreadable, []);
      assert.deepEqual(
        compatibleDetailed.entries.map(({ id, origin, version }) => ({
          id,
          origin,
          version,
        })),
        [
          { id: replaced.entry.id, origin: replacedOrigin, version: "2.0.0" },
          { id: untouched.entry.id, origin: untouchedOrigin, version: "1.0.0" },
        ].sort((a, b) => a.id.localeCompare(b.id)),
      );
      assert.deepEqual(
        await readFile(replacedPath),
        bytesBeforeRead.get(replacedPath),
      );
      assert.deepEqual(
        await readFile(untouchedPath),
        bytesBeforeRead.get(untouchedPath),
      );
    });
  }
}
