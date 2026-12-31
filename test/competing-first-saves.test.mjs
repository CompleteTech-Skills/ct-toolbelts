import test from "node:test";
import assert from "node:assert/strict";
import { link, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";

const parse = (text) => {
  try {
    const belt = JSON.parse(text);
    if (typeof belt.name === "string" && typeof belt.version === "string")
      return { ok: true, belt };
  } catch {}
  return { ok: false, problems: ["invalid"] };
};

const belt = (version, detail) =>
  JSON.stringify({ name: "same-name", version, detail });

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function setup(t) {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "competing-first-saves-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const options = (root, fs) => ({
  root,
  read: parse,
  now: () => new Date("2026-12-30T12:00:00.000Z"),
  fs,
});

function synchronizedLink(winner, failure) {
  const bothArrived = deferred();
  const winnerFinished = deferred();
  let arrivals = 0;
  return {
    async link(source, target) {
      const record = JSON.parse(await readFile(source, "utf8"));
      const isWinner = record.text === winner;
      arrivals++;
      if (arrivals === 2) bothArrived.resolve();
      await bothArrived.promise;
      if (!isWinner) {
        await winnerFinished.promise;
        return link(source, target);
      }
      try {
        if (failure)
          throw Object.assign(new Error("publication failed"), { code: "EIO" });
        return await link(source, target);
      } finally {
        winnerFinished.resolve();
      }
    },
  };
}

for (const winner of ["first", "second"]) {
  test(`competing initial saves preserve the ${winner} writer as winner`, async (t) => {
    const root = await setup(t);
    const firstText = belt("1.0.0", "first writer complete document");
    const secondText = belt("2.0.0", "second writer complete document");
    const winnerText = winner === "first" ? firstText : secondText;
    const fs = synchronizedLink(winnerText, false);
    const first = openBeltLibrary(options(root, fs));
    const second = openBeltLibrary(options(root, fs));

    const [firstResult, secondResult] = await Promise.all([
      first.put(firstText, "saved"),
      second.put(secondText, "saved"),
    ]);
    assert.deepEqual([firstResult.status, secondResult.status].sort(), [
      "exists",
      "stored",
    ]);
    const winnerResult = winner === "first" ? firstResult : secondResult;
    const loserResult = winner === "first" ? secondResult : firstResult;
    assert.equal(winnerResult.status, "stored");
    assert.equal(loserResult.status, "exists");
    if (winnerResult.status !== "stored" || loserResult.status !== "exists")
      return;
    assert.equal(loserResult.entry.text, winnerText);

    const reopened = openBeltLibrary(options(root));
    const stored = await reopened.get(winnerResult.entry.id);
    assert.equal(stored?.text, winnerText);
    const listing = await reopened.list();
    assert.equal(listing.entries.length, 1);
    assert.deepEqual(listing.entries[0], stored);
    assert.equal(listing.entries[0]?.text, winnerText);
  });
}

test("a failed first publication leaves the name available to the other writer", async (t) => {
  const root = await setup(t);
  const failedText = belt("1.0.0", "failed first publication");
  const availableText = belt("2.0.0", "successful second publication");
  const fs = synchronizedLink(failedText, true);
  const first = openBeltLibrary(options(root, fs));
  const second = openBeltLibrary(options(root, fs));

  const failed = first.put(failedText, "saved");
  const available = second.put(availableText, "saved");
  await assert.rejects(failed, /publication failed/);
  const result = await available;
  assert.equal(result.status, "stored");
  if (result.status !== "stored") return;

  const reopened = openBeltLibrary(options(root));
  assert.equal((await reopened.get(result.entry.id))?.text, availableText);
  const listing = await reopened.list();
  assert.equal(listing.entries.length, 1);
  assert.equal(listing.entries[0]?.text, availableText);
});
