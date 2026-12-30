import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createToolChangeNotice } from "../packages/core/src/tool-change-notice.ts";
import { compareToolNoticeFieldTransitions } from "../packages/core/src/tool-notice-field-transitions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";

const fpA = `sha256:${"a".repeat(64)}`;
const fpB = `sha256:${"b".repeat(64)}`;
const fpC = `sha256:${"c".repeat(64)}`;
const fpD = `sha256:${"d".repeat(64)}`;

function softWarning({ server = "alpha", name = "lookup", from, to }) {
  const itemId = `${server}/${name}`;
  return decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time-plus-updates",
    itemId,
    currentVersion: to,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:demo",
      setting: "one-time-plus-updates",
      operations: ["load"],
      itemId,
      approvedVersion: from,
    },
  });
}

function makeToolNotice({
  server = "alpha",
  name = "lookup",
  from,
  to,
  fields,
}) {
  const decision = softWarning({ server, name, from, to });
  const changes = fields.map((field) => ({
    field,
    before: JSON.stringify({ secret: `SECRET_BEFORE_${field}` }),
    after: JSON.stringify({ secret: `SECRET_AFTER_${field}` }),
  }));
  const notice = createToolChangeNotice(
    {
      name,
      outcome: "load-with-warning",
      reason: "updated",
      expectedFingerprint: from,
      currentFingerprint: to,
      changes,
    },
    server,
    decision,
  );
  assert.ok(notice);
  return { notice, decision };
}

test("classifies overlapping input and output schema changes plus description changes", () => {
  const first = makeToolNotice({
    from: fpA,
    to: fpB,
    fields: ["description", "inputSchema"],
  });
  const second = makeToolNotice({
    from: fpB,
    to: fpC,
    fields: ["inputSchema", "outputSchema"],
  });

  const decisionBefore = structuredClone(second.decision);
  const transition = compareToolNoticeFieldTransitions(
    first.notice,
    second.notice,
  );

  assert.ok(transition);
  assert.equal(Object.isFrozen(transition), true);
  assert.equal(Object.isFrozen(transition.newlyMentioned), true);
  assert.equal(Object.isFrozen(transition.stillMentioned), true);
  assert.equal(Object.isFrozen(transition.noLongerMentioned), true);
  assert.equal(transition.kind, "tool");
  assert.equal(transition.name, "lookup");
  assert.equal(transition.server, "alpha");
  assert.equal(transition.priorPreviousVersion, fpA);
  assert.equal(transition.sharedVersion, fpB);
  assert.equal(transition.currentVersion, fpC);
  assert.deepEqual(transition.newlyMentioned, ["outputSchema"]);
  assert.deepEqual(transition.stillMentioned, ["inputSchema"]);
  assert.deepEqual(transition.noLongerMentioned, ["description"]);
  assert.equal(transition.revertEstablished, false);
  assert.equal(transition.changesUrl, null);
  assert.match(
    transition.text,
    /lookup on server alpha transitioned sha256:aaaaaaaaaaaa -> sha256:bbbbbbbbbbbb -> sha256:cccccccccccc\./,
  );
  assert.match(transition.text, /Newly mentioned: outputSchema\./);
  assert.match(transition.text, /Still mentioned: inputSchema\./);
  assert.match(transition.text, /No longer mentioned: description\./);
  assert.match(
    transition.text,
    /Disappearance from the change list alone does not establish a revert\./,
  );
  assert.doesNotMatch(transition.text, /SECRET_/);
  assert.doesNotMatch(transition.text, /https?:\/\//);
  assert.deepEqual(second.decision, decisionBefore);
});

test("tracks description changes across three adjacent notices without inventing reverts", () => {
  const step1 = makeToolNotice({
    from: fpA,
    to: fpB,
    fields: ["description"],
  }).notice;
  const step2 = makeToolNotice({
    from: fpB,
    to: fpC,
    fields: ["description", "outputSchema"],
  }).notice;
  const step3 = makeToolNotice({
    from: fpC,
    to: fpD,
    fields: ["outputSchema"],
  }).notice;

  const firstTransition = compareToolNoticeFieldTransitions(step1, step2);
  const secondTransition = compareToolNoticeFieldTransitions(step2, step3);

  assert.ok(firstTransition);
  assert.deepEqual(firstTransition.newlyMentioned, ["outputSchema"]);
  assert.deepEqual(firstTransition.stillMentioned, ["description"]);
  assert.deepEqual(firstTransition.noLongerMentioned, []);
  assert.doesNotMatch(firstTransition.text, /revert/);

  assert.ok(secondTransition);
  assert.deepEqual(secondTransition.newlyMentioned, []);
  assert.deepEqual(secondTransition.stillMentioned, ["outputSchema"]);
  assert.deepEqual(secondTransition.noLongerMentioned, ["description"]);
  assert.equal(secondTransition.revertEstablished, false);
  assert.match(secondTransition.text, /does not establish a revert\./);
});

test("declines repeated identical notices", () => {
  const repeated = makeToolNotice({
    from: fpA,
    to: fpB,
    fields: ["description", "inputSchema"],
  }).notice;

  assert.equal(compareToolNoticeFieldTransitions(repeated, repeated), null);
});

test("declines disconnected pairs when a middle observation is missing", () => {
  const first = makeToolNotice({
    from: fpA,
    to: fpB,
    fields: ["inputSchema"],
  }).notice;
  const third = makeToolNotice({
    from: fpC,
    to: fpD,
    fields: ["outputSchema"],
  }).notice;

  assert.equal(compareToolNoticeFieldTransitions(first, third), null);
});

test("declines different server identities or different tool names", () => {
  const alphaFirst = makeToolNotice({
    server: "server-alpha",
    name: "shared_tool",
    from: fpA,
    to: fpB,
    fields: ["description"],
  }).notice;
  const betaSecond = makeToolNotice({
    server: "server-beta",
    name: "shared_tool",
    from: fpB,
    to: fpC,
    fields: ["inputSchema"],
  }).notice;
  const otherToolSecond = makeToolNotice({
    server: "server-alpha",
    name: "other_tool",
    from: fpB,
    to: fpC,
    fields: ["inputSchema"],
  }).notice;

  assert.equal(compareToolNoticeFieldTransitions(alphaFirst, betaSecond), null);
  assert.equal(
    compareToolNoticeFieldTransitions(alphaFirst, otherToolSecond),
    null,
  );
});

test("handles notices with empty changedFields lists", () => {
  const first = makeToolNotice({ from: fpA, to: fpB, fields: [] }).notice;
  const second = makeToolNotice({ from: fpB, to: fpC, fields: [] }).notice;

  const transition = compareToolNoticeFieldTransitions(first, second);
  assert.ok(transition);
  assert.deepEqual(transition.newlyMentioned, []);
  assert.deepEqual(transition.stillMentioned, []);
  assert.deepEqual(transition.noLongerMentioned, []);
  assert.match(transition.text, /Newly mentioned: none\./);
  assert.match(transition.text, /Still mentioned: none\./);
  assert.match(transition.text, /No longer mentioned: none\./);
  assert.equal(transition.changesUrl, null);
});

test("declines null, skill notices, blank identities, and invalid or unchanged fingerprints", () => {
  const validFirst = makeToolNotice({
    from: fpA,
    to: fpB,
    fields: ["description"],
  }).notice;
  const skillNotice = createUpdateNotice(
    softWarning({
      server: "example",
      name: "skill-a",
      from: "1".repeat(40),
      to: "2".repeat(40),
    }),
    {
      kind: "skill",
      name: "skill-a",
      repository: "github.com/example-org/sample-skills",
      previousCommit: "1".repeat(40),
      currentCommit: "2".repeat(40),
    },
  );
  assert.ok(skillNotice);

  assert.equal(compareToolNoticeFieldTransitions(null, validFirst), null);
  assert.equal(compareToolNoticeFieldTransitions(validFirst, undefined), null);
  assert.equal(
    compareToolNoticeFieldTransitions(skillNotice, validFirst),
    null,
  );
  assert.equal(
    compareToolNoticeFieldTransitions(validFirst, skillNotice),
    null,
  );
  assert.equal(
    compareToolNoticeFieldTransitions(validFirst, {
      ...validFirst,
      previousVersion: fpB,
      currentVersion: fpB,
    }),
    null,
  );
  assert.equal(
    compareToolNoticeFieldTransitions(validFirst, {
      ...validFirst,
      previousVersion: fpB,
      currentVersion: "sha256:" + "C".repeat(64),
    }),
    null,
  );
  assert.equal(
    compareToolNoticeFieldTransitions(
      { ...validFirst, server: "   " },
      {
        ...validFirst,
        server: "   ",
        previousVersion: fpB,
        currentVersion: fpC,
      },
    ),
    null,
  );
});

test("uses full fingerprints when short prefixes collide", () => {
  const prefix = "a".repeat(12);
  const collideA = `sha256:${prefix}${"0".repeat(52)}`;
  const collideB = `sha256:${prefix}${"1".repeat(52)}`;
  const collideC = `sha256:${prefix}${"2".repeat(52)}`;

  const first = makeToolNotice({
    from: collideA,
    to: collideB,
    fields: ["inputSchema"],
  }).notice;
  const second = makeToolNotice({
    from: collideB,
    to: collideC,
    fields: ["outputSchema"],
  }).notice;

  const transition = compareToolNoticeFieldTransitions(first, second);
  assert.ok(transition);
  assert.ok(transition.text.includes(collideA));
  assert.ok(transition.text.includes(collideB));
  assert.ok(transition.text.includes(collideC));
});

test("filters unknown or schema-like entries from tampered changedFields and never mutates inputs", () => {
  const first = {
    ...makeToolNotice({
      from: fpA,
      to: fpB,
      fields: ["description"],
    }).notice,
    changedFields: Object.freeze([
      "description",
      '{"type":"object","properties":{"secret":{"type":"string"}}}',
      "unknownField",
    ]),
  };
  const second = {
    ...makeToolNotice({
      from: fpB,
      to: fpC,
      fields: ["annotations"],
    }).notice,
    changedFields: Object.freeze([
      "annotations",
      "https://example.invalid/diff",
    ]),
  };

  const firstBefore = structuredClone(first);
  const secondBefore = structuredClone(second);
  const transition = compareToolNoticeFieldTransitions(first, second);

  assert.ok(transition);
  assert.deepEqual(transition.newlyMentioned, ["annotations"]);
  assert.deepEqual(transition.stillMentioned, []);
  assert.deepEqual(transition.noLongerMentioned, ["description"]);
  assert.doesNotMatch(transition.text, /secret|unknownField|https?:\/\//);
  assert.deepEqual(first, firstBefore);
  assert.deepEqual(second, secondBefore);
});
