import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";

const read = (text) => {
  try {
    const belt = JSON.parse(text);
    if (typeof belt.name === "string" && typeof belt.version === "string")
      return { ok: true, belt };
  } catch {}
  return { ok: false, problems: ["invalid"] };
};

const options = (root, fs) => ({
  root,
  read,
  now: () => new Date("2026-12-30T12:00:00.000Z"),
  fs,
});

const text = (name, version = "1.0.0") =>
  JSON.stringify({ name, version, contents: `complete ${name}` });

test("reopening ignores leftover staging files before and after publication", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "belt-interrupted-create-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const normal = openBeltLibrary(options(root));
  const unrelated = await normal.put(text("unrelated"), "saved");
  assert.equal(unrelated.status, "stored");

  const stoppedBeforeLink = openBeltLibrary(
    options(root, {
      link: async () => {
        throw new Error("interrupted before link");
      },
      rm: async () => {},
    }),
  );
  await assert.rejects(
    stoppedBeforeLink.put(text("saved-after-retry"), "saved"),
    /interrupted before link/,
  );
  const beforeNames = await readdir(root);
  const beforeStaging = beforeNames.filter((name) => name.endsWith(".tmp"));
  assert.equal(beforeStaging.length, 1);

  const reopenedBeforeRetry = openBeltLibrary(options(root));
  assert.equal(
    (await reopenedBeforeRetry.get(unrelated.entry.id)) !== undefined,
    true,
  );
  const savedId = createHash("sha256")
    .update("saved\0saved-after-retry")
    .digest("hex");
  assert.equal(await reopenedBeforeRetry.get(savedId), undefined);
  assert.deepEqual(
    (await reopenedBeforeRetry.list()).entries.map((entry) => entry.name),
    ["unrelated"],
  );
  const retried = await normal.put(text("saved-after-retry"), "saved");
  assert.equal(retried.status, "stored");
  assert.equal(
    (await normal.put(text("saved-after-retry"), "saved")).status,
    "exists",
  );

  const stoppedAfterLink = openBeltLibrary(
    options(root, { rm: async () => {} }),
  );
  const importedText = text("imported-after-link");
  const imported = await stoppedAfterLink.put(importedText, "imported");
  assert.equal(imported.status, "stored");
  const afterNames = await readdir(root);
  assert.equal(afterNames.filter((name) => name.endsWith(".tmp")).length, 2);

  const reopenedAfterLink = openBeltLibrary(options(root));
  assert.deepEqual(
    await reopenedAfterLink.get(imported.entry.id),
    imported.entry,
  );
  assert.equal(imported.entry.origin, "imported");
  assert.equal(imported.entry.text, importedText);
  const listed = await reopenedAfterLink.list();
  assert.deepEqual(
    listed.entries.map(({ name, origin }) => ({ name, origin })),
    [
      { name: "imported-after-link", origin: "imported" },
      { name: "saved-after-retry", origin: "saved" },
      { name: "unrelated", origin: "saved" },
    ],
  );
  assert.deepEqual(listed.unreadable, []);
  assert.equal(
    (await reopenedAfterLink.put(importedText, "imported")).status,
    "exists",
  );
});
