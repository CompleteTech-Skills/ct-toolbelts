import test from "node:test";
import assert from "node:assert/strict";
import {
  beltReviewProgress,
  beltReviewProgressView,
  summarizeBeltReviewRequest,
  UNKNOWN_PROVIDER_LABEL,
} from "../packages/picker/src/belt-review-progress.ts";
import {
  beltReviewIdentityKey,
  beltReviewRequest,
} from "../packages/picker/src/belt-review-rows.ts";
import {
  beltApprovalView,
  readBeltApproval,
  sortForApproval,
} from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = (outcome, reason = `${outcome} from synthetic facts`) => ({
  outcome,
  reason,
  requiresHumanApproval:
    outcome === "approval-required" ||
    outcome === "paused" ||
    outcome === "unverified",
});

const skillId = (repo, path) => ({ kind: "skill", repo, path });
const toolId = (server, name) => ({ kind: "tool", server, name });

const fact = (identity, version, extra = {}) => ({
  identity,
  version,
  trust: "Synthetic trust",
  flags: [],
  provider: UNKNOWN_PROVIDER_LABEL,
  decision: decision("approval-required"),
  ...extra,
});

function hiddenItems(html) {
  return [
    ...html.matchAll(/<input type="hidden" name="item" value="([^"]+)">/g),
  ].map(([, encoded]) => JSON.parse(encoded.replaceAll("&quot;", '"')));
}

function askHeadings(html) {
  return [...html.matchAll(/<h3>([^<]+)<\/h3>/g)].map(([, text]) => text);
}

test("keeps a named provider matching the fallback text separate from unknown rows and tracks refresh", () => {
  const belt = {
    format_version: 1,
    name: "provider-collision-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "named-covered",
        repo: "github.com/example-org/named",
        path: "skills/covered",
        commit: "commit-named-covered",
      },
      {
        kind: "skill",
        name: "named-ask",
        repo: "github.com/example-org/named",
        path: "skills/ask",
        commit: "commit-named-ask",
      },
      {
        kind: "tool",
        server: "named-server",
        package: "npm:@example-org/named-server@1.0.0",
        tools: [{ name: "paused_tool", fingerprint: "fp-paused-tool" }],
      },
      {
        kind: "skill",
        name: "unknown-one",
        repo: "github.com/example-org/mystery",
        path: "skills/one",
        commit: "commit-unknown-one",
      },
      {
        kind: "skill",
        name: "unknown-two",
        repo: "github.com/example-org/mystery",
        path: "skills/two",
        commit: "commit-unknown-two",
      },
      {
        kind: "skill",
        name: "acme-ask",
        repo: "github.com/example-org/acme",
        path: "skills/acme",
        commit: "commit-acme-ask",
      },
    ],
  };

  const beforeFacts = [
    fact(
      skillId("github.com/example-org/named", "skills/covered"),
      "commit-named-covered",
      {
        provider: UNKNOWN_PROVIDER_LABEL,
        trust: "Verified publisher",
        flags: [],
        decision: decision("allowed"),
      },
    ),
    fact(
      skillId("github.com/example-org/named", "skills/ask"),
      "commit-named-ask",
      {
        provider: UNKNOWN_PROVIDER_LABEL,
        trust: "Org curated",
        flags: ["network-access"],
        decision: decision("approval-required"),
      },
    ),
    fact(toolId("named-server", "paused_tool"), "fp-paused-tool", {
      provider: UNKNOWN_PROVIDER_LABEL,
      trust: "Org curated",
      flags: ["flagged-scan"],
      decision: decision("paused", "Security review paused this tool."),
    }),
    fact(
      skillId("github.com/example-org/mystery", "skills/one"),
      "commit-unknown-one",
      {
        provider: null,
        trust: "Unverified source",
        flags: ["unknown-publisher"],
        decision: decision("approval-required"),
      },
    ),
    fact(
      skillId("github.com/example-org/mystery", "skills/two"),
      "commit-unknown-two",
      {
        provider: null,
        trust: "Unverified source",
        flags: ["no-signature"],
        decision: decision("approval-required"),
      },
    ),
    fact(
      skillId("github.com/example-org/acme", "skills/acme"),
      "commit-acme-ask",
      {
        provider: "Acme",
        trust: "Partner",
        flags: [],
        decision: decision("approval-required"),
      },
    ),
  ];

  const beforeRequest = beltReviewRequest(belt, "req-before", beforeFacts);
  const beforeProgress = beltReviewProgress(belt, "req-before", beforeFacts);
  assert.deepEqual(beforeProgress, summarizeBeltReviewRequest(beforeRequest));

  assert.equal(beforeProgress.total, 6);
  assert.equal(beforeProgress.needsDecision, 4);
  assert.equal(beforeProgress.covered, 1);
  assert.equal(beforeProgress.paused, 1);
  assert.equal(beforeProgress.unverified, 0);
  assert.equal(beforeProgress.hasApprovalQuestions, true);
  assert.equal(beforeProgress.providers.length, 3);

  const [acmeGroup, namedGroup, unknownGroup] = beforeProgress.providers;
  assert.equal(acmeGroup.provider, "Acme");
  assert.equal(acmeGroup.label, "Acme");
  assert.equal(acmeGroup.total, 1);
  assert.equal(acmeGroup.needsDecision, 1);

  assert.equal(namedGroup.provider, UNKNOWN_PROVIDER_LABEL);
  assert.equal(namedGroup.label, `${UNKNOWN_PROVIDER_LABEL} (named provider)`);
  assert.equal(namedGroup.total, 3);
  assert.equal(namedGroup.needsDecision, 1);
  assert.equal(namedGroup.covered, 1);
  assert.equal(namedGroup.paused, 1);
  assert.equal(namedGroup.pausedItems.length, 1);
  assert.equal(namedGroup.pausedItems[0].name, "paused_tool");

  assert.equal(unknownGroup.provider, null);
  assert.equal(
    unknownGroup.label,
    `${UNKNOWN_PROVIDER_LABEL} (unknown publisher)`,
  );
  assert.equal(unknownGroup.total, 2);
  assert.equal(unknownGroup.needsDecision, 2);
  assert.equal(unknownGroup.covered, 0);
  assert.equal(unknownGroup.paused, 0);
  assert.notEqual(namedGroup.label, unknownGroup.label);

  const beforeHtml = renderNodes(
    beltReviewProgressView(beforeRequest, []).body,
  );
  const beforeHeadings = askHeadings(beforeHtml);
  assert.deepEqual(beforeHeadings, [
    "Acme",
    `${UNKNOWN_PROVIDER_LABEL} (named provider)`,
    `${UNKNOWN_PROVIDER_LABEL} (unknown publisher)`,
  ]);
  assert.equal(new Set(beforeHeadings).size, beforeHeadings.length);

  const beforeHidden = hiddenItems(beforeHtml);
  const beforeAsk = sortForApproval(beforeRequest.items).ask;
  assert.deepEqual(
    beforeHidden,
    beforeAsk.map(({ id, version }) => [id, version]),
  );
  assert.equal(
    beforeHidden.length,
    beforeProgress.providers.reduce((sum, g) => sum + g.needsDecision, 0),
  );
  assert.equal(
    beforeProgress.providers.reduce((sum, g) => sum + g.total, 0),
    beforeRequest.items.length,
  );

  // Covered item and paused tool must stay out of questions.
  const coveredId = beltReviewIdentityKey(
    skillId("github.com/example-org/named", "skills/covered"),
  );
  const pausedId = beltReviewIdentityKey(toolId("named-server", "paused_tool"));
  assert.ok(!beforeHidden.some(([id]) => id === coveredId));
  assert.ok(!beforeHidden.some(([id]) => id === pausedId));

  // Pending items show version, trust, and flags beside them.
  assert.match(
    beforeHtml,
    /named-ask[\s\S]*Version: commit-named-ask[\s\S]*Trust: Org curated[\s\S]*Flags: network-access/,
  );
  assert.match(
    beforeHtml,
    /unknown-one[\s\S]*Version: commit-unknown-one[\s\S]*Trust: Unverified source[\s\S]*Flags: unknown-publisher/,
  );
  assert.match(
    beforeHtml,
    /unknown-two[\s\S]*Version: commit-unknown-two[\s\S]*Trust: Unverified source[\s\S]*Flags: no-signature/,
  );
  assert.match(
    beforeHtml,
    /acme-ask[\s\S]*Version: commit-acme-ask[\s\S]*Trust: Partner[\s\S]*Flags: No flags/,
  );

  // Read-only covered and blocked rows also distinguish named vs unknown labels.
  assert.match(
    beforeHtml,
    new RegExp(
      `Provider: ${UNKNOWN_PROVIDER_LABEL} \\(named provider\\)[\\s\\S]*named-covered`,
    ),
  );
  assert.match(
    beforeHtml,
    new RegExp(
      `Provider: ${UNKNOWN_PROVIDER_LABEL} \\(named provider\\)[\\s\\S]*paused_tool`,
    ),
  );

  // Submit rules reject covered item and accept exact actionable set.
  assert.equal(
    readBeltApproval(
      {
        request: ["req-before"],
        item: [JSON.stringify([coveredId, "commit-named-covered"])],
      },
      beforeRequest,
    ).ok,
    false,
  );
  assert.equal(
    readBeltApproval(
      {
        request: ["req-before"],
        item: beforeAsk.map(({ id, version }) => JSON.stringify([id, version])),
      },
      beforeRequest,
    ).ok,
    true,
  );

  // Refresh resolves one unknown item into the named provider (now allowed),
  // leaves one unknown item pending, and keeps the paused tool paused.
  const afterFacts = beforeFacts.map((entry) =>
    entry.version === "commit-unknown-one"
      ? {
          ...entry,
          provider: UNKNOWN_PROVIDER_LABEL,
          trust: "Verified publisher",
          flags: [],
          decision: decision("allowed"),
        }
      : entry,
  );

  const afterRequest = beltReviewRequest(belt, "req-after", afterFacts);
  const afterProgress = beltReviewProgress(belt, "req-after", afterFacts);
  assert.deepEqual(afterProgress, summarizeBeltReviewRequest(afterRequest));

  assert.equal(afterProgress.total, 6);
  assert.equal(afterProgress.needsDecision, 3);
  assert.equal(afterProgress.covered, 2);
  assert.equal(afterProgress.paused, 1);
  assert.equal(afterProgress.providers.length, 3);

  const [afterAcme, afterNamed, afterUnknown] = afterProgress.providers;
  assert.equal(afterAcme.total, 1);
  assert.equal(afterAcme.needsDecision, 1);

  assert.equal(afterNamed.provider, UNKNOWN_PROVIDER_LABEL);
  assert.equal(afterNamed.label, `${UNKNOWN_PROVIDER_LABEL} (named provider)`);
  assert.equal(afterNamed.total, 4);
  assert.equal(afterNamed.needsDecision, 1);
  assert.equal(afterNamed.covered, 2);
  assert.equal(afterNamed.paused, 1);
  assert.deepEqual(
    afterNamed.pausedItems.map((item) => item.id),
    [pausedId],
  );

  assert.equal(afterUnknown.provider, null);
  assert.equal(
    afterUnknown.label,
    `${UNKNOWN_PROVIDER_LABEL} (unknown publisher)`,
  );
  assert.equal(afterUnknown.total, 1);
  assert.equal(afterUnknown.needsDecision, 1);
  assert.equal(afterUnknown.covered, 0);
  assert.equal(afterUnknown.paused, 0);

  const afterHtml = renderNodes(beltReviewProgressView(afterRequest, []).body);
  const afterHeadings = askHeadings(afterHtml);
  assert.deepEqual(afterHeadings, [
    "Acme",
    `${UNKNOWN_PROVIDER_LABEL} (named provider)`,
    `${UNKNOWN_PROVIDER_LABEL} (unknown publisher)`,
  ]);

  const afterHidden = hiddenItems(afterHtml);
  const afterAsk = sortForApproval(afterRequest.items).ask;
  const resolvedId = beltReviewIdentityKey(
    skillId("github.com/example-org/mystery", "skills/one"),
  );
  const remainingUnknownId = beltReviewIdentityKey(
    skillId("github.com/example-org/mystery", "skills/two"),
  );

  assert.deepEqual(
    afterHidden,
    afterAsk.map(({ id, version }) => [id, version]),
  );
  assert.equal(afterHidden.length, 3);
  assert.ok(!afterHidden.some(([id]) => id === resolvedId));
  assert.ok(afterHidden.some(([id]) => id === remainingUnknownId));
  assert.ok(!afterHidden.some(([id]) => id === coveredId));
  assert.ok(!afterHidden.some(([id]) => id === pausedId));

  // Stale submission from before refresh must be rejected.
  assert.equal(
    readBeltApproval(
      {
        request: ["req-before"],
        item: beforeAsk.map(({ id, version }) => JSON.stringify([id, version])),
      },
      afterRequest,
    ).ok,
    false,
  );
  assert.equal(
    readBeltApproval(
      {
        request: ["req-after"],
        item: afterAsk.map(({ id, version }) => JSON.stringify([id, version])),
      },
      afterRequest,
    ).ok,
    true,
  );
});

test("disambiguates even when named fallback provider appears only in covered items", () => {
  const belt = {
    format_version: 1,
    name: "covered-collision-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "named-covered",
        repo: "github.com/example-org/named",
        path: "covered",
        commit: "c-named-cov",
      },
      {
        kind: "skill",
        name: "unknown-pending",
        repo: "github.com/example-org/unknown",
        path: "pending",
        commit: "c-unk-pend",
      },
    ],
  };

  const request = beltReviewRequest(belt, "req-cov-col", [
    fact(skillId("github.com/example-org/named", "covered"), "c-named-cov", {
      provider: UNKNOWN_PROVIDER_LABEL,
      decision: decision("allowed"),
    }),
    fact(skillId("github.com/example-org/unknown", "pending"), "c-unk-pend", {
      provider: null,
      decision: decision("approval-required"),
    }),
  ]);
  const progress = summarizeBeltReviewRequest(request);
  assert.deepEqual(
    progress.providers.map(({ provider, label }) => ({ provider, label })),
    [
      {
        provider: UNKNOWN_PROVIDER_LABEL,
        label: `${UNKNOWN_PROVIDER_LABEL} (named provider)`,
      },
      {
        provider: null,
        label: `${UNKNOWN_PROVIDER_LABEL} (unknown publisher)`,
      },
    ],
  );

  const html = renderNodes(beltReviewProgressView(request, []).body);
  assert.deepEqual(askHeadings(html), [
    `${UNKNOWN_PROVIDER_LABEL} (unknown publisher)`,
  ]);
  assert.match(
    html,
    new RegExp(
      `Provider: ${UNKNOWN_PROVIDER_LABEL} \\(named provider\\)[\\s\\S]*named-covered`,
    ),
  );
});

test("separates identical item name and version when one has named fallback label and one is null", () => {
  const request = {
    requestId: "req-same-name",
    belt: "same-name-belt",
    items: [
      {
        id: "unknown-row",
        kind: "skill",
        name: "helper",
        version: "v1.0.0",
        provider: null,
        trust: "Unverified",
        flags: ["no-signature"],
        decision: decision("approval-required"),
      },
      {
        id: "named-row",
        kind: "skill",
        name: "helper",
        version: "v1.0.0",
        provider: UNKNOWN_PROVIDER_LABEL,
        trust: "Named trust",
        flags: ["flag-a"],
        decision: decision("approval-required"),
      },
    ],
  };

  const html = renderNodes(beltApprovalView(request, []).body);
  assert.deepEqual(askHeadings(html), [
    `${UNKNOWN_PROVIDER_LABEL} (named provider)`,
    `${UNKNOWN_PROVIDER_LABEL} (unknown publisher)`,
  ]);
  assert.deepEqual(hiddenItems(html), [
    ["named-row", "v1.0.0"],
    ["unknown-row", "v1.0.0"],
  ]);
});

test("keeps default unknown label when no provider supplies the fallback text", () => {
  const request = {
    requestId: "req-no-collision",
    belt: "normal-belt",
    items: [
      {
        id: "unknown-row",
        kind: "skill",
        name: "mystery",
        version: "v1.0.0",
        provider: null,
        trust: "Unverified",
        flags: [],
        decision: decision("approval-required"),
      },
    ],
  };

  const progress = summarizeBeltReviewRequest(request);
  assert.equal(progress.providers[0].provider, null);
  assert.equal(progress.providers[0].label, UNKNOWN_PROVIDER_LABEL);

  const html = renderNodes(beltReviewProgressView(request, []).body);
  assert.deepEqual(askHeadings(html), [UNKNOWN_PROVIDER_LABEL]);
});

test("keeps generated fallback labels unique from supplied provider names", () => {
  const namedLabel = `${UNKNOWN_PROVIDER_LABEL} (named provider)`;
  const request = {
    requestId: "req-generated-label-collision",
    belt: "generated-label-collision-belt",
    items: [
      {
        id: "fallback-provider",
        kind: "skill",
        name: "fallback-provider",
        version: "v1",
        provider: UNKNOWN_PROVIDER_LABEL,
        trust: "Synthetic",
        flags: [],
        decision: decision("approval-required"),
      },
      {
        id: "generated-name",
        kind: "skill",
        name: "generated-name",
        version: "v1",
        provider: namedLabel,
        trust: "Synthetic",
        flags: [],
        decision: decision("approval-required"),
      },
      {
        id: "generated-name-two",
        kind: "skill",
        name: "generated-name-two",
        version: "v1",
        provider: `${namedLabel} 2`,
        trust: "Synthetic",
        flags: [],
        decision: decision("approval-required"),
      },
      {
        id: "generated-unknown-name",
        kind: "skill",
        name: "generated-unknown-name",
        version: "v1",
        provider: `${UNKNOWN_PROVIDER_LABEL} (unknown publisher)`,
        trust: "Synthetic",
        flags: [],
        decision: decision("approval-required"),
      },
      {
        id: "generated-unknown-name-two",
        kind: "skill",
        name: "generated-unknown-name-two",
        version: "v1",
        provider: `${UNKNOWN_PROVIDER_LABEL} (unknown publisher) 2`,
        trust: "Synthetic",
        flags: [],
        decision: decision("approval-required"),
      },
      {
        id: "unknown-provider",
        kind: "skill",
        name: "unknown-provider",
        version: "v1",
        provider: null,
        trust: "Synthetic",
        flags: [],
        decision: decision("approval-required"),
      },
    ],
  };

  const progress = summarizeBeltReviewRequest(request);
  const labels = progress.providers.map(({ label }) => label);
  assert.equal(new Set(labels).size, labels.length);
  assert.ok(labels.includes(`${namedLabel} 3`));
  assert.ok(labels.includes(`${UNKNOWN_PROVIDER_LABEL} (unknown publisher) 3`));

  const html = renderNodes(beltApprovalView(request, []).body);
  const headings = askHeadings(html);
  assert.equal(new Set(headings).size, headings.length);
  assert.ok(headings.includes(`${namedLabel} 3`));
  assert.ok(
    headings.includes(`${UNKNOWN_PROVIDER_LABEL} (unknown publisher) 3`),
  );
  assert.deepEqual(labels, headings);
});

test("preserves collision disambiguation when fail-closed unresolved review blocks everything", () => {
  const belt = {
    format_version: 1,
    name: "unresolved-collision-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "named-item",
        repo: "github.com/example-org/named",
        path: "item",
        commit: "c1",
      },
      {
        kind: "skill",
        name: "missing-item",
        repo: "github.com/example-org/missing",
        path: "item",
        commit: "c2",
      },
    ],
  };

  const request = beltReviewRequest(belt, "req-unresolved", [
    fact(skillId("github.com/example-org/named", "item"), "c1", {
      provider: UNKNOWN_PROVIDER_LABEL,
      decision: decision("allowed"),
    }),
  ]);
  const progress = summarizeBeltReviewRequest(request);
  assert.equal(progress.hasApprovalQuestions, false);
  assert.equal(progress.needsDecision, 0);
  assert.equal(progress.unverified, 2);
  assert.deepEqual(
    progress.providers.map(({ provider, label, total, unverified }) => ({
      provider,
      label,
      total,
      unverified,
    })),
    [
      {
        provider: UNKNOWN_PROVIDER_LABEL,
        label: `${UNKNOWN_PROVIDER_LABEL} (named provider)`,
        total: 1,
        unverified: 1,
      },
      {
        provider: null,
        label: `${UNKNOWN_PROVIDER_LABEL} (unknown publisher)`,
        total: 1,
        unverified: 1,
      },
    ],
  );

  const html = renderNodes(beltReviewProgressView(request, []).body);
  assert.doesNotMatch(html, /approve-belt/);
  assert.deepEqual(hiddenItems(html), []);
});
