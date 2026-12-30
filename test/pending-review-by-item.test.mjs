import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_ITEM_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  RETURN_TO_PENDING_ITEMS_ACTION,
  groupPendingRequestsByItem,
  pendingItemGroupView,
  pendingRequestsByItemView,
  readPendingItemRequestSelection,
  readPendingItemSelection,
} from "../packages/picker/src/pending-review-by-item.ts";

function makeClock(start = "2026-12-30T10:00:00.000Z") {
  let time = Date.parse(start);
  return {
    now: () => new Date(time),
    advanceMs(ms) {
      time += ms;
    },
  };
}

function makeIds(prefix = "req") {
  let count = 0;
  return () => `${prefix}-${++count}`;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function collectElements(nodes, tag, out = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (node.tag === tag) out.push(node);
    collectElements(node.children, tag, out);
  }
  return out;
}

function formValues(form) {
  const values = {};
  for (const input of collectElements(form.children, "input")) {
    const name = input.attrs.name;
    const value = input.attrs.value;
    if (typeof name === "string" && typeof value === "string") {
      if (!Object.hasOwn(values, name)) values[name] = [];
      values[name].push(value);
    }
  }
  return values;
}

function extractForms(view) {
  return collectElements(view.body, "form").map((form) => {
    const button = collectElements(form.children, "button")[0];
    return {
      values: formValues(form),
      buttonText: button ? textOf(button) : "",
      buttonType: button?.attrs.type,
    };
  });
}

function makeMultiItemQueue() {
  const clock = makeClock();
  const queue = createWaitingRequests({ now: clock.now, newId: makeIds() });

  const writerV1Download = queue.add({
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.0.0",
    operation: "download",
    reason: "Initial download of 1.0.0 needs approval",
  });
  clock.advanceMs(60_000);

  const writerV1Load = queue.add({
    kind: "score",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.0.0",
    operation: "load",
    reason: "Load score check for 1.0.0",
  });
  clock.advanceMs(60_000);

  const writerV2Download = queue.add({
    kind: "flagged",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "2.0.0",
    operation: "download",
    reason: "Flagged change in 2.0.0 download",
  });
  clock.advanceMs(60_000);

  const writerV2Load = queue.add({
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "2.0.0",
    operation: "load",
    reason: "Loading 2.0.0 requires explicit yes",
  });
  clock.advanceMs(60_000);

  const sameAlpha = queue.add({
    kind: "approval",
    itemId: "belt:alpha",
    itemName: "Shared Helper",
    version: "1.5.0",
    operation: "load",
    reason: "Alpha load reason",
  });
  clock.advanceMs(60_000);

  const sameBeta = queue.add({
    kind: "approval",
    itemId: "belt:beta",
    itemName: "Shared Helper",
    version: "1.5.0",
    operation: "download",
    reason: "Beta download reason",
  });
  clock.advanceMs(60_000);

  const answered = queue.add({
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "0.9.0",
    operation: "load",
    reason: "Already answered earlier",
  });
  assert.deepEqual(queue.answer(answered.id, "yes", "person"), {
    status: "answered",
  });

  return {
    queue,
    writerV1Download,
    writerV1Load,
    writerV2Download,
    writerV2Load,
    sameAlpha,
    sameBeta,
    answered,
  };
}

test("groups waiting requests by itemId and exposes download and load reasons per version", () => {
  const {
    queue,
    writerV1Download,
    writerV1Load,
    writerV2Download,
    writerV2Load,
    sameAlpha,
    sameBeta,
    answered,
  } = makeMultiItemQueue();

  const groups = groupPendingRequestsByItem(queue);
  assert.equal(Object.isFrozen(groups), true);
  assert.deepEqual(
    groups.map((group) => group.itemId),
    ["belt:alpha", "belt:beta", "skill:writer"],
  );

  const writer = groups.find((group) => group.itemId === "skill:writer");
  assert.ok(writer);
  assert.equal(writer.requestCount, 4);
  assert.equal(writer.versionCount, 2);
  assert.equal(writer.downloadCount, 2);
  assert.equal(writer.loadCount, 2);
  assert.deepEqual(
    writer.versions.map((entry) => entry.version),
    ["1.0.0", "2.0.0"],
  );
  assert.deepEqual(writer.versions[0].downloadReasons, [
    "Initial download of 1.0.0 needs approval",
  ]);
  assert.deepEqual(writer.versions[0].loadReasons, [
    "Load score check for 1.0.0",
  ]);
  assert.deepEqual(writer.versions[1].downloadReasons, [
    "Flagged change in 2.0.0 download",
  ]);
  assert.deepEqual(writer.versions[1].loadReasons, [
    "Loading 2.0.0 requires explicit yes",
  ]);
  assert.deepEqual(
    writer.requests.map((entry) => entry.id),
    [
      writerV1Download.id,
      writerV1Load.id,
      writerV2Download.id,
      writerV2Load.id,
    ],
  );
  assert.ok(!writer.requests.some((entry) => entry.id === answered.id));

  // Same-name items stay separate groups
  const alpha = groups.find((group) => group.itemId === "belt:alpha");
  const beta = groups.find((group) => group.itemId === "belt:beta");
  assert.ok(alpha && beta);
  assert.deepEqual(
    alpha.requests.map((entry) => entry.id),
    [sameAlpha.id],
  );
  assert.deepEqual(
    beta.requests.map((entry) => entry.id),
    [sameBeta.id],
  );
});

test("distinguishes same-name items in overview keyboard forms and headings", () => {
  const { queue } = makeMultiItemQueue();
  const overview = pendingRequestsByItemView(queue);
  assert.equal(overview.title, "Pending requests by item");
  assert.deepEqual(accessibilityProblems(overview), []);

  const forms = extractForms(overview);
  const itemForms = forms.filter(
    (form) => form.values.action?.[0] === OPEN_PENDING_ITEM_ACTION,
  );
  assert.equal(itemForms.length, 3);
  for (const form of itemForms) {
    assert.equal(form.buttonType, "submit");
  }

  const alphaForm = itemForms.find(
    (form) => form.values.itemId?.[0] === "belt:alpha",
  );
  const betaForm = itemForms.find(
    (form) => form.values.itemId?.[0] === "belt:beta",
  );
  const writerForm = itemForms.find(
    (form) => form.values.itemId?.[0] === "skill:writer",
  );
  assert.ok(alphaForm && betaForm && writerForm);
  assert.notEqual(alphaForm.buttonText, betaForm.buttonText);
  assert.match(alphaForm.buttonText, /belt:alpha/);
  assert.match(betaForm.buttonText, /belt:beta/);
  assert.doesNotMatch(writerForm.buttonText, /skill:writer/);

  const page = renderPage(overview);
  assert.match(page, /<title>Pending requests by item<\/title>/);
  assert.doesNotMatch(page, /Already answered earlier/);
});

test("reordered source rows produce identical groups, version order, and keyboard forms", () => {
  const { queue } = makeMultiItemQueue();
  const original = queue.list();
  const reversedReader = { list: () => [...original].reverse() };

  const groupA = groupPendingRequestsByItem(queue);
  const groupB = groupPendingRequestsByItem(reversedReader);
  assert.deepEqual(groupB, groupA);

  const viewA = pendingRequestsByItemView(queue);
  const viewB = pendingRequestsByItemView(reversedReader);
  assert.equal(renderNodes(viewB.body), renderNodes(viewA.body));

  const itemA = pendingItemGroupView(queue, "skill:writer");
  const itemB = pendingItemGroupView(reversedReader, "skill:writer");
  assert.equal(itemA.status, "item");
  assert.equal(itemB.status, "item");
  assert.equal(renderNodes(itemB.view.body), renderNodes(itemA.view.body));
});

test("opens one specific request through selection helper and returns to its item group", () => {
  const { queue, writerV2Load } = makeMultiItemQueue();
  const snapshotBefore = queue.snapshot();

  const openedGroup = readPendingItemSelection(
    { action: [OPEN_PENDING_ITEM_ACTION], itemId: ["skill:writer"] },
    queue,
  );
  assert.equal(openedGroup.status, "item");
  assert.deepEqual(accessibilityProblems(openedGroup.view), []);

  const forms = extractForms(openedGroup.view);
  const requestForm = forms.find(
    (form) =>
      form.values.action?.[0] === OPEN_PENDING_REQUEST_ACTION &&
      form.values.requestId?.[0] === writerV2Load.id,
  );
  assert.ok(requestForm);
  assert.equal(requestForm.buttonType, "submit");
  assert.equal(requestForm.values.itemId?.[0], "skill:writer");

  const openedRequest = readPendingItemRequestSelection(
    requestForm.values,
    queue,
  );
  assert.equal(openedRequest.status, "open");
  assert.equal(openedRequest.itemId, "skill:writer");
  assert.equal(openedRequest.request.id, writerV2Load.id);
  assert.equal(openedRequest.request.operation, "load");
  assert.equal(openedRequest.request.version, "2.0.0");
  assert.equal(openedRequest.request.status, "waiting");
  assert.equal(openedRequest.request.answeredAt, null);

  // Return action rechecks the queue and reopens the exact same group
  const returned = readPendingItemSelection(openedRequest.returnAction, queue);
  assert.equal(returned.status, "item");
  assert.equal(returned.group.itemId, "skill:writer");
  assert.deepEqual(accessibilityProblems(returned.view), []);

  // Back to overview form exists and is keyboard-submittable
  const backForm = extractForms(returned.view).find(
    (form) => form.values.action?.[0] === RETURN_TO_PENDING_ITEMS_ACTION,
  );
  assert.ok(backForm);
  assert.equal(backForm.buttonType, "submit");

  // No request was answered or modified
  assert.deepEqual(queue.snapshot(), snapshotBefore);
});

test("rechecks the queue and never substitutes a neighbour for answered, missing, or mismatched rows", () => {
  const { queue, writerV1Download, writerV1Load, sameAlpha } =
    makeMultiItemQueue();

  // Answer writerV1Download while writerV1Load remains in the same item group
  assert.deepEqual(queue.answer(writerV1Download.id, "yes", "person"), {
    status: "answered",
  });

  const staleInGroup = readPendingItemRequestSelection(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      itemId: ["skill:writer"],
      requestId: [writerV1Download.id],
    },
    queue,
  );
  assert.equal(staleInGroup.status, "item");
  assert.equal(staleInGroup.reason, "stale-or-missing");
  assert.equal(staleInGroup.itemId, "skill:writer");
  assert.deepEqual(accessibilityProblems(staleInGroup.view), []);
  const staleHtml = renderNodes(staleInGroup.view.body);
  assert.ok(!staleHtml.includes(`value="${writerV1Download.id}"`));
  assert.ok(staleHtml.includes(`value="${writerV1Load.id}"`));

  // Missing request ID inside a valid group refreshes without substituting a neighbour
  const missingInGroup = readPendingItemRequestSelection(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      itemId: ["skill:writer"],
      requestId: ["req-missing"],
    },
    queue,
  );
  assert.equal(missingInGroup.status, "item");
  assert.equal(missingInGroup.reason, "stale-or-missing");

  // Mismatched itemId and requestId must never return the other item's request
  const mismatched = readPendingItemRequestSelection(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      itemId: ["skill:writer"],
      requestId: [sameAlpha.id],
    },
    queue,
  );
  assert.equal(mismatched.status, "item");
  assert.equal(mismatched.reason, "stale-or-missing");
  assert.equal(mismatched.itemId, "skill:writer");
  assert.deepEqual(accessibilityProblems(mismatched.view), []);

  // Answering the last request in belt:alpha refreshes to overview without substituting belt:beta
  assert.deepEqual(queue.answer(sameAlpha.id, "no", "person"), {
    status: "answered",
  });
  const lastAnswered = readPendingItemRequestSelection(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      itemId: ["belt:alpha"],
      requestId: [sameAlpha.id],
    },
    queue,
  );
  assert.equal(lastAnswered.status, "overview");
  assert.equal(lastAnswered.reason, "stale-or-missing");
  assert.deepEqual(accessibilityProblems(lastAnswered.view), []);
  const overviewHtml = renderNodes(lastAnswered.view.body);
  assert.ok(!overviewHtml.includes("belt:alpha"));
  assert.ok(overviewHtml.includes("belt:beta"));
});

test("identical labels receive unique headings and button names inside an item group", () => {
  const sameTime = "2026-12-30T10:00:00.000Z";
  const reader = {
    list: () => [
      {
        kind: "approval",
        itemId: "skill:dup",
        itemName: "Dup Skill",
        version: "1.0.0",
        operation: "load",
        reason: "Same reason",
        id: "req-1",
        askedAt: sameTime,
        status: "waiting",
        answeredAt: null,
      },
      {
        kind: "approval",
        itemId: "skill:dup",
        itemName: "Dup Skill",
        version: "1.0.0",
        operation: "load",
        reason: "Same reason",
        id: "req-2",
        askedAt: sameTime,
        status: "waiting",
        answeredAt: null,
      },
    ],
  };

  const result = pendingItemGroupView(reader, "skill:dup");
  assert.equal(result.status, "item");
  assert.deepEqual(accessibilityProblems(result.view), []);

  const headings = collectElements(result.view.body, "h4").map(textOf);
  const requestForms = extractForms(result.view).filter(
    (form) => form.values.action?.[0] === OPEN_PENDING_REQUEST_ACTION,
  );
  assert.equal(headings.length, 2);
  assert.equal(requestForms.length, 2);
  assert.notEqual(headings[0], headings[1]);
  assert.notEqual(requestForms[0].buttonText, requestForms[1].buttonText);
  assert.match(requestForms[0].buttonText, /req-1/);
  assert.match(requestForms[1].buttonText, /req-2/);
});

test("cancellation and invalid actions leave every waiting request untouched", () => {
  const { queue } = makeMultiItemQueue();
  const before = queue.snapshot();

  const cancelledOverview = readPendingItemSelection(
    { action: [CANCEL_PENDING_REQUESTS_ACTION] },
    queue,
  );
  assert.equal(cancelledOverview.status, "cancelled");
  assert.deepEqual(accessibilityProblems(cancelledOverview.view), []);

  const cancelledRequest = readPendingItemRequestSelection(
    { action: [CANCEL_PENDING_REQUESTS_ACTION] },
    queue,
  );
  assert.equal(cancelledRequest.status, "cancelled");
  assert.deepEqual(accessibilityProblems(cancelledRequest.view), []);

  for (const invalid of [
    null,
    {},
    { action: ["approve-belt"], itemId: ["skill:writer"] },
    { action: [OPEN_PENDING_ITEM_ACTION], itemId: ["   "] },
  ]) {
    const itemRes = readPendingItemSelection(invalid, queue);
    assert.equal(itemRes.status, "overview");
    assert.deepEqual(accessibilityProblems(itemRes.view), []);
  }

  assert.deepEqual(queue.snapshot(), before);
});

test("empty queue renders an accessible empty overview with no item or request forms", () => {
  const clock = makeClock();
  const empty = createWaitingRequests({ now: clock.now, newId: makeIds() });

  assert.deepEqual(groupPendingRequestsByItem(empty), []);
  const view = pendingRequestsByItemView(empty);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.match(html, /no unanswered requests/i);
  assert.doesNotMatch(html, /name="itemId"|name="requestId"/);

  const missingItem = pendingItemGroupView(empty, "skill:writer");
  assert.equal(missingItem.status, "overview");
  assert.equal(missingItem.reason, "item-missing");
  assert.deepEqual(accessibilityProblems(missingItem.view), []);
});

test("escapes hostile text and strips control and bidi characters", () => {
  const clock = makeClock();
  const queue = createWaitingRequests({ now: clock.now, newId: makeIds() });
  queue.add({
    kind: "approval",
    itemId: "skill:<img src=x onerror=alert(1)>",
    itemName: "<script>alert(1)</script>\u202e\x00",
    version: "1.0.0-<b>bad</b>",
    operation: "download",
    reason: "<svg onload=alert(1)>\u2066hidden\u2069",
  });

  const html = renderNodes(pendingRequestsByItemView(queue).body);
  assert.doesNotMatch(html, /<script>|<img|<b>bad|<svg/i);
  assert.doesNotMatch(
    html,
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/u,
  );
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

  const itemRes = pendingItemGroupView(
    queue,
    "skill:<img src=x onerror=alert(1)>",
  );
  assert.equal(itemRes.status, "item");
  assert.deepEqual(accessibilityProblems(itemRes.view), []);
  const itemHtml = renderNodes(itemRes.view.body);
  assert.doesNotMatch(itemHtml, /<script>|<img|<b>bad|<svg/i);
  assert.match(itemHtml, /&lt;svg onload=alert\(1\)&gt;hidden/);
});

test("source delegates to readPendingRequestSelection and never answers, takes, or adds requests", async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sourcePath = path.join(
    here,
    "..",
    "packages",
    "picker",
    "src",
    "pending-review-by-item.ts",
  );
  const source = await fs.readFile(sourcePath, "utf8");
  assert.match(source, /readPendingRequestSelection\s*\(/);
  assert.doesNotMatch(source, /\.\s*answer\s*\(/);
  assert.doesNotMatch(source, /\.\s*take\s*\(/);
  assert.doesNotMatch(source, /\bqueue\s*\.\s*add\s*\(/);
});
