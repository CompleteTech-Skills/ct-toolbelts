import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { summarizeRoundFirstUseOriginChanges } from "../packages/core/src/event-round-first-use-origin-changes.ts";
import { summarizeRoundUseCarryover } from "../packages/core/src/event-round-use-carryover.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function createFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      await appendFile(path, text, "utf8");
    },
    async truncate(path, byteLength) {
      const handle = await open(path, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(path, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(path) === current) locks.delete(path);
        release();
      }
    },
  };
}

const cases = [
  {
    name: "delayed first use then same-round use after automatic reload",
    rounds: [2, 3],
    uses: [2, 3],
    delayedUse: 2,
  },
  {
    name: "same-round first use then delayed use after automatic reload",
    rounds: [1, 4],
    uses: [1, 4],
    delayedUse: 4,
  },
];

for (const scenario of cases) {
  test(scenario.name, async (t) => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "delayed-use-origin-pairs-")),
    );
    t.after(async () => {
      await rm(root, { recursive: true, force: true });
    });

    const item = { kind: "skill", id: "shared-identity" };
    const unusedSibling = { kind: "tool", id: "unused-sibling" };
    const unfinished = { kind: "belt", id: "unfinished-final-round" };
    let second = 0;
    const time = () =>
      new Date(Date.UTC(2026, 11, 30, 12, 0, second++)).toISOString();
    const ledger = [];
    const add = (type, round, details = {}) => {
      ledger.push({ type, ...details, time: time(), round });
    };
    const load = (round, loadedItem, cause) =>
      add("load", round, { item: loadedItem, cause });
    const use = (round, usedItem = item) =>
      add("use", round, { item: usedItem });
    const unload = (round, unloadedItem = item) =>
      add("unload", round, { item: unloadedItem });
    const end = (round) => add("round-end", round);

    load(1, item, "user");
    load(1, unusedSibling, "user");
    if (scenario.delayedUse === 2) {
      end(1);
      use(2);
      use(2); // A repeated use within the same lifetime is not a new first use.
      unload(2);
      end(2);
    } else {
      use(1);
      use(1);
      end(1);
      unload(2);
      end(2);
    }

    load(3, item, "automatic");
    if (scenario.delayedUse === 2) {
      use(3); // This lifetime's first use is in its load round.
      use(3);
      end(3);
    } else {
      end(3);
      use(4); // This lifetime's first use is delayed until the next round.
      use(4);
      end(4);
    }

    const finalRound = scenario.delayedUse === 2 ? 4 : 5;
    load(finalRound, unfinished, "user");
    use(finalRound, unfinished);

    const sessionId = "isolated-event-log";
    const path = join(
      root,
      `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
    );
    await appendFile(
      path,
      `${ledger.map((event) => JSON.stringify(event)).join("\n")}\n`,
      "utf8",
    );
    const files = createFiles();
    const session = await openSessionEvents({
      root,
      sessionId,
      files,
      now: () => new Date("2026-12-30T12:59:59.000Z"),
    });
    const reopenedLedger = session.list();
    assert.deepEqual(reopenedLedger, ledger);
    assert.deepEqual(
      reopenedLedger
        .filter((event) => event.type === "use" && event.item.id === item.id)
        .map(({ round }) => round),
      scenario.uses.flatMap((round) => [round, round]),
    );

    const origins = summarizeRoundFirstUseOriginChanges(
      reopenedLedger,
      ...scenario.rounds,
    );
    const carryover = summarizeRoundUseCarryover(reopenedLedger);
    assert.deepEqual(
      origins.rounds.map(({ round, groups }) => ({
        round,
        groups: groups.map(({ cause, loadedRound, items }) => ({
          cause,
          loadedRound,
          items,
        })),
      })),
      [
        {
          round: scenario.uses[0],
          groups: [{ cause: "user", loadedRound: 1, items: [item] }],
        },
        {
          round: scenario.uses[1],
          groups: [{ cause: "automatic", loadedRound: 3, items: [item] }],
        },
      ],
    );
    assert.deepEqual(origins.changes.returningWithChangedCause, [
      {
        item,
        previousCause: "user",
        previousLoadedRound: 1,
        currentCause: "automatic",
        currentLoadedRound: 3,
      },
    ]);
    assert.deepEqual(origins.unresolved, [
      {
        item: unusedSibling,
        cause: "user",
        loadedRound: 1,
        reason: "awaiting-first-use",
      },
      {
        item: unfinished,
        cause: "user",
        loadedRound: finalRound,
        reason: "unfinished-first-use",
      },
    ]);

    const delayedLifetime =
      scenario.delayedUse === 2
        ? { item, cause: "user", loadedRound: 1, usedRound: 2 }
        : { item, cause: "automatic", loadedRound: 3, usedRound: 4 };
    assert.deepEqual(carryover, [delayedLifetime]);
    assert.equal(
      carryover.some(
        ({ item: carriedItem }) => carriedItem.id === unusedSibling.id,
      ),
      false,
    );

    const stored = await readFile(path, "utf8");
    const records = stored
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    const allowedKeys = {
      load: ["cause", "item", "round", "time", "type"],
      unload: ["item", "round", "time", "type"],
      use: ["item", "round", "time", "type"],
      "round-end": ["round", "time", "type"],
    };
    for (const record of records) {
      assert.deepEqual(Object.keys(record).sort(), allowedKeys[record.type]);
    }
    assert.equal(stored.includes("conversation"), false);
    assert.equal(stored.includes("prompt"), false);
    assert.deepEqual(records, reopenedLedger);
  });
}
