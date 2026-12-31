import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { nodeSettingsFiles } from "../packages/core/src/settings-file.ts";
import { createWaitingQueueReopen } from "../packages/core/src/waiting-queue-reopen.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  createReopenedPendingNavigation,
} from "../packages/picker/src/reopened-pending-navigation.ts";

const EQUAL_TIME = "2026-12-30T10:00:00.000Z";
const LATER_TIME = "2026-12-30T15:30:00.000Z";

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

function makeIds(prefix) {
  let count = 0;
  return () => `${prefix}-${++count}`;
}

function fixedClock(iso = EQUAL_TIME) {
  const timestamp = Date.parse(iso);
  return () => new Date(timestamp);
}

async function createTempFixture(t) {
  const rawDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "ct-pending-op-reopen-"),
  );
  const dir = await fs.realpath(rawDir);
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return {
    dir,
    queuePath: path.join(dir, "waiting.json"),
  };
}

function openQueueHandle(queuePath, prefix, now = fixedClock(EQUAL_TIME)) {
  return createWaitingQueueReopen({
    path: queuePath,
    files: nodeSettingsFiles(),
    now,
    newId: makeIds(prefix),
  });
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
      const key = decodeHtmlEntities(pair[1]);
      const val = decodeHtmlEntities(pair[2]);
      fields[key] = val;
    }
    const forms = extractRenderedForms(sectionHtml);
    assert.equal(forms.length, 1, "each request row must render one form");
    rows.push({
      heading,
      fields,
      form: forms[0],
    });
  }
  return rows;
}

function findCancelForm(html) {
  const forms = extractRenderedForms(html);
  const cancelForms = forms.filter(
    (form) =>
      Array.isArray(form.values.action) &&
      form.values.action.length === 1 &&
      form.values.action[0] === CANCEL_PENDING_REQUESTS_ACTION,
  );
  assert.equal(cancelForms.length, 1, "view must render one cancel form");
  return cancelForms[0];
}

async function readSavedEnvelope(queuePath) {
  const text = await fs.readFile(queuePath, "utf8");
  return JSON.parse(text);
}

test("download and load for the same item and version stay separately reviewable after reopening", async (t) => {
  const { dir, queuePath } = await createTempFixture(t);
  const handleA = openQueueHandle(queuePath, "handle-a");
  const handleB = openQueueHandle(queuePath, "handle-b");

  const downloadInput = {
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.2.0",
    operation: "download",
    reason: "First download requires approval",
  };
  const loadInput = {
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.2.0",
    operation: "load",
    reason: "Loading this version requires approval",
  };

  // Add download and load in overlapping order across two handles with equal timestamps.
  const [firstAdded, secondAdded] = await Promise.all([
    handleA.add(downloadInput),
    handleB.add(loadInput),
  ]);
  assert.notEqual(firstAdded.id, secondAdded.id);
  assert.equal(firstAdded.askedAt, EQUAL_TIME);
  assert.equal(secondAdded.askedAt, EQUAL_TIME);
  assert.equal(firstAdded.status, "waiting");
  assert.equal(secondAdded.status, "waiting");
  assert.equal(firstAdded.answeredAt, null);
  assert.equal(secondAdded.answeredAt, null);

  // Repeat each operation across opposite handles and with changed display text/reason.
  const [repeatDownload, repeatLoad] = await Promise.all([
    handleB.add({
      ...downloadInput,
      itemName: "Writer Skill (repeated)",
      reason: "Repeated download ask",
    }),
    handleA.add({
      ...loadInput,
      itemName: "Writer Skill (repeated)",
      reason: "Repeated load ask",
    }),
  ]);
  assert.equal(repeatDownload.id, firstAdded.id);
  assert.equal(repeatLoad.id, secondAdded.id);

  // Reopen the temporary queue with a fresh handle at a later time.
  const reopenedQueue = openQueueHandle(
    queuePath,
    "reopened",
    fixedClock(LATER_TIME),
  );
  const nav = createReopenedPendingNavigation(reopenedQueue);

  const opened = await nav.open();
  assert.equal(opened.status, "ready");
  assert.deepEqual(accessibilityProblems(opened.view), []);

  const initialHtml = renderNodes(opened.view.body);
  assert.match(initialHtml, /Unanswered requests: 2/);

  const rows = extractRequestRows(initialHtml);
  assert.equal(rows.length, 2);

  // Equal timestamps are ordered deterministically by request id.
  const expectedOrderedIds = [firstAdded.id, secondAdded.id].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  assert.deepEqual(
    rows.map((row) => row.form.values.requestId[0]),
    expectedOrderedIds,
  );

  // Distinct operation labels, headings, and button labels.
  const operationLabels = rows.map((row) => row.fields.Operation);
  assert.deepEqual(new Set(operationLabels), new Set(["Download", "Load"]));
  assert.equal(new Set(rows.map((row) => row.heading)).size, 2);
  assert.equal(new Set(rows.map((row) => row.form.buttonText)).size, 2);

  const downloadRow = rows.find((row) => row.fields.Operation === "Download");
  const loadRow = rows.find((row) => row.fields.Operation === "Load");
  assert.ok(downloadRow);
  assert.ok(loadRow);
  assert.deepEqual(downloadRow.form.values.action, [
    OPEN_PENDING_REQUEST_ACTION,
  ]);
  assert.deepEqual(loadRow.form.values.action, [OPEN_PENDING_REQUEST_ACTION]);
  assert.equal(downloadRow.form.values.requestId[0], firstAdded.id);
  assert.equal(loadRow.form.values.requestId[0], secondAdded.id);

  // Open download row using its rendered form, cancel via rendered control, reopen again.
  const openDownload = await nav.select(downloadRow.form.values);
  assert.equal(openDownload.status, "open");
  assert.equal(openDownload.request.id, firstAdded.id);
  assert.equal(openDownload.request.operation, "download");
  assert.equal(openDownload.request.itemId, "skill:writer");
  assert.equal(openDownload.request.version, "1.2.0");
  assert.equal(openDownload.request.status, "waiting");
  assert.equal(openDownload.request.answeredAt, null);

  const afterDownloadCancel = await nav.select(
    findCancelForm(initialHtml).values,
  );
  assert.equal(afterDownloadCancel.status, "cancelled");
  assert.deepEqual(accessibilityProblems(afterDownloadCancel.view), []);
  const afterDownloadCancelHtml = renderNodes(afterDownloadCancel.view.body);
  assert.match(afterDownloadCancelHtml, /Unanswered requests: 2/);

  // Reopen the list and open load row using its newly rendered form, then cancel.
  const reopenedForLoad = await nav.open();
  assert.equal(reopenedForLoad.status, "ready");
  assert.deepEqual(accessibilityProblems(reopenedForLoad.view), []);
  const reopenedForLoadHtml = renderNodes(reopenedForLoad.view.body);
  const reopenedRows = extractRequestRows(reopenedForLoadHtml);
  assert.equal(reopenedRows.length, 2);

  const reopenedLoadRow = reopenedRows.find(
    (row) => row.fields.Operation === "Load",
  );
  assert.ok(reopenedLoadRow);
  assert.equal(reopenedLoadRow.form.values.requestId[0], secondAdded.id);

  const openLoad = await nav.select(reopenedLoadRow.form.values);
  assert.equal(openLoad.status, "open");
  assert.equal(openLoad.request.id, secondAdded.id);
  assert.equal(openLoad.request.operation, "load");
  assert.equal(openLoad.request.itemId, "skill:writer");
  assert.equal(openLoad.request.version, "1.2.0");
  assert.equal(openLoad.request.status, "waiting");
  assert.equal(openLoad.request.answeredAt, null);

  const afterLoadCancel = await nav.select(
    findCancelForm(reopenedForLoadHtml).values,
  );
  assert.equal(afterLoadCancel.status, "cancelled");
  assert.deepEqual(accessibilityProblems(afterLoadCancel.view), []);
  assert.match(
    renderNodes(afterLoadCancel.view.body),
    /Unanswered requests: 2/,
  );

  // Reopening with a third handle shows both requests still pending with stable identities.
  const thirdHandle = openQueueHandle(
    queuePath,
    "handle-c",
    fixedClock(LATER_TIME),
  );
  const persistedList = await thirdHandle.list();
  assert.equal(persistedList.length, 2);
  assert.deepEqual(
    [...persistedList]
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((entry) => [
        entry.id,
        entry.operation,
        entry.itemId,
        entry.version,
        entry.askedAt,
        entry.status,
        entry.answeredAt,
      ]),
    [
      [
        firstAdded.id,
        "download",
        "skill:writer",
        "1.2.0",
        EQUAL_TIME,
        "waiting",
        null,
      ],
      [
        secondAdded.id,
        "load",
        "skill:writer",
        "1.2.0",
        EQUAL_TIME,
        "waiting",
        null,
      ],
    ].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
  );

  // Confirm raw persistence stayed inside the temporary fixture and kept both unanswered.
  const dirEntries = await fs.readdir(dir);
  assert.deepEqual(dirEntries, ["waiting.json"]);
  const envelope = await readSavedEnvelope(queuePath);
  assert.equal(envelope.format, 1);
  assert.equal(envelope.value.format, 1);
  assert.equal(envelope.value.requests.length, 2);
  for (const saved of envelope.value.requests) {
    assert.equal(saved.status, "waiting");
    assert.equal(saved.answeredAt, null);
  }
});

test("equal timestamps and an unrelated item with the same display name remain disambiguated and unanswered", async (t) => {
  const { queuePath } = await createTempFixture(t);
  const handleA = openQueueHandle(queuePath, "alpha");
  const handleB = openQueueHandle(queuePath, "beta");

  const targetDownload = {
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.2.0",
    operation: "download",
    reason: "Download target item",
  };
  const targetLoad = {
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.2.0",
    operation: "load",
    reason: "Load target item",
  };
  const unrelatedDownload = {
    kind: "approval",
    itemId: "skill:writer-other",
    itemName: "Writer Skill",
    version: "1.2.0",
    operation: "download",
    reason: "Download unrelated item",
  };

  // Add all three in overlapping order at the exact same timestamp, then repeat the target pair.
  const [d1, l1, u1] = await Promise.all([
    handleA.add(targetDownload),
    handleB.add(targetLoad),
    handleA.add(unrelatedDownload),
  ]);
  const [d1Repeat, l1Repeat] = await Promise.all([
    handleB.add(targetDownload),
    handleA.add(targetLoad),
  ]);
  assert.equal(d1Repeat.id, d1.id);
  assert.equal(l1Repeat.id, l1.id);
  assert.equal(new Set([d1.id, l1.id, u1.id]).size, 3);

  const reopened = openQueueHandle(queuePath, "viewer", fixedClock(LATER_TIME));
  const nav = createReopenedPendingNavigation(reopened);

  const opened = await nav.open();
  assert.equal(opened.status, "ready");
  assert.deepEqual(accessibilityProblems(opened.view), []);
  const html = renderNodes(opened.view.body);
  assert.match(html, /Unanswered requests: 3/);

  const rows = extractRequestRows(html);
  assert.equal(rows.length, 3);

  // Headings and button labels are unique even with identical display names and versions.
  assert.equal(new Set(rows.map((row) => row.heading)).size, 3);
  assert.equal(new Set(rows.map((row) => row.form.buttonText)).size, 3);

  const byId = new Map(rows.map((row) => [row.form.values.requestId[0], row]));
  assert.ok(byId.get(d1.id).heading.includes("skill:writer"));
  assert.ok(byId.get(u1.id).heading.includes("skill:writer-other"));
  assert.equal(byId.get(d1.id).fields.Operation, "Download");
  assert.equal(byId.get(l1.id).fields.Operation, "Load");
  assert.equal(byId.get(u1.id).fields.Operation, "Download");

  // Open each row via its rendered control and cancel; all three stay waiting with stable IDs.
  for (const [id, expectedItemId, expectedOp] of [
    [d1.id, "skill:writer", "download"],
    [l1.id, "skill:writer", "load"],
    [u1.id, "skill:writer-other", "download"],
  ]) {
    const selected = await nav.select(byId.get(id).form.values);
    assert.equal(selected.status, "open");
    assert.equal(selected.request.id, id);
    assert.equal(selected.request.itemId, expectedItemId);
    assert.equal(selected.request.operation, expectedOp);
    assert.equal(selected.request.status, "waiting");
    assert.equal(selected.request.answeredAt, null);

    const cancelled = await nav.select(findCancelForm(html).values);
    assert.equal(cancelled.status, "cancelled");
    assert.match(renderNodes(cancelled.view.body), /Unanswered requests: 3/);
  }

  // Reopen again and verify target download/load and unrelated item are all still pending.
  const finalList = await openQueueHandle(
    queuePath,
    "check",
    fixedClock(LATER_TIME),
  ).list();
  assert.equal(finalList.length, 3);
  for (const entry of finalList) {
    assert.equal(entry.askedAt, EQUAL_TIME);
    assert.equal(entry.status, "waiting");
    assert.equal(entry.answeredAt, null);
  }
  assert.deepEqual(
    finalList.map((entry) => entry.id).sort(),
    [d1.id, l1.id, u1.id].sort(),
  );
});
