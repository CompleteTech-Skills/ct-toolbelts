import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLocalStarStateFile } from "../packages/core/src/local-star-state-file.ts";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import { readStarState } from "../packages/core/src/star-message.ts";

const userLoad = (id) => ({
  type: "load",
  item: { kind: "skill", id },
  cause: "user",
  time: "2026-12-30T10:00:00.000Z",
  round: 1,
});

const automaticLoad = (id) => ({
  ...userLoad(id),
  cause: "automatic",
});

async function withStatePath(action) {
  const dir = await mkdtemp(join(tmpdir(), "local-star-state-"));
  const path = join(dir, "star.json");
  try {
    await action(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("independent handles serialize user load batches across the fifth use", async () => {
  await withStatePath(async (path) => {
    const first = openStarCommandState(openLocalStarStateFile(path));
    const second = openStarCommandState(openLocalStarStateFile(path));
    for (let use = 1; use <= 4; use += 1) {
      await first.completeCommand([userLoad(`private-skill-${use}`)]);
    }

    const results = await Promise.all([
      first.completeCommand([userLoad("private-skill-five")]),
      second.completeCommand([userLoad("private-skill-six")]),
    ]);

    assert.deepEqual(results.map((result) => result.state.uses).sort(), [5, 6]);
    const fifth = results.find((result) => result.state.uses === 5);
    assert.equal(fifth.message, "ask-tool-belts");
    assert.equal((await first.read()).uses, 6);

    const stored = await readFile(path, "utf8");
    assert.equal(readStarState(stored).uses, 6);
    assert.equal(stored.includes("private-skill"), false);
    assert.equal(stored.includes("2026-12-30T10:00:00.000Z"), false);
    assert.equal(stored.includes('"type"'), false);
  });
});

test("reopen after an automatic load preserves the user use count", async () => {
  await withStatePath(async (path) => {
    const beforeReopen = openStarCommandState(openLocalStarStateFile(path));
    const fifth = await beforeReopen.completeCommand([
      userLoad("private-item"),
    ]);
    assert.equal(fifth.state.uses, 1);

    const afterReopen = openStarCommandState(openLocalStarStateFile(path));
    const automatic = await afterReopen.completeCommand([
      automaticLoad("private-item"),
    ]);
    assert.equal(automatic.counted, false);
    assert.equal(automatic.state.uses, 1);

    const reopenedAgain = openStarCommandState(openLocalStarStateFile(path));
    assert.equal((await reopenedAgain.read()).uses, 1);
  });
});

test("damaged star data is left unchanged", async () => {
  await withStatePath(async (path) => {
    const damaged = '{"version":1,"uses":oops}\n';
    await writeFile(path, damaged, "utf8");
    const command = openStarCommandState(openLocalStarStateFile(path));

    await assert.rejects(() => command.completeCommand([userLoad("private")]), {
      name: "TypeError",
      message: "Invalid star state",
    });
    assert.equal(await readFile(path, "utf8"), damaged);
  });
});
