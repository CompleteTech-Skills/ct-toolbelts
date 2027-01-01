import test from "node:test";
import assert from "node:assert/strict";
import {
  buildProviderReviewQuestionOrder,
  providerReviewQuestionOrderNodes,
} from "../packages/picker/src/provider-review-question-order.ts";
import {
  beltApprovalView,
  providerDisplayLabels,
  providerGroupKey,
  sortForApproval,
} from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = (outcome, reason = `${outcome} reason`) => ({
  outcome,
  reason,
  requiresHumanApproval:
    outcome === "approval-required" ||
    outcome === "paused" ||
    outcome === "unverified",
});

const item = (overrides) => ({
  id: overrides.id,
  kind: overrides.kind ?? "tool",
  name: overrides.name,
  version: overrides.version ?? "1.0.0",
  provider: overrides.provider ?? null,
  trust: overrides.trust ?? "Unverified source",
  flags: overrides.flags ?? [],
  decision: overrides.decision ?? decision("approval-required"),
  ...(overrides.origin === undefined ? {} : { origin: overrides.origin }),
});

function freezeDeep(value) {
  if (value === null || typeof value !== "object") return value;
  for (const child of Object.values(value)) freezeDeep(child);
  return Object.freeze(value);
}

test("numbers interleaved input in sortForApproval order and excludes covered, paused, and unverified rows", () => {
  const request = freezeDeep({
    requestId: "req-interleaved",
    belt: "large-review-belt",
    items: [
      item({
        id: "u-ask-2",
        kind: "skill",
        name: "zeta",
        version: "commit-z",
        provider: null,
        origin: {
          kind: "skill",
          repo: "github.com/example-org/unknown",
          path: "skills/zeta",
        },
      }),
      item({
        id: "b-covered",
        kind: "skill",
        name: "already-ok",
        version: "commit-ok",
        provider: "Beta",
        decision: decision("allowed"),
        origin: {
          kind: "skill",
          repo: "github.com/example-org/beta",
          path: "skills/ok",
        },
      }),
      item({
        id: "a-ask-2",
        kind: "skill",
        name: "second-alpha",
        version: "commit-a2",
        provider: "Alpha",
        origin: {
          kind: "skill",
          repo: "github.com/example-org/alpha",
          path: "skills/second",
        },
      }),
      item({
        id: "a-paused",
        kind: "tool",
        name: "held-tool",
        version: "sha256:held",
        provider: "Alpha",
        decision: decision("paused", "Paused by maintainer"),
        origin: { kind: "tool", server: "alpha-mcp" },
      }),
      item({
        id: "c-unverified",
        kind: "tool",
        name: "check-missing",
        version: "sha256:missing",
        provider: "Gamma",
        decision: decision("unverified", "Fingerprint not verified"),
        origin: { kind: "tool", server: "gamma-mcp" },
      }),
      item({
        id: "b-ask-1",
        kind: "tool",
        name: "middle-tool",
        version: "sha256:mid",
        provider: "Beta",
        origin: { kind: "tool", server: "beta-mcp" },
      }),
      item({
        id: "u-ask-1",
        kind: "skill",
        name: "alpha-unknown",
        version: "commit-u1",
        provider: null,
        origin: {
          kind: "skill",
          repo: "github.com/example-org/unknown",
          path: "skills/alpha",
        },
      }),
      item({
        id: "c-soft-warning",
        kind: "skill",
        name: "warned-covered",
        version: "commit-w",
        provider: "Gamma",
        decision: decision("soft-warning", "Minor changelog update"),
        origin: {
          kind: "skill",
          repo: "github.com/example-org/gamma",
          path: "skills/warned",
        },
      }),
      item({
        id: "a-ask-1",
        kind: "skill",
        name: "first-alpha",
        version: "commit-a1",
        provider: "Alpha",
        origin: {
          kind: "skill",
          repo: "github.com/example-org/alpha",
          path: "skills/first",
        },
      }),
      item({
        id: "d-paused-only",
        kind: "tool",
        name: "only-paused",
        version: "sha256:onlyp",
        provider: "Delta",
        decision: decision("paused", "Security hold"),
        origin: { kind: "tool", server: "delta-mcp" },
      }),
    ],
  });

  const sortedAsk = sortForApproval(request.items).ask;
  const guide = buildProviderReviewQuestionOrder(request);

  assert.equal(guide.readOnly, true);
  assert.equal(guide.requestId, "req-interleaved");
  assert.equal(guide.belt, "large-review-belt");
  assert.equal(guide.totalQuestions, 5);
  assert.equal(guide.totalRows, 10);
  assert.equal(guide.coveredCount, 2);
  assert.equal(guide.pausedCount, 2);
  assert.equal(guide.unverifiedCount, 1);

  assert.deepEqual(
    sortedAsk.map((entry) => entry.id),
    ["a-ask-1", "a-ask-2", "b-ask-1", "u-ask-1", "u-ask-2"],
  );

  assert.deepEqual(
    guide.providers.map((group) => ({
      provider: group.provider,
      label: group.label,
      questionCount: group.questionCount,
      firstQuestion: group.firstQuestion,
      lastQuestion: group.lastQuestion,
      firstId: group.firstItem?.id ?? null,
      lastId: group.lastItem?.id ?? null,
      coveredCount: group.coveredCount,
      pausedCount: group.pausedCount,
      unverifiedCount: group.unverifiedCount,
    })),
    [
      {
        provider: "Alpha",
        label: "Alpha",
        questionCount: 2,
        firstQuestion: 1,
        lastQuestion: 2,
        firstId: "a-ask-1",
        lastId: "a-ask-2",
        coveredCount: 0,
        pausedCount: 1,
        unverifiedCount: 0,
      },
      {
        provider: "Beta",
        label: "Beta",
        questionCount: 1,
        firstQuestion: 3,
        lastQuestion: 3,
        firstId: "b-ask-1",
        lastId: "b-ask-1",
        coveredCount: 1,
        pausedCount: 0,
        unverifiedCount: 0,
      },
      {
        provider: "Delta",
        label: "Delta",
        questionCount: 0,
        firstQuestion: null,
        lastQuestion: null,
        firstId: null,
        lastId: null,
        coveredCount: 0,
        pausedCount: 1,
        unverifiedCount: 0,
      },
      {
        provider: "Gamma",
        label: "Gamma",
        questionCount: 0,
        firstQuestion: null,
        lastQuestion: null,
        firstId: null,
        lastId: null,
        coveredCount: 1,
        pausedCount: 0,
        unverifiedCount: 1,
      },
      {
        provider: null,
        label: "Provider not known",
        questionCount: 2,
        firstQuestion: 4,
        lastQuestion: 5,
        firstId: "u-ask-1",
        lastId: "u-ask-2",
        coveredCount: 0,
        pausedCount: 0,
        unverifiedCount: 0,
      },
    ],
  );

  const delta = guide.providers.find((group) => group.provider === "Delta");
  const gamma = guide.providers.find((group) => group.provider === "Gamma");
  assert.match(delta.summary, /no questions/i);
  assert.match(delta.summary, /1 paused/i);
  assert.match(gamma.summary, /no questions/i);
  assert.match(gamma.summary, /1 covered/i);
  assert.match(gamma.summary, /1 unverified/i);
  assert.equal(Object.isFrozen(guide), true);
  assert.equal(Object.isFrozen(guide.providers), true);
});

test("keeps a real provider colliding with the unknown fallback label separate and aligned with the approval screen", () => {
  const fallback = "Provider not known";
  const request = {
    requestId: "req-collision",
    belt: "collision-belt",
    items: [
      item({
        id: "unknown-ask",
        kind: "skill",
        name: "mystery-skill",
        version: "commit-u",
        provider: null,
        origin: {
          kind: "skill",
          repo: "github.com/example-org/mystery",
          path: "skills/mystery",
        },
      }),
      item({
        id: "named-ask",
        kind: "skill",
        name: "named-skill",
        version: "commit-n",
        provider: fallback,
        origin: {
          kind: "skill",
          repo: "github.com/example-org/named",
          path: "skills/named",
        },
      }),
      item({
        id: "named-covered",
        kind: "tool",
        name: "named-tool",
        version: "sha256:named",
        provider: fallback,
        decision: decision("allowed"),
        origin: { kind: "tool", server: "named-mcp" },
      }),
      item({
        id: "acme-ask",
        kind: "tool",
        name: "acme-tool",
        version: "sha256:acme",
        provider: "Acme",
        origin: { kind: "tool", server: "acme-mcp" },
      }),
    ],
  };

  const screenLabels = providerDisplayLabels(request.items);
  const screenHtml = renderNodes(beltApprovalView(request, []).body);
  const screenHeadings = [...screenHtml.matchAll(/<h3>([^<]+)<\/h3>/g)].map(
    ([, text]) => text,
  );

  const guide = buildProviderReviewQuestionOrder(request);
  const namedGroup = guide.providers.find(
    (group) => group.key === providerGroupKey(fallback),
  );
  const unknownGroup = guide.providers.find(
    (group) => group.key === providerGroupKey(null),
  );

  assert.equal(guide.providers.length, 3);
  assert.notEqual(namedGroup.key, unknownGroup.key);
  assert.notEqual(namedGroup.label, unknownGroup.label);
  assert.equal(namedGroup.label, screenLabels.get(providerGroupKey(fallback)));
  assert.equal(unknownGroup.label, screenLabels.get(providerGroupKey(null)));
  assert.deepEqual(
    guide.providers
      .filter((group) => group.questionCount > 0)
      .map((group) => group.label),
    screenHeadings,
  );
  assert.equal(namedGroup.firstQuestion, 2);
  assert.equal(namedGroup.lastQuestion, 2);
  assert.equal(unknownGroup.firstQuestion, 3);
  assert.equal(unknownGroup.lastQuestion, 3);
});

test("distinguishes duplicate tool names by origin and version in first and last entries", () => {
  const request = {
    requestId: "req-dupes",
    belt: "duplicate-tools-belt",
    items: [
      item({
        id: "tool-server-b-v2",
        kind: "tool",
        name: "search",
        version: "sha256:bbbb2222",
        provider: "Shared",
        origin: { kind: "tool", server: "server-b" },
      }),
      item({
        id: "tool-server-a-v1",
        kind: "tool",
        name: "search",
        version: "sha256:aaaa1111",
        provider: "Shared",
        origin: { kind: "tool", server: "server-a" },
      }),
      item({
        id: "tool-server-a-v2",
        kind: "tool",
        name: "search",
        version: "sha256:aaaa2222",
        provider: "Shared",
        origin: { kind: "tool", server: "server-a" },
      }),
      item({
        id: "skill-alpha",
        kind: "skill",
        name: "helper",
        version: "commit-111",
        provider: "SkillsCo",
        origin: {
          kind: "skill",
          repo: "github.com/example-org/skills",
          path: "skills/one",
        },
      }),
      item({
        id: "skill-beta",
        kind: "skill",
        name: "helper",
        version: "commit-222",
        provider: "SkillsCo",
        origin: {
          kind: "skill",
          repo: "github.com/example-org/skills",
          path: "skills/two",
        },
      }),
    ],
  };

  const guide = buildProviderReviewQuestionOrder(request);
  const shared = guide.providers.find((group) => group.provider === "Shared");
  const skillsCo = guide.providers.find(
    (group) => group.provider === "SkillsCo",
  );

  assert.equal(shared.firstQuestion, 1);
  assert.equal(shared.lastQuestion, 3);
  assert.notEqual(shared.firstItem.label, shared.lastItem.label);
  assert.match(shared.firstItem.label, /search/);
  assert.match(shared.firstItem.label, /server: server-a/);
  assert.match(shared.firstItem.label, /sha256:aaaa1111/);
  assert.match(shared.lastItem.label, /search/);
  assert.match(shared.lastItem.label, /server: server-b/);
  assert.match(shared.lastItem.label, /sha256:bbbb2222/);

  assert.equal(skillsCo.firstQuestion, 4);
  assert.equal(skillsCo.lastQuestion, 5);
  assert.notEqual(skillsCo.firstItem.label, skillsCo.lastItem.label);
  assert.match(skillsCo.firstItem.label, /github\.com\/example-org\/skills/);
  assert.match(skillsCo.firstItem.label, /skills\/one/);
  assert.match(skillsCo.firstItem.label, /commit-111/);
  assert.match(skillsCo.lastItem.label, /skills\/two/);
  assert.match(skillsCo.lastItem.label, /commit-222/);
});

test("renumbers cleanly when a refresh resolves the middle group without mutating the prior snapshot", () => {
  const before = {
    requestId: "req-refresh-1",
    belt: "refresh-belt",
    items: [
      item({
        id: "alpha-1",
        kind: "skill",
        name: "alpha-one",
        version: "commit-a1",
        provider: "Alpha",
        origin: {
          kind: "skill",
          repo: "github.com/example-org/alpha",
          path: "skills/one",
        },
      }),
      item({
        id: "middle-1",
        kind: "tool",
        name: "middle-one",
        version: "sha256:m1",
        provider: "Middle",
        origin: { kind: "tool", server: "middle-mcp" },
      }),
      item({
        id: "middle-2",
        kind: "tool",
        name: "middle-two",
        version: "sha256:m2",
        provider: "Middle",
        origin: { kind: "tool", server: "middle-mcp" },
      }),
      item({
        id: "omega-1",
        kind: "skill",
        name: "omega-one",
        version: "commit-o1",
        provider: "Omega",
        origin: {
          kind: "skill",
          repo: "github.com/example-org/omega",
          path: "skills/one",
        },
      }),
      item({
        id: "omega-2",
        kind: "skill",
        name: "omega-two",
        version: "commit-o2",
        provider: "Omega",
        origin: {
          kind: "skill",
          repo: "github.com/example-org/omega",
          path: "skills/two",
        },
      }),
    ],
  };

  const beforeGuide = buildProviderReviewQuestionOrder(before);
  assert.equal(beforeGuide.totalQuestions, 5);
  assert.deepEqual(
    beforeGuide.providers.map((group) => [
      group.provider,
      group.firstQuestion,
      group.lastQuestion,
    ]),
    [
      ["Alpha", 1, 1],
      ["Middle", 2, 3],
      ["Omega", 4, 5],
    ],
  );

  const after = {
    requestId: "req-refresh-2",
    belt: "refresh-belt",
    items: before.items.map((entry) =>
      entry.provider === "Middle"
        ? { ...entry, decision: decision("allowed") }
        : entry,
    ),
  };

  const afterGuide = buildProviderReviewQuestionOrder(after);
  assert.equal(afterGuide.totalQuestions, 3);
  assert.deepEqual(
    afterGuide.providers.map((group) => [
      group.provider,
      group.firstQuestion,
      group.lastQuestion,
    ]),
    [
      ["Alpha", 1, 1],
      ["Middle", null, null],
      ["Omega", 2, 3],
    ],
  );
  const middleAfter = afterGuide.providers.find(
    (group) => group.provider === "Middle",
  );
  assert.equal(middleAfter.coveredCount, 2);
  assert.match(middleAfter.summary, /no questions/i);
  assert.match(middleAfter.summary, /2 covered/i);

  // Earlier snapshot stays untouched after refresh.
  assert.equal(beforeGuide.totalQuestions, 5);
  assert.equal(beforeGuide.providers[1].firstQuestion, 2);
  assert.equal(beforeGuide.providers[2].firstQuestion, 4);
});

test("renders read-only guide markup with no approval actions or form inputs", () => {
  const request = {
    requestId: "req-render",
    belt: "render-belt",
    items: [
      item({
        id: "t-1",
        kind: "tool",
        name: "lookup",
        version: "sha256:1111",
        provider: "Acme",
        origin: { kind: "tool", server: "acme-mcp" },
      }),
      item({
        id: "t-2",
        kind: "tool",
        name: "lookup",
        version: "sha256:2222",
        provider: "Acme",
        decision: decision("paused", "Hold"),
        origin: { kind: "tool", server: "acme-backup" },
      }),
      item({
        id: "s-1",
        kind: "skill",
        name: "audit",
        version: "commit-audit",
        provider: "Bravo",
        decision: decision("allowed"),
        origin: {
          kind: "skill",
          repo: "github.com/example-org/bravo",
          path: "skills/audit",
        },
      }),
    ],
  };

  const guide = buildProviderReviewQuestionOrder(request);
  const html = renderNodes(providerReviewQuestionOrderNodes(guide));

  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<input\b/i);
  assert.match(html, /Acme/);
  assert.match(html, /Question 1 of 1/);
  assert.match(html, /server: acme-mcp/);
  assert.match(html, /sha256:1111/);
  assert.match(html, /Bravo/);
  assert.match(html, /No questions/i);
  assert.match(html, /1 covered/i);
});

test("handles an empty request and all-non-question requests cleanly", () => {
  const emptyGuide = buildProviderReviewQuestionOrder({
    requestId: "req-empty",
    belt: "empty-belt",
    items: [],
  });
  assert.equal(emptyGuide.totalQuestions, 0);
  assert.equal(emptyGuide.totalRows, 0);
  assert.deepEqual(emptyGuide.providers, []);

  const emptyHtml = renderNodes(providerReviewQuestionOrderNodes(emptyGuide));
  assert.match(emptyHtml, /No items to review/i);
  assert.doesNotMatch(emptyHtml, /<form\b/i);

  const blockedOnlyGuide = buildProviderReviewQuestionOrder({
    requestId: "req-blocked",
    belt: "blocked-belt",
    items: [
      item({
        id: "u-1",
        kind: "tool",
        name: "mystery",
        version: "sha256:m",
        provider: "CheckMe",
        decision: decision("unverified", "Missing signature"),
      }),
    ],
  });
  assert.equal(blockedOnlyGuide.totalQuestions, 0);
  assert.equal(blockedOnlyGuide.unverifiedCount, 1);
  assert.equal(blockedOnlyGuide.providers[0].firstQuestion, null);
  assert.equal(blockedOnlyGuide.providers[0].lastQuestion, null);
  assert.match(blockedOnlyGuide.providers[0].summary, /no questions/i);
  assert.match(blockedOnlyGuide.providers[0].summary, /1 unverified/i);
});
