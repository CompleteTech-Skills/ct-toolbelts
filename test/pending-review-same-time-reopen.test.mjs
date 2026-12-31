import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { nodeSettingsFiles } from "../packages/core/src/settings-file.ts";
import { createWaitingQueueReopen } from "../packages/core/src/waiting-queue-reopen.ts";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  listPendingRequests,
  pendingRequestReviewView,
  readPendingRequestSelection,
} from "../packages/picker/src/pending-request-review.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const FROZEN_TIME = "2026-12-30T10:00:00.000Z";
const LATER_TIME = "2026-12-30T12:00:00.000Z";

function fixedClock(iso = FROZEN_TIME) {
  const timestamp = Date.parse(iso);
  return () => new Date(timestamp);
}

function makeIds(prefix) {
  let count = 0;
  return () => `${prefix}-${++count}`;
}

function decodeHtmlEntities(value) {
  return value.replace(
    /&(amp|lt|gt|quot|#39);/g,
    (_, entity) =>
      ({
        amp: "&",
        lt: "<",
        gt: ">",
        quot: '"',
        "#39": "'",
      })[entity],
  );
}

function extractRenderedForms(html) {
  const forms = [];
  const formPattern = /<form\b[^>]*>([\s\S]*?)<\/form>/g;
  for (const match of html.matchAll(formPattern)) {
    const inner = match[1];
    const values = {};
    const inputPattern =
      /<input\b[^>]*type="hidden"[^>]*name="([^"]*)"[^>]*value="([^"]*)"[^>]*>/g;
    for (const inputMatch of inner.matchAll(inputPattern)) {
      const name = decodeHtmlEntities(inputMatch[1]);
      const value = decodeHtmlEntities(inputMatch[2]);
      if (!Object.hasOwn(values, name)) {
        values[name] = [];
      }
      values[name].push(value);
    }
    const buttonMatch = inner.match(/<button\b[^>]*>([\s\S]*?)<\/button>/);
    const buttonText = buttonMatch
      ? decodeHtmlEntities(buttonMatch[1].replace(/<[^>]+>/g, "")).trim()
      : "";
    forms.push({ values, buttonText });
  }
  return forms;
}

function extractRequestRows(html) {
  const rows = [];
  const sectionPattern = /<section\b[^>]*>([\s\S]*?)<\/section>/g;
  for (const match of html.matchAll(sectionPattern)) {
    const sectionHtml = match[1];
    const headingMatch = sectionHtml.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/);
    const heading = headingMatch ? decodeHtmlEntities(headingMatch[1]) : "";
    const fields = {};
    const pairPattern =
      /<dt\b[^>]*>([\s\S]*?)<\/dt><dd\b[^>]*>([\s\S]*?)<\/dd>/g;
    for (const pair of sectionHtml.matchAll(pairPattern)) {
      fields[decodeHtmlEntities(pair[1])] = decodeHtmlEntities(pair[2]);
    }
    const forms = extractRenderedForms(sectionHtml);
    assert.equal(forms.length, 1, "each request row must render one form");
    rows.push({ heading, fields, form: forms[0] });
  }
  return rows;
}

function findCancelForm(html) {
  const cancelForms = extractRenderedForms(html).filter(
    (form) =>
      Array.isArray(form.values.action) &&
      form.values.action.length === 1 &&
      form.values.action[0] === CANCEL_PENDING_REQUESTS_ACTION,
  );
  assert.equal(cancelForms.length, 1, "view must render one cancel form");
  return cancelForms[0];
}

function snapshotTuple(entries) {
  return [...entries]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((entry) => [
      entry.id,
      entry.itemId,
      entry.itemName,
      entry.version,
      entry.operation,
      entry.reason,
      entry.askedAt,
      entry.status,
      entry.answeredAt,
    ]);
}

function sameTimeInputs() {
  return [
    {
      kind: "approval",
      itemId: "skill:alpha",
      itemName: "Shared Skill",
      version: "1.0.0",
      operation: "download",
      reason: "Download of alpha requires human review",
    },
    {
      kind: "approval",
      itemId: "skill:alpha",
      itemName: "Shared Skill",
      version: "1.0.0",
      operation: "load",
      reason: "Load of alpha requires human review",
    },
    {
      kind: "approval",
      itemId: "skill:beta",
      itemName: "Shared Skill",
      version: "1.0.0",
      operation: "download",
      reason: "Download of beta requires human review",
    },
  ];
}

async function createTempQueuePath(t) {
  const rawDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "ct-pending-same-time-"),
  );
  const dir = await fs.realpath(rawDir);
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return path.join(dir, "waiting.json");
}

test("same-time requests with identical name and version survive serialization independent of row order", () => {
  const initialQueue = createWaitingRequests({
    now: fixedClock(FROZEN_TIME),
    newId: makeIds("same-time"),
  });
  const inputs = sameTimeInputs();
  const created = inputs.map((input) => initialQueue.add(input));

  assert.equal(new Set(created.map((entry) => entry.id)).size, 3);
  for (const entry of created) {
    assert.equal(entry.askedAt, FROZEN_TIME);
    assert.equal(entry.itemName, "Shared Skill");
    assert.equal(entry.version, "1.0.0");
    assert.equal(entry.status, "waiting");
    assert.equal(entry.answeredAt, null);
  }

  const serialized = JSON.stringify(initialQueue.snapshot());
  const parsedForward = JSON.parse(serialized);
  const parsedReversed = {
    ...JSON.parse(serialized),
    requests: [...JSON.parse(serialized).requests].reverse(),
  };
  const parsedRotated = {
    ...JSON.parse(serialized),
    requests: [
      parsedForward.requests[2],
      parsedForward.requests[0],
      parsedForward.requests[1],
    ],
  };

  const reopenedForward = createWaitingRequests({
    now: fixedClock(LATER_TIME),
    newId: makeIds("fwd"),
    saved: parsedForward,
  });
  const reopenedReversed = createWaitingRequests({
    now: fixedClock(LATER_TIME),
    newId: makeIds("rev"),
    saved: parsedReversed,
  });
  const reopenedRotated = createWaitingRequests({
    now: fixedClock(LATER_TIME),
    newId: makeIds("rot"),
    saved: parsedRotated,
  });

  const orderedIds = created.map((entry) => entry.id).sort();
  let baselineRows = null;

  for (const reopened of [reopenedForward, reopenedReversed, reopenedRotated]) {
    assert.deepEqual(
      listPendingRequests(reopened).map((entry) => entry.id),
      orderedIds,
    );

    const view = pendingRequestReviewView(reopened);
    assert.deepEqual(accessibilityProblems(view), []);
    const html = renderNodes(view.body);
    assert.match(html, /Unanswered requests: 3/);

    const rows = extractRequestRows(html);
    assert.equal(rows.length, 3);
    assert.equal(new Set(rows.map((row) => row.heading)).size, 3);
    assert.equal(new Set(rows.map((row) => row.form.buttonText)).size, 3);
    assert.deepEqual(
      rows.map((row) => row.form.values.requestId[0]),
      orderedIds,
    );

    if (baselineRows === null) {
      baselineRows = rows;
    } else {
      assert.deepEqual(rows, baselineRows);
    }

    // Navigate from each rendered row to its detail through the picker selection reader.
    for (const row of rows) {
      assert.deepEqual(row.form.values.action, [OPEN_PENDING_REQUEST_ACTION]);
      const expected = created.find(
        (entry) => entry.id === row.form.values.requestId[0],
      );
      assert.ok(expected);

      const selected = readPendingRequestSelection(row.form.values, reopened);
      assert.equal(selected.status, "open");
      assert.equal(Object.isFrozen(selected.request), true);
      assert.deepEqual(selected.request, expected);
    }

    // Viewing and cancelling leave every unanswered request waiting.
    const cancelled = readPendingRequestSelection(
      findCancelForm(html).values,
      reopened,
    );
    assert.equal(cancelled.status, "cancelled");
    assert.deepEqual(accessibilityProblems(cancelled.view), []);
    assert.match(renderNodes(cancelled.view.body), /Unanswered requests: 3/);

    assert.deepEqual(snapshotTuple(reopened.list()), snapshotTuple(created));
    assert.ok(reopened.list().every((entry) => entry.status === "waiting"));
  }
});

test("retrying original selections after a later snapshot refuses one never selects a neighbor", () => {
  const initialQueue = createWaitingRequests({
    now: fixedClock(FROZEN_TIME),
    newId: makeIds("retry"),
  });
  const [alphaDownload, alphaLoad, betaDownload] = sameTimeInputs().map(
    (input) => initialQueue.add(input),
  );

  // Reopen from the serialized queue and capture the original rendered form selections.
  const reopened = createWaitingRequests({
    now: fixedClock(LATER_TIME),
    newId: makeIds("reopened"),
    saved: JSON.parse(JSON.stringify(initialQueue.snapshot())),
  });
  const originalView = pendingRequestReviewView(reopened);
  assert.deepEqual(accessibilityProblems(originalView), []);
  const originalHtml = renderNodes(originalView.body);
  const originalRows = extractRequestRows(originalHtml);
  const originalSelectionById = new Map(
    originalRows.map((row) => [row.form.values.requestId[0], row.form.values]),
  );

  // Later queue refuses only alphaLoad without issuing any approvals.
  const refusedResult = reopened.answer(alphaLoad.id, "no", "person");
  assert.deepEqual(refusedResult, { status: "answered" });
  assert.ok(reopened.list().every((entry) => entry.status !== "approved"));

  const laterSerializedSnapshot = JSON.parse(
    JSON.stringify(reopened.snapshot()),
  );
  const snapshotOnlyReader = { list: () => laterSerializedSnapshot.requests };

  for (const reader of [reopened, snapshotOnlyReader]) {
    // Retrying the refused request's original selection refreshes instead of picking a neighbor.
    const staleRetry = readPendingRequestSelection(
      originalSelectionById.get(alphaLoad.id),
      reader,
    );
    assert.equal(staleRetry.status, "refreshed");
    assert.equal(staleRetry.reason, "stale-or-missing");
    assert.deepEqual(accessibilityProblems(staleRetry.view), []);
    const staleHtml = renderNodes(staleRetry.view.body);
    assert.match(staleHtml, /no longer waiting/i);
    assert.match(staleHtml, /Unanswered requests: 2/);
    assert.ok(!staleHtml.includes(`value="${alphaLoad.id}"`));
    assert.ok(staleHtml.includes(`value="${alphaDownload.id}"`));
    assert.ok(staleHtml.includes(`value="${betaDownload.id}"`));

    // Original selections for the still-waiting requests still open their exact matches.
    for (const waiting of [alphaDownload, betaDownload]) {
      const retryWaiting = readPendingRequestSelection(
        originalSelectionById.get(waiting.id),
        reader,
      );
      assert.equal(retryWaiting.status, "open");
      assert.equal(retryWaiting.request.id, waiting.id);
      assert.equal(retryWaiting.request.itemId, waiting.itemId);
      assert.equal(retryWaiting.request.itemName, waiting.itemName);
      assert.equal(retryWaiting.request.version, waiting.version);
      assert.equal(retryWaiting.request.operation, waiting.operation);
      assert.equal(retryWaiting.request.reason, waiting.reason);
      assert.equal(retryWaiting.request.askedAt, FROZEN_TIME);
      assert.equal(retryWaiting.request.status, "waiting");
      assert.equal(retryWaiting.request.answeredAt, null);
    }

    // Cancelling after retrying leaves both waiting requests unanswered.
    const cancelled = readPendingRequestSelection(
      findCancelForm(staleHtml).values,
      reader,
    );
    assert.equal(cancelled.status, "cancelled");
    assert.match(renderNodes(cancelled.view.body), /Unanswered requests: 2/);
  }

  // Final queue state preserves the single refusal and leaves both neighbors waiting.
  assert.deepEqual(
    reopened
      .list()
      .map((entry) => [entry.id, entry.status, entry.answeredAt])
      .sort(),
    [
      [alphaDownload.id, "waiting", null],
      [alphaLoad.id, "refused", LATER_TIME],
      [betaDownload.id, "waiting", null],
    ].sort(),
  );
});

test("file-backed queue reopen preserves same-time identities through picker selection and cancel", async (t) => {
  const queuePath = await createTempQueuePath(t);
  const writer = createWaitingQueueReopen({
    path: queuePath,
    files: nodeSettingsFiles(),
    now: fixedClock(FROZEN_TIME),
    newId: makeIds("file"),
  });

  const created = [];
  for (const input of sameTimeInputs()) {
    created.push(await writer.add(input));
  }

  const reopened = createWaitingQueueReopen({
    path: queuePath,
    files: nodeSettingsFiles(),
    now: fixedClock(LATER_TIME),
    newId: makeIds("file-reopen"),
  });

  const savedEntries = await reopened.list();
  const reader = { list: () => savedEntries };
  const view = pendingRequestReviewView(reader);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  const rows = extractRequestRows(html);
  assert.equal(rows.length, 3);

  for (const row of rows) {
    const selected = readPendingRequestSelection(row.form.values, reader);
    assert.equal(selected.status, "open");
    const expected = created.find((entry) => entry.id === selected.request.id);
    assert.ok(expected);
    assert.deepEqual(selected.request, expected);
  }

  const cancelled = readPendingRequestSelection(
    findCancelForm(html).values,
    reader,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(
    snapshotTuple(await reopened.list()),
    snapshotTuple(created),
  );
  assert.ok(
    (await reopened.list()).every((entry) => entry.status === "waiting"),
  );
});
