import test from "node:test";
import assert from "node:assert/strict";
import {
  readRecipientOmissionByProviderChoice,
  recipientOmissionByProviderView,
  summarizeRecipientOmissionsByProvider,
  UNKNOWN_PROVIDER_LABEL,
} from "../packages/picker/src/recipient-omission-by-provider.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";

function skillItem(name, repo, path, commit = COMMIT_A) {
  return {
    kind: "skill",
    name,
    repo,
    path,
    commit,
  };
}

function toolServerItem(server, tools, options = {}) {
  return {
    kind: "tool",
    server,
    tools: tools.map((name, index) => ({
      name,
      fingerprint: `sha256:${String(index + 1)
        .repeat(64)
        .slice(0, 64)}`,
    })),
    ...options,
  };
}

function skillIdentity(item) {
  return {
    name: item.name,
    repo: item.repo,
    path: item.path,
    commit: item.commit,
  };
}

function collectText(node) {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(collectText).join(" ");
  if (node && Array.isArray(node.children)) {
    return node.children.map(collectText).join(" ");
  }
  return "";
}

test("groups two folders from one provider with different outcomes", () => {
  const availableSkill = skillItem(
    "lint-check",
    "github.com/acme/public-skills",
    "skills/lint-check",
  );
  const unavailableSkill = skillItem(
    "audit-check",
    "github.com/acme/private-skills",
    "skills/audit-check",
  );

  const belt = {
    name: "acme-belt",
    version: "1.0.0",
    items: [availableSkill, unavailableSkill],
  };

  const review = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo === "github.com/acme/public-skills" ? "readable" : "no-access",
    serverPresent: () => false,
  });

  const providerFacts = [
    {
      skill: skillIdentity(availableSkill),
      provider: { id: "prov-acme", displayName: "Acme Skills" },
    },
    {
      skill: skillIdentity(unavailableSkill),
      provider: { id: "prov-acme", displayName: "Acme Skills" },
    },
  ];

  const summary = summarizeRecipientOmissionsByProvider(review, providerFacts);
  assert.equal(summary.nothingCanLoad, false);
  assert.equal(summary.allAvailable, false);
  assert.equal(summary.availableSkillCount, 1);
  assert.equal(summary.unavailableSkillCount, 1);
  assert.equal(summary.affectedSkillProviderCount, 1);
  assert.equal(summary.affectedToolServerCount, 0);
  assert.deepEqual(summary.choices, ["load-rest", "cancel"]);

  assert.equal(summary.skillProviders.length, 1);
  const group = summary.skillProviders[0];
  assert.equal(group.providerId, "prov-acme");
  assert.equal(group.displayName, "Acme Skills");
  assert.equal(group.label, "Acme Skills");
  assert.equal(group.availableCount, 1);
  assert.equal(group.unavailableCount, 1);
  assert.equal(group.omissions.length, 1);
  assert.equal(group.omissions[0].name, "audit-check");
  assert.equal(group.omissions[0].reason, "repo-no-access");
  assert.match(group.omissions[0].reasonLabel, /not accessible/i);

  const view = recipientOmissionByProviderView(review, providerFacts);
  const html = renderUpdate(view).main;
  assert.match(html, /Breakdown by provider/);
  assert.match(html, /Acme Skills/);
  assert.match(html, /audit-check/);
  assert.match(html, /1 available, 1 unavailable/);
  assert.match(html, /value="load-rest"/);
  assert.match(html, /value="cancel"/);
});

test("keeps two providers sharing a display name separate and disambiguated", () => {
  const skillOne = skillItem(
    "alpha",
    "github.com/org-one/skills",
    "skills/alpha",
  );
  const skillTwo = skillItem(
    "beta",
    "github.com/org-two/skills",
    "skills/beta",
  );

  const belt = {
    name: "shared-name-belt",
    version: "1.0.0",
    items: [skillOne, skillTwo],
  };

  const review = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo === "github.com/org-one/skills" ? "readable" : "no-access",
    serverPresent: () => false,
  });

  const providerFacts = [
    {
      skill: skillIdentity(skillOne),
      provider: { id: "prov-1", displayName: "Shared Vendor" },
    },
    {
      skill: skillIdentity(skillTwo),
      provider: { id: "prov-2", displayName: "Shared Vendor" },
    },
  ];

  const summary = summarizeRecipientOmissionsByProvider(review, providerFacts);
  assert.equal(summary.skillProviders.length, 2);
  assert.equal(summary.affectedSkillProviderCount, 1);

  const first = summary.skillProviders.find((g) => g.providerId === "prov-1");
  const second = summary.skillProviders.find((g) => g.providerId === "prov-2");
  assert.ok(first);
  assert.ok(second);
  assert.notEqual(first.label, second.label);
  assert.equal(first.label, "Shared Vendor (prov-1)");
  assert.equal(second.label, "Shared Vendor (prov-2)");
  assert.equal(first.availableCount, 1);
  assert.equal(first.unavailableCount, 0);
  assert.equal(second.availableCount, 0);
  assert.equal(second.unavailableCount, 1);
  assert.equal(second.omissions[0].name, "beta");

  const view = recipientOmissionByProviderView(review, providerFacts);
  const text = collectText(view.body);
  assert.match(text, /Shared Vendor \(prov-1\)/);
  assert.match(text, /Shared Vendor \(prov-2\)/);
});

test("keeps unknown providers explicit and requires exact skill identity matches", () => {
  const missingFactSkill = skillItem(
    "no-fact",
    "github.com/unknown/skills",
    "skills/no-fact",
  );
  const wrongCommitSkill = skillItem(
    "wrong-commit",
    "github.com/example/skills",
    "skills/wrong-commit",
    COMMIT_B,
  );
  const nullProviderSkill = skillItem(
    "explicit-null",
    "github.com/example/null-skills",
    "skills/explicit-null",
  );
  const conflictingFactSkill = skillItem(
    "conflict",
    "github.com/example/conflict-skills",
    "skills/conflict",
  );

  const belt = {
    name: "unknown-belt",
    version: "1.0.0",
    items: [
      missingFactSkill,
      wrongCommitSkill,
      nullProviderSkill,
      conflictingFactSkill,
    ],
  };

  const review = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo === "github.com/example/null-skills" ? "readable" : "unknown",
    serverPresent: () => false,
  });

  const providerFacts = [
    // Different commit should not match wrongCommitSkill.
    {
      skill: { ...skillIdentity(wrongCommitSkill), commit: COMMIT_A },
      provider: { id: "prov-wrong", displayName: "Wrong Provider" },
    },
    {
      skill: skillIdentity(nullProviderSkill),
      provider: null,
    },
    // Conflicting facts for the same exact skill identity fall back to unknown.
    {
      skill: skillIdentity(conflictingFactSkill),
      provider: { id: "prov-a", displayName: "Provider A" },
    },
    {
      skill: skillIdentity(conflictingFactSkill),
      provider: { id: "prov-b", displayName: "Provider B" },
    },
  ];

  const summary = summarizeRecipientOmissionsByProvider(review, providerFacts);
  assert.equal(summary.skillProviders.length, 1);
  const unknown = summary.skillProviders[0];
  assert.equal(unknown.providerId, null);
  assert.equal(unknown.label, UNKNOWN_PROVIDER_LABEL);
  assert.equal(unknown.availableCount, 1);
  assert.equal(unknown.unavailableCount, 3);
  assert.deepEqual(
    unknown.omissions.map((o) => o.name),
    ["no-fact", "wrong-commit", "conflict"],
  );
  assert.ok(unknown.omissions.every((o) => o.reason === "repo-not-checked"));
});

test("keeps provider id unknown separate from skills with no provider fact", () => {
  const plainSkill = skillItem(
    "plain",
    "github.com/example/plain-skills",
    "skills/plain",
  );
  const vendorSkill = skillItem(
    "vendor",
    "github.com/example/vendor-skills",
    "skills/vendor",
  );
  const providerFacts = [
    {
      skill: skillIdentity(vendorSkill),
      provider: { id: "unknown", displayName: "Acme Vendor" },
    },
  ];

  for (const items of [
    [plainSkill, vendorSkill],
    [vendorSkill, plainSkill],
  ]) {
    const belt = { name: "provider-id-unknown", version: "1.0.0", items };
    const review = reviewRecipientAvailability(belt, {
      repoAccess: (repo) =>
        repo === "github.com/example/plain-skills" ? "readable" : "no-access",
      serverPresent: () => false,
    });

    const summary = summarizeRecipientOmissionsByProvider(
      review,
      providerFacts,
    );
    assert.equal(summary.skillProviders.length, 2);

    const vendor = summary.skillProviders.find(
      (group) => group.providerId === "unknown",
    );
    const noProvider = summary.skillProviders.find(
      (group) => group.providerId === null,
    );
    assert.ok(vendor);
    assert.ok(noProvider);
    assert.equal(vendor.label, "Acme Vendor");
    assert.equal(vendor.availableCount, 0);
    assert.equal(vendor.unavailableCount, 1);
    assert.deepEqual(
      vendor.omissions.map((omission) => omission.name),
      ["vendor"],
    );
    assert.equal(noProvider.label, UNKNOWN_PROVIDER_LABEL);
    assert.equal(noProvider.availableCount, 1);
    assert.equal(noProvider.unavailableCount, 0);
    assert.deepEqual(noProvider.omissions, []);
  }
});

test("uses the provider id when one id has conflicting display names", () => {
  const alpha = skillItem(
    "alpha",
    "github.com/example/alpha-skills",
    "skills/alpha",
  );
  const beta = skillItem(
    "beta",
    "github.com/example/beta-skills",
    "skills/beta",
  );
  const providerFacts = [
    {
      skill: skillIdentity(alpha),
      provider: { id: "prov-shared", displayName: "Acme Skills" },
    },
    {
      skill: skillIdentity(beta),
      provider: { id: "prov-shared", displayName: "Acme Skills Ltd" },
    },
  ];

  for (const items of [
    [alpha, beta],
    [beta, alpha],
  ]) {
    const belt = { name: "conflicting-names", version: "1.0.0", items };
    const review = reviewRecipientAvailability(belt, {
      repoAccess: (repo) =>
        repo === "github.com/example/alpha-skills" ? "readable" : "no-access",
      serverPresent: () => false,
    });
    const summary = summarizeRecipientOmissionsByProvider(
      review,
      providerFacts,
    );

    assert.equal(summary.skillProviders.length, 1);
    assert.equal(summary.skillProviders[0].providerId, "prov-shared");
    assert.equal(summary.skillProviders[0].displayName, "prov-shared");
    assert.equal(summary.skillProviders[0].label, "prov-shared");
    assert.equal(summary.skillProviders[0].availableCount, 1);
    assert.equal(summary.skillProviders[0].unavailableCount, 1);
    assert.deepEqual(
      summary.skillProviders[0].omissions.map((omission) => omission.name),
      ["beta"],
    );
  }
});

test("disambiguates a real provider named like the no-fact group", () => {
  const knownSkill = skillItem(
    "known",
    "github.com/example/known-skills",
    "skills/known",
  );
  const noFactSkill = skillItem(
    "no-fact",
    "github.com/example/no-fact-skills",
    "skills/no-fact",
  );
  const belt = {
    name: "provider-label-collision",
    version: "1.0.0",
    items: [knownSkill, noFactSkill],
  };
  const review = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo === "github.com/example/known-skills" ? "readable" : "no-access",
    serverPresent: () => false,
  });
  const providerFacts = [
    {
      skill: skillIdentity(knownSkill),
      provider: { id: "prov-no-fact", displayName: UNKNOWN_PROVIDER_LABEL },
    },
  ];

  const summary = summarizeRecipientOmissionsByProvider(review, providerFacts);
  const realProvider = summary.skillProviders.find(
    (group) => group.providerId === "prov-no-fact",
  );
  const noProvider = summary.skillProviders.find(
    (group) => group.providerId === null,
  );
  assert.ok(realProvider);
  assert.ok(noProvider);
  assert.equal(realProvider.label, `${UNKNOWN_PROVIDER_LABEL} (prov-no-fact)`);
  assert.equal(noProvider.label, UNKNOWN_PROVIDER_LABEL);
  assert.equal(realProvider.availableCount, 1);
  assert.equal(realProvider.unavailableCount, 0);
  assert.equal(noProvider.availableCount, 0);
  assert.equal(noProvider.unavailableCount, 1);
  assert.deepEqual(
    noProvider.omissions.map((omission) => omission.name),
    ["no-fact"],
  );
});

test("lists addressless and addressed tool servers separately from skill providers", () => {
  const skill = skillItem("doc-lint", "github.com/docs/skills", "skills/lint");
  const missingServer = toolServerItem("local-helper", [
    "read_note",
    "write_note",
  ]);
  const emptyMissingServer = toolServerItem("empty-local", []);
  const presentAddressedServer = toolServerItem(
    "remote-tools",
    ["check_links"],
    { package: "npm:@example/remote-tools@1.0.0" },
  );

  const belt = {
    name: "mixed-belt",
    version: "1.0.0",
    items: [skill, missingServer, emptyMissingServer, presentAddressedServer],
  };

  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => false,
  });

  const providerFacts = [
    {
      skill: skillIdentity(skill),
      provider: { id: "prov-docs", displayName: "Docs Team" },
    },
  ];

  const summary = summarizeRecipientOmissionsByProvider(review, providerFacts);
  assert.equal(summary.skillProviders.length, 1);
  assert.equal(summary.skillProviders[0].availableCount, 1);
  assert.equal(summary.skillProviders[0].unavailableCount, 0);
  assert.equal(summary.affectedSkillProviderCount, 0);

  assert.equal(summary.toolServers.length, 3);
  assert.equal(summary.affectedToolServerCount, 2);
  assert.equal(summary.availableToolCount, 1);
  assert.equal(summary.unavailableToolCount, 2);
  assert.equal(summary.availableServerCount, 1);
  assert.equal(summary.unavailableServerCount, 2);

  const localGroup = summary.toolServers.find(
    (s) => s.server === "local-helper",
  );
  assert.ok(localGroup);
  assert.equal(localGroup.availableCount, 0);
  assert.equal(localGroup.unavailableCount, 2);
  assert.equal(localGroup.omissions.length, 2);
  assert.deepEqual(
    localGroup.omissions.map((o) => o.toolName),
    ["read_note", "write_note"],
  );
  assert.ok(
    localGroup.omissions.every((o) => o.reason === "server-without-address"),
  );

  const emptyGroup = summary.toolServers.find(
    (s) => s.server === "empty-local",
  );
  assert.ok(emptyGroup);
  assert.equal(emptyGroup.unavailableServerCount, 1);
  assert.equal(emptyGroup.omissions.length, 1);
  assert.equal(emptyGroup.omissions[0].toolName, null);
  assert.equal(emptyGroup.omissions[0].reason, "server-without-address");

  const remoteGroup = summary.toolServers.find(
    (s) => s.server === "remote-tools",
  );
  assert.ok(remoteGroup);
  assert.equal(remoteGroup.availableCount, 1);
  assert.equal(remoteGroup.unavailableCount, 0);
  assert.equal(remoteGroup.omissions.length, 0);

  const view = recipientOmissionByProviderView(review, providerFacts);
  const text = collectText(view.body);
  assert.match(text, /Tool servers/);
  assert.match(text, /local-helper/);
  assert.match(text, /read_note/);
  assert.match(text, /write_note/);
  assert.match(text, /empty-local/);
});

test("distinguishes when nothing can load and preserves cancel-only choice handling", () => {
  const privateSkill = skillItem(
    "secret-skill",
    "github.com/trusted-public-org/private",
    "skills/secret",
  );
  const missingServer = toolServerItem("unlisted-local", ["run_task"]);

  const belt = {
    name: "blocked-belt",
    version: "1.0.0",
    items: [privateSkill, missingServer],
  };

  let repoCalls = 0;
  let serverCalls = 0;
  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => {
      repoCalls += 1;
      return "no-access";
    },
    serverPresent: () => {
      serverCalls += 1;
      return false;
    },
  });

  // Misleading provider display name must never grant access.
  const providerFacts = [
    {
      skill: skillIdentity(privateSkill),
      provider: {
        id: "prov-trusted",
        displayName: "Trusted Accessible Public",
      },
    },
  ];

  const summary = summarizeRecipientOmissionsByProvider(review, providerFacts);
  assert.equal(summary.nothingCanLoad, true);
  assert.equal(summary.allAvailable, false);
  assert.equal(summary.availableCount, 0);
  assert.equal(summary.unavailableCount, 2);
  assert.deepEqual(summary.choices, ["cancel"]);
  assert.equal(summary.skillProviders[0].unavailableCount, 1);

  const view = recipientOmissionByProviderView(review, providerFacts);
  assert.match(view.announcement ?? "", /Nothing can load/i);
  const html = renderPage(view);
  assert.match(html, /Nothing can load from this belt/i);
  assert.doesNotMatch(html, /value="load-rest"/);
  assert.doesNotMatch(html, /value="load-all"/);
  assert.match(html, /value="cancel"/);

  // Refused load-rest submission has no side effects and keeps the breakdown.
  const refused = readRecipientOmissionByProviderChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["load-rest"],
    },
    review,
    providerFacts,
  );
  assert.equal(refused.status, "needs-choice");
  assert.equal(refused.reason, "invalid-choice");
  assert.deepEqual(refused.items, []);
  assert.match(renderUpdate(refused.view).main, /Breakdown by provider/);

  const cancelled = readRecipientOmissionByProviderChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: ["cancel"],
    },
    review,
    providerFacts,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  assert.match(renderUpdate(cancelled.view).main, /Breakdown by provider/);

  // Provider breakdown never re-invoked access checks or loaders.
  assert.equal(repoCalls, 1);
  assert.equal(serverCalls, 1);
});

test("updates breakdown on refreshed review after one skill returns and rejects stale review", () => {
  const skillA = skillItem("one", "github.com/acme/repo-one", "skills/one");
  const skillB = skillItem("two", "github.com/acme/repo-two", "skills/two");
  const belt = {
    name: "recovery-belt",
    version: "1.0.0",
    items: [skillA, skillB],
  };

  const providerFacts = [
    {
      skill: skillIdentity(skillA),
      provider: { id: "prov-acme", displayName: "Acme" },
    },
    {
      skill: skillIdentity(skillB),
      provider: { id: "prov-acme", displayName: "Acme" },
    },
  ];

  const firstReview = reviewRecipientAvailability(belt, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });

  const before = summarizeRecipientOmissionsByProvider(
    firstReview,
    providerFacts,
  );
  assert.equal(before.nothingCanLoad, true);
  assert.equal(before.skillProviders[0].availableCount, 0);
  assert.equal(before.skillProviders[0].unavailableCount, 2);

  // One skill returns in the refreshed review.
  const refreshedReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo === "github.com/acme/repo-one" ? "readable" : "no-access",
    serverPresent: () => false,
  });

  const after = summarizeRecipientOmissionsByProvider(
    refreshedReview,
    providerFacts,
  );
  assert.equal(after.nothingCanLoad, false);
  assert.equal(after.availableSkillCount, 1);
  assert.equal(after.unavailableSkillCount, 1);
  assert.equal(after.skillProviders[0].availableCount, 1);
  assert.equal(after.skillProviders[0].unavailableCount, 1);
  assert.deepEqual(
    after.skillProviders[0].omissions.map((o) => o.name),
    ["two"],
  );
  assert.deepEqual(after.choices, ["load-rest", "cancel"]);

  // Stale submission from the first review is refused with refreshed view.
  const stale = readRecipientOmissionByProviderChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [firstReview.reviewId],
      choice: ["load-rest"],
    },
    refreshedReview,
    providerFacts,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);
  assert.match(renderUpdate(stale.view).main, /Breakdown by provider/);

  // Valid submission against the refreshed review continues with only skillA.
  const continued = readRecipientOmissionByProviderChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [refreshedReview.reviewId],
      choice: ["load-rest"],
    },
    refreshedReview,
    providerFacts,
  );
  assert.equal(continued.status, "continue");
  assert.equal(continued.choice, "load-rest");
  assert.deepEqual(continued.items, [skillA]);
});

test("reports all-available review and sanitizes untrusted display strings", () => {
  const safeSkill = skillItem("ok", "github.com/ok/skills", "skills/ok");
  const belt = {
    name: "clean-belt",
    version: "1.0.0",
    items: [safeSkill],
  };

  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });

  const providerFacts = [
    {
      skill: skillIdentity(safeSkill),
      provider: {
        id: "prov-clean",
        displayName: "Clean\u202e<script>alert(1)</script>",
      },
    },
  ];

  const summary = summarizeRecipientOmissionsByProvider(review, providerFacts);
  assert.equal(summary.allAvailable, true);
  assert.equal(summary.nothingCanLoad, false);
  assert.equal(summary.affectedSkillProviderCount, 0);
  assert.equal(summary.affectedToolServerCount, 0);
  assert.deepEqual(summary.choices, ["load-all", "cancel"]);
  assert.ok(Object.isFrozen(summary));
  assert.ok(Object.isFrozen(summary.skillProviders));

  const view = recipientOmissionByProviderView(review, providerFacts);
  const html = renderPage(view);
  assert.doesNotMatch(html, /\u202e/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});
