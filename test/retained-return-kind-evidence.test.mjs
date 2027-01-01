import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import { summarizeRetainedContextReturn } from "../packages/picker/src/retained-context-return-summary.ts";

const item = (id, tokens, overrides = {}) => ({
  id,
  kind: "skill",
  name: id,
  tokens,
  loaded: false,
  inContext: true,
  ...overrides,
});

function summaryParagraphs(summarySection) {
  assert.ok(summarySection !== null, "expected summarySection to be rendered");
  return renderNodes([summarySection])
    .split(/<p>|<\/p>/)
    .filter((_, index) => index % 2 === 1);
}

test("separates reloaded, cleared, absent, still-retained and kind-mismatch items in forward direction", () => {
  const previousSnapshot = [
    item("id:reloaded", 100, { name: "shared" }),
    item("id:cleared", 120, { name: "shared" }),
    item("id:absent", 140, { name: "absent-skill" }),
    item("id:still", 200, { name: "kept" }),
    item("id:replaced", 180, { kind: "skill", name: "shared" }),
  ];
  const currentSnapshot = [
    item("id:reloaded", 100, { name: "shared", loaded: true }),
    item("id:cleared", 120, {
      name: "shared",
      loaded: false,
      inContext: false,
    }),
    item("id:still", 260, { name: "kept" }),
    item("id:replaced", 320, {
      kind: "tool",
      name: "shared",
      loaded: false,
      inContext: true,
      definitionInContext: true,
    }),
  ];

  const result = summarizeRetainedContextReturn({
    previousSnapshot,
    currentSnapshot,
    newSession: { supported: true },
  });

  assert.deepEqual(
    result.reloaded.map((entry) => [entry.id, entry.kind, entry.name]),
    [["id:reloaded", "skill", "shared"]],
  );
  assert.deepEqual(
    result.leftConversation.map(({ item: left, reason }) => [
      left.id,
      left.kind,
      reason,
    ]),
    [
      ["id:replaced", "skill", "kind-mismatch"],
      ["id:absent", "skill", "not-in-snapshot"],
      ["id:cleared", "skill", "left-context"],
    ],
  );
  assert.deepEqual(
    result.stillRetained.map(({ item: kept, tokenDifference }) => [
      kept.id,
      tokenDifference,
    ]),
    [["id:still", 60]],
  );
  assert.deepEqual(
    result.newlyRetained.map((entry) => [entry.id, entry.kind, entry.tokens]),
    [["id:replaced", "tool", 320]],
  );
  assert.deepEqual(
    result.currentRetained.map((entry) => [entry.id, entry.kind]),
    [
      ["id:replaced", "tool"],
      ["id:still", "skill"],
    ],
  );

  const paragraphs = summaryParagraphs(result.summarySection);
  assert.equal(paragraphs.length, 5);
  assert.match(paragraphs[0], /^Loaded again: skill shared \(id:reloaded\)\.$/);
  assert.match(
    paragraphs[1],
    /^Left the conversation: skill shared \(id:cleared\)\.$/,
  );
  assert.match(
    paragraphs[2],
    /^No longer in the latest snapshot: skill absent-skill\. Missing measurements do not confirm that anything was cleared\.$/,
  );
  assert.match(
    paragraphs[3],
    /^Same ID now describes another kind: id:replaced: skill shared is now tool shared\. This does not confirm that the earlier item was cleared or that its size changed\.$/,
  );
  assert.match(
    paragraphs[4],
    /^Estimate changed for skill kept: 200 to 260 tokens \(\+60\)\.$/,
  );

  // Replacement must not be grouped with absent or cleared lines, nor report an estimate change.
  assert.doesNotMatch(paragraphs[1], /id:replaced/);
  assert.doesNotMatch(paragraphs[2], /id:replaced/);
  assert.doesNotMatch(paragraphs[4], /id:replaced|shared/);

  const retainedHtml = renderNodes([result.retained]);
  assert.match(retainedHtml, /Still in the conversation/);
  assert.match(retainedHtml, /tool: shared \(id:replaced\)/);
  assert.match(retainedHtml, /about 320 tokens \(estimate\)/);
  assert.match(retainedHtml, /skill: kept/);
  assert.match(retainedHtml, /Start a new session/);
  assert.match(retainedHtml, /name="action" value="new-session"/);

  assert.equal(
    result.announcement,
    `${paragraphs.join(" ")} Still in the conversation: tool shared (id:replaced), skill kept. These unloaded items still use context and count in the load score.`,
  );
});

test("separates reloaded, cleared, absent, still-retained and kind-mismatch items in reverse direction", () => {
  const previousSnapshot = [
    item("id:reloaded", 100, {
      kind: "tool",
      name: "shared",
      definitionInContext: true,
    }),
    item("id:cleared", 120, {
      kind: "tool",
      name: "shared",
      definitionInContext: true,
    }),
    item("id:absent", 140, {
      kind: "tool",
      name: "absent-tool",
      definitionInContext: true,
    }),
    item("id:still", 260, { kind: "skill", name: "kept" }),
    item("id:replaced", 320, {
      kind: "tool",
      name: "old-name",
      definitionInContext: true,
    }),
  ];
  const currentSnapshot = [
    item("id:reloaded", 100, {
      kind: "tool",
      name: "shared",
      loaded: true,
      definitionInContext: false,
    }),
    item("id:cleared", 120, {
      kind: "tool",
      name: "shared",
      definitionInContext: false,
    }),
    item("id:still", 200, { kind: "skill", name: "kept" }),
    item("id:replaced", 180, {
      kind: "skill",
      name: "new-name",
      loaded: false,
      inContext: true,
    }),
  ];

  const result = summarizeRetainedContextReturn({
    previousSnapshot,
    currentSnapshot,
    newSession: {
      supported: false,
      reason: "This agent cannot start a new session.",
    },
  });

  assert.deepEqual(
    result.leftConversation.map(({ item: left, reason }) => [
      left.id,
      left.kind,
      reason,
    ]),
    [
      ["id:replaced", "tool", "kind-mismatch"],
      ["id:absent", "tool", "not-in-snapshot"],
      ["id:cleared", "tool", "left-context"],
    ],
  );
  assert.deepEqual(
    result.newlyRetained.map((entry) => [entry.id, entry.kind, entry.name]),
    [["id:replaced", "skill", "new-name"]],
  );

  const paragraphs = summaryParagraphs(result.summarySection);
  assert.equal(paragraphs.length, 5);
  assert.match(paragraphs[0], /^Loaded again: tool shared \(id:reloaded\)\.$/);
  assert.match(
    paragraphs[1],
    /^Left the conversation: tool shared \(id:cleared\)\.$/,
  );
  assert.match(
    paragraphs[2],
    /^No longer in the latest snapshot: tool absent-tool\. Missing measurements do not confirm that anything was cleared\.$/,
  );
  assert.match(
    paragraphs[3],
    /^Same ID now describes another kind: id:replaced: tool old-name is now skill new-name\. This does not confirm that the earlier item was cleared or that its size changed\.$/,
  );
  assert.match(
    paragraphs[4],
    /^Estimate changed for skill kept: 260 to 200 tokens \(-60\)\.$/,
  );

  const retainedHtml = renderNodes([result.retained]);
  assert.match(retainedHtml, /Still in the conversation/);
  assert.match(retainedHtml, /skill: new-name/);
  assert.match(retainedHtml, /This agent cannot start a new session\./);
  assert.match(retainedHtml, /Start a new session in your agent\./);
  assert.doesNotMatch(retainedHtml, /<form\b/i);
  assert.doesNotMatch(retainedHtml, /<button\b/i);

  assert.equal(
    result.announcement,
    `${paragraphs.join(" ")} Still in the conversation: skill kept, skill new-name. These unloaded items still use context and count in the load score.`,
  );
});

test("disambiguates namesakes when a non-retained replacement shares a name with another item", () => {
  const result = summarizeRetainedContextReturn({
    previousSnapshot: [
      item("id:changed", 150, { kind: "skill", name: "alpha" }),
      item("id:other", 100, {
        kind: "tool",
        name: "beta",
        definitionInContext: true,
      }),
    ],
    currentSnapshot: [
      item("id:changed", 200, {
        kind: "tool",
        name: "beta",
        loaded: true,
        definitionInContext: true,
      }),
      item("id:other", 100, {
        kind: "tool",
        name: "beta",
        loaded: false,
        inContext: false,
        definitionInContext: false,
      }),
    ],
    newSession: { supported: true },
  });

  assert.deepEqual(
    result.leftConversation.map(({ item: left, reason }) => [left.id, reason]),
    [
      ["id:changed", "kind-mismatch"],
      ["id:other", "left-context"],
    ],
  );
  assert.deepEqual(result.newlyRetained, []);
  assert.deepEqual(result.currentRetained, []);
  assert.equal(result.retained, null);

  const paragraphs = summaryParagraphs(result.summarySection);
  assert.equal(paragraphs.length, 2);
  assert.match(
    paragraphs[0],
    /^Left the conversation: tool beta \(id:other\)\.$/,
  );
  assert.match(
    paragraphs[1],
    /^Same ID now describes another kind: id:changed: skill alpha is now tool beta\. This does not confirm that the earlier item was cleared or that its size changed\.$/,
  );
  assert.equal(result.announcement, paragraphs.join(" "));
});

test("omits current list and session offer when only a non-retained kind mismatch remains", () => {
  const result = summarizeRetainedContextReturn({
    previousSnapshot: [item("id:only", 250, { kind: "skill", name: "solo" })],
    currentSnapshot: [
      item("id:only", 900, {
        kind: "tool",
        name: "solo",
        loaded: false,
        inContext: true,
        definitionInContext: false,
      }),
    ],
    newSession: { supported: true },
  });

  assert.deepEqual(result.reloaded, []);
  assert.deepEqual(result.stillRetained, []);
  assert.deepEqual(result.newlyRetained, []);
  assert.deepEqual(result.currentRetained, []);
  assert.equal(result.retained, null);
  assert.deepEqual(
    result.leftConversation.map(({ item: left, reason }) => [left.id, reason]),
    [["id:only", "kind-mismatch"]],
  );

  const html = renderNodes(result.body);
  assert.match(
    html,
    /Same ID now describes another kind: id:only: skill solo is now tool solo\. This does not confirm that the earlier item was cleared or that its size changed\./,
  );
  assert.doesNotMatch(html, /No longer in the latest snapshot/);
  assert.doesNotMatch(html, /Left the conversation/);
  assert.doesNotMatch(html, /Estimate changed for/);
  assert.doesNotMatch(html, /Still in the conversation/);
  assert.doesNotMatch(html, /Start a new session/);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);

  assert.equal(
    result.announcement,
    "Same ID now describes another kind: id:only: skill solo is now tool solo. This does not confirm that the earlier item was cleared or that its size changed.",
  );
});

test("escapes hostile ids and replacement names in the rendered page", () => {
  const hostileId = `id<script>`;
  const hostileOld = `old"name`;
  const hostileNew = `<img src=x onerror="alert(1)">`;
  const result = summarizeRetainedContextReturn({
    previousSnapshot: [
      item(hostileId, 100, { kind: "skill", name: hostileOld }),
    ],
    currentSnapshot: [
      item(hostileId, 150, {
        kind: "tool",
        name: hostileNew,
        loaded: false,
        inContext: true,
        definitionInContext: true,
      }),
    ],
    newSession: { supported: true },
  });

  const page = renderPage({
    title: "Return summary",
    body: result.body,
    announcement: result.announcement,
  });
  assert.doesNotMatch(page, /<script>/i);
  assert.doesNotMatch(page, /<img\b/i);
  assert.match(
    page,
    /id&lt;script&gt;: skill old&quot;name is now tool &lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;\./,
  );
});
