import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createEventItemRoundSeek } from "../packages/core/src/event-item-round-seek.ts";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const baseTime = Date.parse("2026-12-30T12:00:00.000Z");

async function createLogFixture(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-openings-resume-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  let tick = 0;
  const now = () => new Date(baseTime + tick++ * 1000);
  const sessionId = "synthetic-session-001";

  function openLog() {
    const files = nodeEventFiles();
    // Directory privacy checks require POSIX permissions.
    if (process.platform === "win32") {
      files.mkdir = async (path) => {
        await mkdir(path, { recursive: true });
      };
    }
    return openSessionEvents({ root, sessionId, files, now });
  }

  async function reopenAndVerify(expectedCount) {
    const reopened = await openLog();
    const history = reopened.list();
    assert.equal(history.length, expectedCount);

    const names = await readdir(root);
    assert.equal(names.length, 1);
    assert.match(names[0], /\.jsonl$/);
    const raw = await readFile(join(root, names[0]), "utf8");
    const rows = raw
      .trimEnd()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    assert.deepEqual(rows, history);

    for (const event of history) {
      if (event.type === "round-end") {
        assert.deepEqual(Object.keys(event).sort(), ["round", "time", "type"]);
      } else if (event.type === "load") {
        assert.deepEqual(Object.keys(event).sort(), [
          "cause",
          "item",
          "round",
          "time",
          "type",
        ]);
        assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
      } else {
        assert.deepEqual(Object.keys(event).sort(), [
          "item",
          "round",
          "time",
          "type",
        ]);
        assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
      }
    }

    return { log: reopened, history };
  }

  return { openLog, reopenAndVerify };
}

function assertEntryMatchesSeek(history, seek, entry, maxRoundExclusive) {
  const origin = history[entry.eventPosition];
  assert.ok(origin);
  assert.equal(origin.type, "load");
  assert.deepEqual(origin.item, entry.item);
  assert.equal(origin.cause, entry.cause);

  const byLoad = seek.previous(entry.item, maxRoundExclusive, {
    action: "load",
  });
  assert.notEqual(byLoad.status, "missing");
  assert.equal(byLoad.round, origin.round);
  assert.deepEqual(byLoad.events.at(-1), origin);

  const byCause = seek.previous(entry.item, maxRoundExclusive, {
    action: "load",
    cause: entry.cause,
  });
  assert.notEqual(byCause.status, "missing");
  assert.equal(byCause.round, origin.round);
  assert.deepEqual(byCause.events.at(-1), origin);
}

test("replayRoundOpeningState matches item-specific seek results across reopened round boundaries", async (t) => {
  const { openLog, reopenAndVerify } = await createLogFixture(t);
  const primary = { kind: "skill", id: "item-001" };
  const secondary = { kind: "tool", id: "item-002" };

  // Round 1: user load, first use, end.
  let log = await openLog();
  await log.record({ type: "load", item: primary, cause: "user" });
  await log.record({ type: "use", item: primary });
  await log.record({ type: "round-end" });

  let { log: reopened, history } = await reopenAndVerify(3);
  let seek = createEventItemRoundSeek(history);
  const round1AtBoundary1 = replayRoundOpeningState(history, 1);
  assert.deepEqual(round1AtBoundary1, {
    round: 1,
    completed: true,
    opening: [],
    added: [{ item: primary, eventPosition: 0, cause: "user" }],
    closing: [{ item: primary, eventPosition: 0, cause: "user" }],
  });
  assert.deepEqual(
    replayRoundOpeningState(history, 2).opening,
    round1AtBoundary1.closing,
  );
  assertEntryMatchesSeek(history, seek, round1AtBoundary1.closing[0], 2);
  assert.deepEqual(seek.previous(primary, 2, { action: "first-use" }), {
    status: "completed",
    round: 1,
    events: [history[1]],
  });
  assert.deepEqual(seek.previous(secondary, 2), { status: "missing" });

  // Round 2: empty completed round.
  await reopened.record({ type: "round-end" });
  ({ log: reopened, history } = await reopenAndVerify(4));
  seek = createEventItemRoundSeek(history);
  const round2AtBoundary2 = replayRoundOpeningState(history, 2);
  assert.deepEqual(round2AtBoundary2, {
    round: 2,
    completed: true,
    opening: [{ item: primary, eventPosition: 0, cause: "user" }],
    added: [],
    closing: [{ item: primary, eventPosition: 0, cause: "user" }],
  });
  assert.deepEqual(
    replayRoundOpeningState(history, 1).closing,
    round2AtBoundary2.opening,
  );
  assertEntryMatchesSeek(history, seek, round2AtBoundary2.opening[0], 2);
  assertEntryMatchesSeek(history, seek, round2AtBoundary2.closing[0], 3);
  assert.deepEqual(seek.next(primary, 1), { status: "missing" });

  // Round 3: removal followed by automatic reload, end.
  await reopened.record({ type: "unload", item: primary });
  await reopened.record({ type: "load", item: primary, cause: "automatic" });
  await reopened.record({ type: "round-end" });
  ({ log: reopened, history } = await reopenAndVerify(7));
  seek = createEventItemRoundSeek(history);
  const round3AtBoundary3 = replayRoundOpeningState(history, 3);
  assert.deepEqual(round3AtBoundary3, {
    round: 3,
    completed: true,
    opening: [{ item: primary, eventPosition: 0, cause: "user" }],
    added: [],
    closing: [{ item: primary, eventPosition: 5, cause: "automatic" }],
  });
  assert.deepEqual(
    replayRoundOpeningState(history, 2).closing,
    round3AtBoundary3.opening,
  );
  assertEntryMatchesSeek(history, seek, round3AtBoundary3.opening[0], 3);
  assertEntryMatchesSeek(history, seek, round3AtBoundary3.closing[0], 4);
  assert.deepEqual(seek.previous(primary, 4, { action: "unload" }), {
    status: "completed",
    round: 3,
    events: [history[4]],
  });
  assert.deepEqual(
    seek.previous(primary, 4, { action: "load", cause: "automatic" }),
    {
      status: "completed",
      round: 3,
      events: [history[5]],
    },
  );
  assert.deepEqual(
    seek.previous(primary, 3, { action: "load", cause: "user" }),
    {
      status: "completed",
      round: 1,
      events: [history[0]],
    },
  );

  // Round 4: unfinished round with another first use.
  await reopened.record({ type: "load", item: secondary, cause: "user" });
  await reopened.record({ type: "use", item: secondary });
  ({ log: reopened, history } = await reopenAndVerify(9));
  seek = createEventItemRoundSeek(history);
  const round4Unfinished = replayRoundOpeningState(history, 4);
  assert.deepEqual(round4Unfinished, {
    round: 4,
    completed: false,
    opening: [{ item: primary, eventPosition: 5, cause: "automatic" }],
    added: [{ item: secondary, eventPosition: 7, cause: "user" }],
    closing: [
      { item: primary, eventPosition: 5, cause: "automatic" },
      { item: secondary, eventPosition: 7, cause: "user" },
    ],
  });
  assert.deepEqual(
    replayRoundOpeningState(history, 3).closing,
    round4Unfinished.opening,
  );
  assertEntryMatchesSeek(history, seek, round4Unfinished.opening[0], 4);
  assertEntryMatchesSeek(history, seek, round4Unfinished.added[0], 5);
  assert.deepEqual(seek.next(secondary, 0, { action: "first-use" }), {
    status: "unfinished",
    round: 4,
    events: [history[8]],
  });
  assert.deepEqual(seek.next(primary, 2, { action: "load" }), {
    status: "completed",
    round: 3,
    events: [history[5]],
  });

  // Snapshot completed prefixes before finishing round 4.
  const prefixEventsBeforeFinish = history.slice(0, 7);
  const completedPrefixesBefore = [1, 2, 3].map((round) =>
    replayRoundOpeningState(history, round),
  );

  // Finish round 4 and verify earlier completed prefixes remain stable.
  await reopened.record({ type: "round-end" });
  ({ history } = await reopenAndVerify(10));
  seek = createEventItemRoundSeek(history);

  assert.deepEqual(history.slice(0, 7), prefixEventsBeforeFinish);
  assert.deepEqual(
    [1, 2, 3].map((round) => replayRoundOpeningState(history, round)),
    completedPrefixesBefore,
  );

  const round4Completed = replayRoundOpeningState(history, 4);
  assert.deepEqual(round4Completed, {
    ...round4Unfinished,
    completed: true,
  });
  assert.deepEqual(seek.next(secondary, 0, { action: "first-use" }), {
    status: "completed",
    round: 4,
    events: [history[8]],
  });
  for (const entry of round4Completed.closing) {
    assertEntryMatchesSeek(history, seek, entry, 5);
  }
  assert.deepEqual(
    replayRoundOpeningState(history, 4).closing,
    replayRoundOpeningState(history, 5).opening,
  );
  assert.deepEqual(replayRoundOpeningState(history, 5), {
    round: 5,
    completed: false,
    opening: round4Completed.closing,
    added: [],
    closing: round4Completed.closing,
  });
});
