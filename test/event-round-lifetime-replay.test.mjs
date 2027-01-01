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
import { summarizeRoundItemTurnover } from "../packages/core/src/event-round-item-turnover.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const BASE_TIME_MS = Date.UTC(2026, 11, 30, 12, 0, 0);

function createClock() {
  let step = 0;
  return () => new Date(BASE_TIME_MS + step++ * 1000);
}

function createTempEventFiles() {
  const locks = new Map();
  return {
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
    async read(file) {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(file, text) {
      await appendFile(file, text, "utf8");
    },
    async truncate(file, byteLength) {
      const handle = await open(file, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(file, action) {
      const previous = locks.get(file) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(file, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(file) === current) locks.delete(file);
        release();
      }
    },
  };
}

async function createTempRoot(t, prefix) {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function parseJsonlRecords(raw) {
  const lines = raw.split(/\r?\n/).filter((line) => line.length > 0);
  return lines.map((line) => JSON.parse(line));
}

function assertMetadataOnlyRecords(records) {
  const validKinds = new Set(["skill", "tool", "belt"]);
  const validCauses = new Set(["user", "automatic"]);

  for (const record of records) {
    assert.equal(typeof record, "object");
    assert.notEqual(record, null);
    assert.equal(Array.isArray(record), false);

    if (record.type === "round-end") {
      assert.deepEqual(Object.keys(record).sort(), ["round", "time", "type"]);
    } else if (record.type === "load") {
      assert.deepEqual(Object.keys(record).sort(), [
        "cause",
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.equal(validCauses.has(record.cause), true);
    } else if (record.type === "use" || record.type === "unload") {
      assert.deepEqual(Object.keys(record).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
    } else {
      assert.fail(`Unexpected event type: ${String(record.type)}`);
    }

    assert.equal(Number.isSafeInteger(record.round), true);
    assert.equal(record.round >= 1, true);
    assert.equal(typeof record.time, "string");
    assert.equal(new Date(record.time).toISOString(), record.time);

    if (record.type !== "round-end") {
      assert.equal(typeof record.item, "object");
      assert.notEqual(record.item, null);
      assert.equal(Array.isArray(record.item), false);
      assert.deepEqual(Object.keys(record.item).sort(), ["id", "kind"]);
      assert.equal(validKinds.has(record.item.kind), true);
      assert.equal(typeof record.item.id, "string");
      assert.equal(record.item.id.length > 0, true);
    }
  }
}

test("replays unload and reload cycles across reopens with same-id kinds and an unfinished round", async (t) => {
  const root = await createTempRoot(t, "event-round-lifetime-replay-");
  const files = createTempEventFiles();
  const clock = createClock();
  const sessionId = "lifetime-replay-multi-cycle";
  const filePath = sessionFilePath(root, sessionId);

  const skillAlpha = { kind: "skill", id: "alpha" };
  const toolAlpha = { kind: "tool", id: "alpha" };

  const openStore = () =>
    openSessionEvents({ root, sessionId, files, now: clock });

  const steps = [
    {
      name: "round 1: user load skill/alpha (lifetime 1)",
      input: { type: "load", item: skillAlpha, cause: "user" },
      expectNull: false,
      expectedSummary: {
        completedRounds: 0,
        currentRound: 1,
        rounds: [],
        unfinished: {
          round: 1,
          completed: false,
          arrived: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: null,
              usedInSession: false,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: false,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          departed: [],
          loadedAndRemoved: [],
          carriedOut: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: null,
              usedInSession: false,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: false,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          counts: {
            arrived: 1,
            departed: 0,
            loadedAndRemoved: 0,
            carriedOut: 1,
            userLoads: 1,
            automaticLoads: 0,
            repeatedLoads: 0,
            firstUses: 0,
          },
        },
      },
    },
    {
      name: "round 1: first use skill/alpha",
      input: { type: "use", item: skillAlpha },
      expectNull: false,
      expectedSummary: {
        completedRounds: 0,
        currentRound: 1,
        rounds: [],
        unfinished: {
          round: 1,
          completed: false,
          arrived: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: null,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: false,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          departed: [],
          loadedAndRemoved: [],
          carriedOut: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: null,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: false,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          counts: {
            arrived: 1,
            departed: 0,
            loadedAndRemoved: 0,
            carriedOut: 1,
            userLoads: 1,
            automaticLoads: 0,
            repeatedLoads: 0,
            firstUses: 1,
          },
        },
      },
    },
    {
      name: "round 1: repeated use skill/alpha within lifetime 1 is deduplicated",
      input: { type: "use", item: skillAlpha },
      expectNull: true,
      expectedSummary: {
        completedRounds: 0,
        currentRound: 1,
        rounds: [],
        unfinished: {
          round: 1,
          completed: false,
          arrived: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: null,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: false,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          departed: [],
          loadedAndRemoved: [],
          carriedOut: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: null,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: false,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          counts: {
            arrived: 1,
            departed: 0,
            loadedAndRemoved: 0,
            carriedOut: 1,
            userLoads: 1,
            automaticLoads: 0,
            repeatedLoads: 0,
            firstUses: 1,
          },
        },
      },
    },
    {
      name: "round 1: unload skill/alpha (ends lifetime 1)",
      input: { type: "unload", item: skillAlpha },
      expectNull: false,
      expectedSummary: {
        completedRounds: 0,
        currentRound: 1,
        rounds: [],
        unfinished: {
          round: 1,
          completed: false,
          arrived: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          departed: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          loadedAndRemoved: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          carriedOut: [],
          counts: {
            arrived: 1,
            departed: 1,
            loadedAndRemoved: 1,
            carriedOut: 0,
            userLoads: 1,
            automaticLoads: 0,
            repeatedLoads: 0,
            firstUses: 1,
          },
        },
      },
    },
    {
      name: "round 1: automatic reload skill/alpha (unused middle lifetime 2)",
      input: { type: "load", item: skillAlpha, cause: "automatic" },
      expectNull: false,
      expectedSummary: {
        completedRounds: 0,
        currentRound: 1,
        rounds: [],
        unfinished: {
          round: 1,
          completed: false,
          arrived: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
            {
              item: skillAlpha,
              lifetime: 2,
              cause: "automatic",
              loadedRound: 1,
              unloadedRound: null,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: false,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          departed: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          loadedAndRemoved: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          carriedOut: [
            {
              item: skillAlpha,
              lifetime: 2,
              cause: "automatic",
              loadedRound: 1,
              unloadedRound: null,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: false,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          counts: {
            arrived: 2,
            departed: 1,
            loadedAndRemoved: 1,
            carriedOut: 1,
            userLoads: 1,
            automaticLoads: 1,
            repeatedLoads: 0,
            firstUses: 1,
          },
        },
      },
    },
    {
      name: "round 1: unload skill/alpha (ends unused middle lifetime 2)",
      input: { type: "unload", item: skillAlpha },
      expectNull: false,
      expectedSummary: {
        completedRounds: 0,
        currentRound: 1,
        rounds: [],
        unfinished: {
          round: 1,
          completed: false,
          arrived: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
            {
              item: skillAlpha,
              lifetime: 2,
              cause: "automatic",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          departed: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
            {
              item: skillAlpha,
              lifetime: 2,
              cause: "automatic",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          loadedAndRemoved: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
            {
              item: skillAlpha,
              lifetime: 2,
              cause: "automatic",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          carriedOut: [],
          counts: {
            arrived: 2,
            departed: 2,
            loadedAndRemoved: 2,
            carriedOut: 0,
            userLoads: 1,
            automaticLoads: 1,
            repeatedLoads: 0,
            firstUses: 1,
          },
        },
      },
    },
    {
      name: "round 1: user load tool/alpha (same id, different kind)",
      input: { type: "load", item: toolAlpha, cause: "user" },
      expectNull: false,
      expectedSummary: {
        completedRounds: 0,
        currentRound: 1,
        rounds: [],
        unfinished: {
          round: 1,
          completed: false,
          arrived: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
            {
              item: skillAlpha,
              lifetime: 2,
              cause: "automatic",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
            {
              item: toolAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: null,
              usedInSession: false,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: false,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          departed: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
            {
              item: skillAlpha,
              lifetime: 2,
              cause: "automatic",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          loadedAndRemoved: [
            {
              item: skillAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
            {
              item: skillAlpha,
              lifetime: 2,
              cause: "automatic",
              loadedRound: 1,
              unloadedRound: 1,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: true,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          carriedOut: [
            {
              item: toolAlpha,
              lifetime: 1,
              cause: "user",
              loadedRound: 1,
              unloadedRound: null,
              usedInSession: false,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: false,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          counts: {
            arrived: 3,
            departed: 2,
            loadedAndRemoved: 2,
            carriedOut: 1,
            userLoads: 2,
            automaticLoads: 1,
            repeatedLoads: 0,
            firstUses: 1,
          },
        },
      },
    },
    {
      name: "round 1: unload tool/alpha without use",
      input: { type: "unload", item: toolAlpha },
      expectNull: false,
      expectedSummary: null,
    },
    {
      name: "round 1: automatic reload skill/alpha (lifetime 3, carried past round end)",
      input: { type: "load", item: skillAlpha, cause: "automatic" },
      expectNull: false,
      expectedSummary: null,
    },
    {
      name: "round 1: end round with skill/alpha lifetime 3 still loaded",
      input: { type: "round-end" },
      expectNull: false,
      expectedSummary: {
        completedRounds: 1,
        currentRound: 2,
        rounds: [
          {
            round: 1,
            completed: true,
            arrived: [
              {
                item: skillAlpha,
                lifetime: 1,
                cause: "user",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: true,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
              {
                item: skillAlpha,
                lifetime: 2,
                cause: "automatic",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: true,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
              {
                item: toolAlpha,
                lifetime: 1,
                cause: "user",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: false,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
              {
                item: skillAlpha,
                lifetime: 3,
                cause: "automatic",
                loadedRound: 1,
                unloadedRound: null,
                usedInSession: true,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: false,
                carriedFromPreviousRound: false,
                carriedToNextRound: true,
              },
            ],
            departed: [
              {
                item: skillAlpha,
                lifetime: 1,
                cause: "user",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: true,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
              {
                item: skillAlpha,
                lifetime: 2,
                cause: "automatic",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: true,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
              {
                item: toolAlpha,
                lifetime: 1,
                cause: "user",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: false,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
            ],
            loadedAndRemoved: [
              {
                item: skillAlpha,
                lifetime: 1,
                cause: "user",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: true,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
              {
                item: skillAlpha,
                lifetime: 2,
                cause: "automatic",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: true,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
              {
                item: toolAlpha,
                lifetime: 1,
                cause: "user",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: false,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
            ],
            carriedOut: [
              {
                item: skillAlpha,
                lifetime: 3,
                cause: "automatic",
                loadedRound: 1,
                unloadedRound: null,
                usedInSession: true,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: false,
                carriedFromPreviousRound: false,
                carriedToNextRound: true,
              },
            ],
            counts: {
              arrived: 4,
              departed: 3,
              loadedAndRemoved: 3,
              carriedOut: 1,
              userLoads: 2,
              automaticLoads: 2,
              repeatedLoads: 0,
              firstUses: 1,
            },
          },
        ],
        unfinished: null,
      },
    },
    {
      name: "round 2 (unfinished): automatic reload tool/alpha (lifetime 2)",
      input: { type: "load", item: toolAlpha, cause: "automatic" },
      expectNull: false,
      expectedSummary: null,
    },
    {
      name: "round 2 (unfinished): first use tool/alpha (distinct from skill/alpha)",
      input: { type: "use", item: toolAlpha },
      expectNull: false,
      expectedSummary: null,
    },
    {
      name: "round 2 (unfinished): unload carried skill/alpha (ends lifetime 3)",
      input: { type: "unload", item: skillAlpha },
      expectNull: false,
      expectedSummary: {
        completedRounds: 1,
        currentRound: 2,
        rounds: [
          {
            round: 1,
            completed: true,
            arrived: [
              {
                item: skillAlpha,
                lifetime: 1,
                cause: "user",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: true,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
              {
                item: skillAlpha,
                lifetime: 2,
                cause: "automatic",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: true,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
              {
                item: toolAlpha,
                lifetime: 1,
                cause: "user",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: false,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
              {
                item: skillAlpha,
                lifetime: 3,
                cause: "automatic",
                loadedRound: 1,
                unloadedRound: null,
                usedInSession: true,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: false,
                carriedFromPreviousRound: false,
                carriedToNextRound: true,
              },
            ],
            departed: [
              {
                item: skillAlpha,
                lifetime: 1,
                cause: "user",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: true,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
              {
                item: skillAlpha,
                lifetime: 2,
                cause: "automatic",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: true,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
              {
                item: toolAlpha,
                lifetime: 1,
                cause: "user",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: false,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
            ],
            loadedAndRemoved: [
              {
                item: skillAlpha,
                lifetime: 1,
                cause: "user",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: true,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
              {
                item: skillAlpha,
                lifetime: 2,
                cause: "automatic",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: true,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
              {
                item: toolAlpha,
                lifetime: 1,
                cause: "user",
                loadedRound: 1,
                unloadedRound: 1,
                usedInSession: false,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: true,
                carriedFromPreviousRound: false,
                carriedToNextRound: false,
              },
            ],
            carriedOut: [
              {
                item: skillAlpha,
                lifetime: 3,
                cause: "automatic",
                loadedRound: 1,
                unloadedRound: null,
                usedInSession: true,
                repeatedLoadCount: 0,
                loadedAndRemovedInSameRound: false,
                carriedFromPreviousRound: false,
                carriedToNextRound: true,
              },
            ],
            counts: {
              arrived: 4,
              departed: 3,
              loadedAndRemoved: 3,
              carriedOut: 1,
              userLoads: 2,
              automaticLoads: 2,
              repeatedLoads: 0,
              firstUses: 1,
            },
          },
        ],
        unfinished: {
          round: 2,
          completed: false,
          arrived: [
            {
              item: toolAlpha,
              lifetime: 2,
              cause: "automatic",
              loadedRound: 2,
              unloadedRound: null,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: false,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          departed: [
            {
              item: skillAlpha,
              lifetime: 3,
              cause: "automatic",
              loadedRound: 1,
              unloadedRound: 2,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: false,
              carriedFromPreviousRound: true,
              carriedToNextRound: false,
            },
          ],
          loadedAndRemoved: [],
          carriedOut: [
            {
              item: toolAlpha,
              lifetime: 2,
              cause: "automatic",
              loadedRound: 2,
              unloadedRound: null,
              usedInSession: true,
              repeatedLoadCount: 0,
              loadedAndRemovedInSameRound: false,
              carriedFromPreviousRound: false,
              carriedToNextRound: false,
            },
          ],
          counts: {
            arrived: 1,
            departed: 1,
            loadedAndRemoved: 0,
            carriedOut: 1,
            userLoads: 0,
            automaticLoads: 1,
            repeatedLoads: 0,
            firstUses: 1,
          },
        },
      },
    },
  ];

  let store = await openStore();
  let expectedRecordCount = 0;

  for (const step of steps) {
    const recorded = await store.record(step.input);
    if (step.expectNull) {
      assert.equal(recorded, null, step.name);
    } else {
      assert.notEqual(recorded, null, step.name);
      expectedRecordCount += 1;
    }

    const inMemorySummary = summarizeRoundItemTurnover(store.list());

    // Reopen the store between every transition to verify full replay fidelity.
    store = await openStore();
    const replayedSummary = summarizeRoundItemTurnover(store.list());
    assert.deepEqual(replayedSummary, inMemorySummary, step.name);

    if (step.expectedSummary !== null) {
      assert.deepEqual(replayedSummary, step.expectedSummary, step.name);
    }
  }

  const raw = await readFile(filePath, "utf8");
  const records = parseJsonlRecords(raw);
  assert.equal(records.length, expectedRecordCount);
  assertMetadataOnlyRecords(records);
});

test("records first use in a later lifetime after unused unload and reload cycles in one round", async (t) => {
  const root = await createTempRoot(t, "event-round-lifetime-later-use-");
  const files = createTempEventFiles();
  const clock = createClock();
  const sessionId = "lifetime-replay-later-first-use";
  const filePath = sessionFilePath(root, sessionId);

  const belt = { kind: "belt", id: "release-check" };

  let store = await openSessionEvents({ root, sessionId, files, now: clock });

  // Lifetime 1: user load and unload without use
  await store.record({ type: "load", item: belt, cause: "user" });
  store = await openSessionEvents({ root, sessionId, files, now: clock });
  await store.record({ type: "unload", item: belt });
  store = await openSessionEvents({ root, sessionId, files, now: clock });

  // Lifetime 2: unused middle automatic reload and unload
  await store.record({ type: "load", item: belt, cause: "automatic" });
  store = await openSessionEvents({ root, sessionId, files, now: clock });
  await store.record({ type: "unload", item: belt });
  store = await openSessionEvents({ root, sessionId, files, now: clock });

  // Lifetime 3: automatic reload, first use, repeated use (null), left loaded at round end
  await store.record({ type: "load", item: belt, cause: "automatic" });
  store = await openSessionEvents({ root, sessionId, files, now: clock });
  const firstUse = await store.record({ type: "use", item: belt });
  assert.notEqual(firstUse, null);
  store = await openSessionEvents({ root, sessionId, files, now: clock });
  const repeatedUse = await store.record({ type: "use", item: belt });
  assert.equal(repeatedUse, null);
  store = await openSessionEvents({ root, sessionId, files, now: clock });
  await store.record({ type: "round-end" });
  store = await openSessionEvents({ root, sessionId, files, now: clock });

  assert.deepEqual(summarizeRoundItemTurnover(store.list()), {
    completedRounds: 1,
    currentRound: 2,
    rounds: [
      {
        round: 1,
        completed: true,
        arrived: [
          {
            item: belt,
            lifetime: 1,
            cause: "user",
            loadedRound: 1,
            unloadedRound: 1,
            usedInSession: false,
            repeatedLoadCount: 0,
            loadedAndRemovedInSameRound: true,
            carriedFromPreviousRound: false,
            carriedToNextRound: false,
          },
          {
            item: belt,
            lifetime: 2,
            cause: "automatic",
            loadedRound: 1,
            unloadedRound: 1,
            usedInSession: false,
            repeatedLoadCount: 0,
            loadedAndRemovedInSameRound: true,
            carriedFromPreviousRound: false,
            carriedToNextRound: false,
          },
          {
            item: belt,
            lifetime: 3,
            cause: "automatic",
            loadedRound: 1,
            unloadedRound: null,
            usedInSession: true,
            repeatedLoadCount: 0,
            loadedAndRemovedInSameRound: false,
            carriedFromPreviousRound: false,
            carriedToNextRound: true,
          },
        ],
        departed: [
          {
            item: belt,
            lifetime: 1,
            cause: "user",
            loadedRound: 1,
            unloadedRound: 1,
            usedInSession: false,
            repeatedLoadCount: 0,
            loadedAndRemovedInSameRound: true,
            carriedFromPreviousRound: false,
            carriedToNextRound: false,
          },
          {
            item: belt,
            lifetime: 2,
            cause: "automatic",
            loadedRound: 1,
            unloadedRound: 1,
            usedInSession: false,
            repeatedLoadCount: 0,
            loadedAndRemovedInSameRound: true,
            carriedFromPreviousRound: false,
            carriedToNextRound: false,
          },
        ],
        loadedAndRemoved: [
          {
            item: belt,
            lifetime: 1,
            cause: "user",
            loadedRound: 1,
            unloadedRound: 1,
            usedInSession: false,
            repeatedLoadCount: 0,
            loadedAndRemovedInSameRound: true,
            carriedFromPreviousRound: false,
            carriedToNextRound: false,
          },
          {
            item: belt,
            lifetime: 2,
            cause: "automatic",
            loadedRound: 1,
            unloadedRound: 1,
            usedInSession: false,
            repeatedLoadCount: 0,
            loadedAndRemovedInSameRound: true,
            carriedFromPreviousRound: false,
            carriedToNextRound: false,
          },
        ],
        carriedOut: [
          {
            item: belt,
            lifetime: 3,
            cause: "automatic",
            loadedRound: 1,
            unloadedRound: null,
            usedInSession: true,
            repeatedLoadCount: 0,
            loadedAndRemovedInSameRound: false,
            carriedFromPreviousRound: false,
            carriedToNextRound: true,
          },
        ],
        counts: {
          arrived: 3,
          departed: 2,
          loadedAndRemoved: 2,
          carriedOut: 1,
          userLoads: 1,
          automaticLoads: 2,
          repeatedLoads: 0,
          firstUses: 1,
        },
      },
    ],
    unfinished: null,
  });

  const records = parseJsonlRecords(await readFile(filePath, "utf8"));
  assert.equal(records.length, 7);
  assertMetadataOnlyRecords(records);
});

test("refused use-while-unloaded and metadata-breaking events leave persisted history unchanged", async (t) => {
  const root = await createTempRoot(t, "event-round-lifetime-refusals-");
  const files = createTempEventFiles();
  const clock = createClock();
  const sessionId = "lifetime-replay-refusals";
  const filePath = sessionFilePath(root, sessionId);

  const item = { kind: "skill", id: "guarded" };

  let store = await openSessionEvents({ root, sessionId, files, now: clock });
  await assert.rejects(
    store.record({ type: "use", item }),
    /Cannot use an item that is not loaded/,
  );
  await assert.rejects(
    store.record({ type: "load", item, cause: "user", text: "private note" }),
    TypeError,
  );

  await store.record({ type: "load", item, cause: "user" });
  await store.record({ type: "unload", item });
  const rawBeforeRefusal = await readFile(filePath, "utf8");
  const summaryBeforeRefusal = summarizeRoundItemTurnover(store.list());

  await assert.rejects(
    store.record({ type: "use", item }),
    /Cannot use an item that is not loaded/,
  );

  store = await openSessionEvents({ root, sessionId, files, now: clock });
  assert.equal(await readFile(filePath, "utf8"), rawBeforeRefusal);
  assert.deepEqual(
    summarizeRoundItemTurnover(store.list()),
    summaryBeforeRefusal,
  );
  assertMetadataOnlyRecords(parseJsonlRecords(rawBeforeRefusal));
});
