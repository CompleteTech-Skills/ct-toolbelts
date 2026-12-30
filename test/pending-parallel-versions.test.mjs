import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createWaitingQueueReopen } from "../packages/core/src/waiting-queue-reopen.ts";
import {
  agentWaitingMessage,
  createWaitingRequests,
} from "../packages/core/src/waiting-requests.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  OPEN_PENDING_REQUEST_ACTION,
  CANCEL_PENDING_REQUESTS_ACTION,
  listPendingRequests,
  pendingRequestReviewView,
  readPendingRequestSelection,
} from "../packages/picker/src/pending-request-review.ts";
import { createReopenedPendingNavigation } from "../packages/picker/src/reopened-pending-navigation.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

function makeClock(start = "2026-12-30T10:00:00.000Z") {
  let time = Date.parse(start);
  return {
    now: () => new Date(time),
    advanceMs(ms) {
      time += ms;
    },
  };
}

function makeIds(prefix = "parallel") {
  let count = 0;
  return () => `${prefix}-${++count}`;
}

/** Simple single-process file-backed SettingsFiles fixture in an isolated temp folder. */
async function createFixtureStorage() {
  const rawDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "ct-pending-parallel-"),
  );
  const dir = await fs.realpath(rawDir);
  const filePath = path.join(dir, "waiting.json");
  const locks = new Map();

  const files = {
    async read(targetPath) {
      try {
        return await fs.readFile(targetPath, "utf8");
      } catch (error) {
        if (error && error.code === "ENOENT") return null;
        throw error;
      }
    },
    async replace(targetPath, text) {
      await fs.writeFile(targetPath, text, "utf8");
    },
    async withLock(targetPath, action) {
      const previous = locks.get(targetPath) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(targetPath, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(targetPath) === current) locks.delete(targetPath);
        release();
      }
    },
  };

  async function readEnvelope() {
    const raw = await files.read(filePath);
    if (raw === null) return null;
    return JSON.parse(raw);
  }

  async function writeEnvelope(snapshot) {
    await files.replace(
      filePath,
      JSON.stringify({ format: 1, value: snapshot }) + "\n",
    );
  }

  async function cleanup() {
    await fs.rm(dir, { recursive: true, force: true });
  }

  return { filePath, files, readEnvelope, writeEnvelope, cleanup };
}

function beltRequest(overrides) {
  return {
    kind: "approval",
    itemId: "belt:release-helper",
    itemName: "Release Helper",
    version: "1.0.0",
    operation: "download",
    reason: "Download of version 1.0.0 needs approval",
    ...overrides,
  };
}

async function seedOverlappingRequests(storage, clock) {
  const queue = createWaitingQueueReopen({
    path: storage.filePath,
    files: storage.files,
    now: clock.now,
    newId: makeIds("seed"),
  });

  const v1Download = await queue.add(
    beltRequest({
      version: "1.0.0",
      operation: "download",
      reason: "Download of Release Helper 1.0.0 needs approval",
    }),
  );
  clock.advanceMs(60_000);

  const v1Load = await queue.add(
    beltRequest({
      version: "1.0.0",
      operation: "load",
      reason: "Loading Release Helper 1.0.0 needs approval",
    }),
  );
  clock.advanceMs(60_000);

  const v2Load = await queue.add(
    beltRequest({
      version: "2.0.0",
      operation: "load",
      reason: "Loading Release Helper 2.0.0 needs approval",
    }),
  );
  clock.advanceMs(60_000);

  const v2Score = await queue.add(
    beltRequest({
      kind: "score",
      version: "2.0.0",
      operation: "load",
      reason: "Load score is 85/100 (limit 75) for Release Helper 2.0.0",
    }),
  );

  return { v1Download, v1Load, v2Load, v2Score };
}

test("reopens overlapping versions, operations, and score wait from fixture storage", async () => {
  const storage = await createFixtureStorage();
  try {
    const clock = makeClock();
    const { v1Download, v1Load, v2Load, v2Score } =
      await seedOverlappingRequests(storage, clock);

    // Confirm all four requests got distinct identifiers.
    assert.equal(
      new Set([v1Download.id, v1Load.id, v2Load.id, v2Score.id]).size,
      4,
    );

    // Reopen through a fresh handle backed by the same fixture storage.
    const reopened = createWaitingQueueReopen({
      path: storage.filePath,
      files: storage.files,
      now: () => new Date("2026-12-30T14:00:00.000Z"),
      newId: makeIds("reopen"),
    });
    const nav = createReopenedPendingNavigation(reopened);

    const opened = await nav.open();
    assert.equal(opened.status, "ready");
    assert.deepEqual(accessibilityProblems(opened.view), []);

    const html = renderNodes(opened.view.body);
    assert.match(html, /Unanswered requests: 4/);
    assert.match(html, /Download: Release Helper \(1\.0\.0\)/);
    assert.match(html, /Load: Release Helper \(1\.0\.0\)/);
    assert.match(html, /Load: Release Helper \(2\.0\.0\)/);
    assert.match(html, /Download of Release Helper 1\.0\.0 needs approval/);
    assert.match(html, /Loading Release Helper 1\.0\.0 needs approval/);
    assert.match(html, /Loading Release Helper 2\.0\.0 needs approval/);
    assert.match(
      html,
      /Load score is 85\/100 \(limit 75\) for Release Helper 2\.0\.0/,
    );
    for (const req of [v1Download, v1Load, v2Load, v2Score]) {
      assert.ok(html.includes(`name="requestId" value="${req.id}"`));
    }
    assert.match(renderPage(opened.view), /<title>Pending requests<\/title>/);

    // Navigate to each request individually and verify exact identity is preserved.
    for (const expected of [v1Download, v1Load, v2Load, v2Score]) {
      const selected = await nav.select({
        action: [OPEN_PENDING_REQUEST_ACTION],
        requestId: [expected.id],
      });
      assert.equal(selected.status, "open");
      assert.deepEqual(selected.request, expected);
      assert.equal(selected.request.status, "waiting");
      assert.equal(selected.request.answeredAt, null);
      assert.equal(Object.isFrozen(selected.request), true);
    }

    // Cancelling navigation leaves all four entries waiting.
    const cancelled = await nav.select({
      action: [CANCEL_PENDING_REQUESTS_ACTION],
    });
    assert.equal(cancelled.status, "cancelled");
    assert.equal((await reopened.list()).length, 4);
  } finally {
    await storage.cleanup();
  }
});

test("declining one request leaves the other overlapping entries intact across reopen", async () => {
  const storage = await createFixtureStorage();
  try {
    const clock = makeClock();
    const { v1Download, v1Load, v2Load, v2Score } =
      await seedOverlappingRequests(storage, clock);

    // Reopen snapshot into the core queue to apply a single decline.
    const envelope = await storage.readEnvelope();
    const declineClock = makeClock("2026-12-30T15:00:00.000Z");
    const coreQueue = createWaitingRequests({
      now: declineClock.now,
      newId: makeIds("decline"),
      saved: envelope.value,
    });

    // Agent attempts to decline are refused with no side effects.
    assert.deepEqual(coreQueue.answer(v1Download.id, "no", "agent"), {
      status: "refused",
    });
    assert.equal(
      coreQueue.list().find((entry) => entry.id === v1Download.id).status,
      "waiting",
    );

    // Person declines only the v1.0.0 download approval request.
    assert.deepEqual(coreQueue.answer(v1Download.id, "no", "person"), {
      status: "answered",
    });

    // Persist updated waiting-only snapshot back to fixture storage.
    await storage.writeEnvelope(coreQueue.snapshot());

    // Reopen again from fixture storage and verify rendered picker state.
    const reopened = createWaitingQueueReopen({
      path: storage.filePath,
      files: storage.files,
      now: () => new Date("2026-12-30T16:00:00.000Z"),
      newId: makeIds("after"),
    });
    const nav = createReopenedPendingNavigation(reopened);

    const viewResult = await nav.open();
    assert.equal(viewResult.status, "ready");
    assert.deepEqual(accessibilityProblems(viewResult.view), []);

    const html = renderNodes(viewResult.view.body);
    assert.match(html, /Unanswered requests: 3/);
    assert.ok(!html.includes(`value="${v1Download.id}"`));
    assert.doesNotMatch(
      html,
      /Download of Release Helper 1\.0\.0 needs approval/,
    );

    // Selecting the declined ID refreshes the list as stale/missing.
    const stale = await nav.select({
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [v1Download.id],
    });
    assert.equal(stale.status, "refreshed");
    assert.equal(stale.reason, "stale-or-missing");
    assert.deepEqual(accessibilityProblems(stale.view), []);

    // Verify all remaining entries kept their exact original IDs, reasons, and waiting status.
    const remaining = await reopened.list();
    assert.deepEqual(remaining, [v1Load, v2Load, v2Score]);
    for (const expected of [v1Load, v2Load, v2Score]) {
      assert.ok(html.includes(`value="${expected.id}"`));
      const reopenedSelection = readPendingRequestSelection(
        {
          action: [OPEN_PENDING_REQUEST_ACTION],
          requestId: [expected.id],
        },
        { list: () => remaining },
      );
      assert.equal(reopenedSelection.status, "open");
      assert.deepEqual(reopenedSelection.request, expected);
      assert.equal(reopenedSelection.request.status, "waiting");
      assert.equal(reopenedSelection.request.answeredAt, null);
    }

    // Confirm pending list ordering is deterministic and read-only view matches.
    const pendingList = listPendingRequests({ list: () => remaining });
    assert.deepEqual(
      pendingList.map((entry) => entry.id),
      [v1Load.id, v2Load.id, v2Score.id],
    );
    const reviewHtml = renderNodes(
      pendingRequestReviewView({ list: () => remaining }).body,
    );
    assert.match(reviewHtml, /Unanswered requests: 3/);
    assert.ok(!reviewHtml.includes(`value="${v1Download.id}"`));
  } finally {
    await storage.cleanup();
  }
});

test("repeated identical request deduplicates while waiting and asks again after decline", async () => {
  const storage = await createFixtureStorage();
  try {
    const clock = makeClock();
    const { v1Download, v1Load, v2Load, v2Score } =
      await seedOverlappingRequests(storage, clock);

    const reopened = createWaitingQueueReopen({
      path: storage.filePath,
      files: storage.files,
      now: () => new Date("2026-12-30T14:30:00.000Z"),
      newId: makeIds("dup"),
    });

    // Identical tuple (kind, itemId, version, operation) deduplicates even with new name/reason.
    const duplicate = await reopened.add(
      beltRequest({
        version: "2.0.0",
        operation: "load",
        itemName: "Release Helper Renamed",
        reason: "Repeated load request for 2.0.0",
      }),
    );
    assert.deepEqual(duplicate, v2Load);
    assert.equal((await reopened.list()).length, 4);

    // Distinct tuple for the same version (score vs approval) stays separate.
    const scoreDuplicate = await reopened.add(
      beltRequest({
        kind: "score",
        version: "2.0.0",
        operation: "load",
        reason: "Repeated score wait",
      }),
    );
    assert.deepEqual(scoreDuplicate, v2Score);
    assert.equal((await reopened.list()).length, 4);

    // Decline only v1.0.0 download, persist, then re-request the same tuple.
    const envelope = await storage.readEnvelope();
    const coreQueue = createWaitingRequests({
      now: () => new Date("2026-12-30T15:00:00.000Z"),
      newId: makeIds("decline"),
      saved: envelope.value,
    });
    assert.deepEqual(coreQueue.answer(v1Download.id, "no", "person"), {
      status: "answered",
    });
    await storage.writeEnvelope(coreQueue.snapshot());

    const reasked = await reopened.add(
      beltRequest({
        version: "1.0.0",
        operation: "download",
        reason: "Asked again after earlier decline",
      }),
    );
    assert.notEqual(reasked.id, v1Download.id);
    assert.equal(reasked.status, "waiting");
    assert.equal(reasked.reason, "Asked again after earlier decline");

    const finalList = await reopened.list();
    assert.deepEqual(
      finalList.map((entry) => entry.id),
      [v1Load.id, v2Load.id, v2Score.id, reasked.id],
    );
  } finally {
    await storage.cleanup();
  }
});

test("agent waiting message identifies the item and reports waiting state without claiming approval", async () => {
  const storage = await createFixtureStorage();
  try {
    const clock = makeClock();
    const { v1Download, v2Load, v2Score } = await seedOverlappingRequests(
      storage,
      clock,
    );

    const reopened = createWaitingQueueReopen({
      path: storage.filePath,
      files: storage.files,
      now: () => new Date("2026-12-30T16:00:00.000Z"),
      newId: makeIds("msg"),
    });

    for (const req of [v1Download, v2Load, v2Score]) {
      const fromStorage = await reopened.agentWaitingMessage(req.id);
      const direct = agentWaitingMessage(req);
      assert.equal(fromStorage, direct);
      assert.match(fromStorage, /Release Helper/);
      assert.match(fromStorage, /waiting for the user/i);
      assert.match(fromStorage, /not loaded/i);
      assert.match(fromStorage, /do not treat it as approved/i);
      assert.match(fromStorage, /carry on with other work/i);
    }

    // Current agentWaitingMessage contract only embeds itemName, not request.version.
    // When itemName itself carries the version, the message preserves that version string.
    const versionedNameMsg = agentWaitingMessage({
      ...v2Load,
      itemName: "Release Helper 2.0.0",
    });
    assert.match(versionedNameMsg, /Release Helper 2\.0\.0/);
    assert.doesNotMatch(versionedNameMsg, /1\.0\.0/);

    assert.equal(await reopened.agentWaitingMessage("missing-id"), undefined);
  } finally {
    await storage.cleanup();
  }
});
