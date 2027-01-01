import assert from "node:assert/strict";
import test from "node:test";
import {
  agentWaitingMessage,
  createWaitingRequests,
} from "../packages/core/src/waiting-requests.ts";

function input(version, operation, itemName = "Shared Skill") {
  return {
    kind: "approval",
    itemId: "skill:shared",
    itemName,
    version,
    operation,
    reason: "Needs a person's answer",
  };
}

function requestStore(saved) {
  let nextId = 0;
  return createWaitingRequests({
    now: () => new Date("2026-12-30T10:00:00.000Z"),
    newId: () => `request-${++nextId}`,
    ...(saved === undefined ? {} : { saved }),
  });
}

test("messages distinguish same-name operations and versions before and after restore", () => {
  const requests = requestStore();
  const load = requests.add(input("1.0.0", "load"));
  const download = requests.add(input("1.0.0", "download"));
  const nextVersion = requests.add(input("2.0.0", "load"));
  const originals = [load, download, nextVersion];

  for (const [request, operation, version] of [
    [load, "load", "1.0.0"],
    [download, "download", "1.0.0"],
    [nextVersion, "load", "2.0.0"],
  ]) {
    const before = requests.snapshot();
    const message = agentWaitingMessage(request);
    assert.match(message, new RegExp(`\\b${operation}\\b`, "i"));
    assert.match(message, new RegExp(`\\b${version}\\b`));
    assert.match(message, /waiting for the user/i);
    assert.match(message, /do not treat it as approved/i);
    assert.match(message, /carry on with other work/i);
    assert.deepEqual(requests.snapshot(), before);
    assert.equal(requests.answer(request.id, "yes", "agent").status, "refused");
    assert.equal(
      requests.take(request.id, {
        kind: request.kind,
        itemId: request.itemId,
        version: request.version,
        operation: request.operation,
      }),
      false,
    );
  }

  assert.deepEqual(requests.list(), originals);
  const restored = requestStore(requests.snapshot());
  const restoredRequests = restored.list();
  assert.deepEqual(
    restoredRequests.map(({ version, operation }) => [version, operation]),
    [
      ["1.0.0", "load"],
      ["1.0.0", "download"],
      ["2.0.0", "load"],
    ],
  );
  for (const request of restoredRequests) {
    const message = agentWaitingMessage(request);
    assert.match(message, new RegExp(`\\b${request.operation}\\b`, "i"));
    assert.match(message, new RegExp(`\\b${request.version}\\b`));
    assert.match(message, /waiting for the user/i);
    assert.match(message, /carry on with other work/i);
  }

  const refused = restoredRequests[1];
  assert.equal(restored.answer(refused.id, "no", "person").status, "answered");
  assert.equal(restored.list()[1].status, "refused");
  assert.equal(restored.list()[1].answeredAt, "2026-12-30T10:00:00.000Z");
  assert.deepEqual(
    restored
      .snapshot()
      .requests.map(({ version, operation }) => [version, operation]),
    [
      ["1.0.0", "load"],
      ["2.0.0", "load"],
    ],
  );
});

test("an empty sanitized item label falls back and retains operation and version", () => {
  const request = {
    ...input("3.1.4", "download", "\u0000\u202e\ufeff"),
    id: "request-empty-label",
    askedAt: "2026-12-30T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
  };

  const message = agentWaitingMessage(request);
  assert.match(
    message,
    /for This item \(version 3\.1\.4\) is waiting for the user\./,
  );
  assert.match(message, /download/i);
  assert.match(message, /3\.1\.4/);
  assert.match(message, /do not treat it as approved/i);
  assert.match(message, /carry on with other work/i);
});
