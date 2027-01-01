import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { beltReviewRequest } from "../packages/picker/src/belt-review-rows.ts";
import {
  BELT_REVIEW_CURSOR_OPEN_VERSIONS_ACTION,
  BELT_REVIEW_CURSOR_QUESTION_FOCUS_ACTION,
  BELT_REVIEW_CURSOR_QUESTION_NEXT_ACTION,
  BELT_REVIEW_CURSOR_QUESTION_PREVIOUS_ACTION,
  BELT_REVIEW_CURSOR_RETURN_PROVIDERS_ACTION,
  BELT_REVIEW_CURSOR_VERSION_FOCUS_ACTION,
  BELT_REVIEW_CURSOR_VERSION_NEXT_ACTION,
  BELT_REVIEW_CURSOR_VERSION_PREVIOUS_ACTION,
  BELT_REVIEW_PROVIDER_FOCUS_ACTION,
  BELT_REVIEW_PROVIDER_NEXT_ACTION,
  BELT_REVIEW_PROVIDER_PREVIOUS_ACTION,
  beltReviewCursorRequestFromOperationRequests,
  beltReviewQuestionIdentity,
  createBeltReviewVersionProviderCursor,
} from "../packages/picker/src/belt-review-version-provider-cursor.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const decision = (outcome, reason = `${outcome} from supplied facts`) => ({
  outcome,
  reason,
  requiresHumanApproval:
    outcome === "approval-required" ||
    outcome === "paused" ||
    outcome === "unverified",
});

const makeItem = (overrides) => ({
  id: overrides.id,
  kind: overrides.kind ?? "skill",
  name: overrides.name ?? overrides.id,
  version: overrides.version ?? "1.0.0",
  provider: "provider" in overrides ? overrides.provider : "Acme",
  trust: overrides.trust ?? "Verified trust",
  flags: overrides.flags ?? [],
  decision: overrides.decision ?? decision("approval-required"),
  ...(overrides.origin === undefined ? {} : { origin: overrides.origin }),
});

function decodeHtmlEntities(value) {
  return value
    .replaceAll("&#13;", "\r")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

function extractForms(html) {
  const forms = [];
  const formPattern = /<form\b[^>]*>([\s\S]*?)<\/form>/g;
  for (const match of html.matchAll(formPattern)) {
    const inner = match[1];
    const values = {};
    const inputPattern =
      /<input\b[^>]*\bname="([^"]+)"[^>]*\bvalue="([^"]*)"[^>]*>/g;
    for (const inputMatch of inner.matchAll(inputPattern)) {
      const name = decodeHtmlEntities(inputMatch[1]);
      const val = decodeHtmlEntities(inputMatch[2]);
      if (!Object.hasOwn(values, name)) values[name] = [];
      values[name].push(val);
    }
    const buttonMatch = inner.match(/<button\b([^>]*)>([\s\S]*?)<\/button>/);
    const buttonText = buttonMatch
      ? decodeHtmlEntities(buttonMatch[2].replace(/<[^>]+>/g, "")).trim()
      : "";
    const ariaCurrent =
      buttonMatch !== null && /aria-current="true"/.test(buttonMatch[1]);
    forms.push({ values, buttonText, ariaCurrent });
  }
  return forms;
}

function assertReadOnlyAccessible(view) {
  assert.deepEqual(
    accessibilityProblems(view),
    [],
    `Expected zero accessibility problems for "${view.title}"`,
  );
  const bodyHtml = renderNodes(view.body);
  assert.doesNotMatch(bodyHtml, /<a\b/);
  assert.doesNotMatch(bodyHtml, /href="/);
  assert.doesNotMatch(
    bodyHtml,
    /value="approve-belt"|value="refuse-belt"|value="grant-permission"/,
  );
  return renderPage(view);
}

test("switches from providers to versions and back without losing the focused question when provider ordering changes", () => {
  const commitA = "a".repeat(40);
  const commitB = "b".repeat(40);
  const fpTool = `sha256:${"c".repeat(64)}`;

  const belt = {
    format_version: 1,
    name: "release-check",
    version: "1.0.0",
    description: "Check release files.",
    license: "CC-BY-4.0",
    tasks: ["check release"],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "lint-site",
        repo: "github.com/beta/skills",
        path: "skills/lint-site",
        commit: commitB,
      },
      {
        kind: "tool",
        server: "alpha-tools",
        package: "npm:@alpha/tools@1.0.0",
        tools: [{ name: "check_links", fingerprint: fpTool }],
      },
    ],
  };

  const downloadReq = beltReviewRequest(belt, "req-1:download", [
    {
      identity: {
        kind: "skill",
        repo: "github.com/beta/skills",
        path: "skills/lint-site",
      },
      version: commitB,
      trust: "Known publisher",
      flags: ["network"],
      provider: "Beta",
      decision: decision("approval-required"),
    },
    {
      identity: { kind: "tool", server: "alpha-tools", name: "check_links" },
      version: fpTool,
      trust: "Verified",
      flags: [],
      provider: "Alpha",
      decision: decision("allowed"),
    },
  ]);

  const loadReq = beltReviewRequest(belt, "req-1:load", [
    {
      identity: {
        kind: "skill",
        repo: "github.com/beta/skills",
        path: "skills/lint-site",
      },
      version: commitB,
      trust: "Known publisher",
      flags: ["network"],
      provider: "Beta",
      decision: decision("approval-required"),
    },
    {
      identity: { kind: "tool", server: "alpha-tools", name: "check_links" },
      version: fpTool,
      trust: "Verified",
      flags: ["reads-files"],
      provider: "Alpha",
      decision: decision("approval-required"),
    },
  ]);

  const base = beltReviewCursorRequestFromOperationRequests({
    requestId: "req-1",
    belt: belt.name,
    download: downloadReq,
    load: loadReq,
    providerOrder: ["Alpha", "Beta"],
  });

  // Add an earlier already-answered version row for lint-site (load) so the
  // focused item has multiple versions to browse.
  const initialRequest = {
    ...base,
    rows: [
      ...base.rows,
      {
        item: makeItem({
          id: '["skill","github.com/beta/skills","skills/lint-site"]',
          kind: "skill",
          name: "lint-site",
          version: commitA,
          provider: "Beta",
          trust: "Known publisher",
          flags: ["older-flag"],
          decision: decision("allowed"),
          origin: {
            kind: "skill",
            repo: "github.com/beta/skills",
            path: "skills/lint-site",
          },
        }),
        operation: "load",
      },
    ],
  };

  const cursor = createBeltReviewVersionProviderCursor(initialRequest);
  let html = assertReadOnlyAccessible(cursor.view());
  assert.equal(cursor.state().readOnly, true);
  assert.equal(cursor.state().permissionsChanged, false);
  assert.equal(cursor.state().mode, "providers");
  assert.deepEqual(
    cursor.state().providerGroups.map((group) => group.label),
    ["Alpha", "Beta"],
  );

  // Move to Beta and focus the Load question for lint-site.
  cursor.handle({
    action: [BELT_REVIEW_PROVIDER_NEXT_ACTION],
    request: ["req-1"],
  });
  assert.equal(cursor.state().focusedProviderIndex, 1);
  assert.equal(cursor.state().focusedQuestion?.operation, "download");

  cursor.handle({
    action: [BELT_REVIEW_CURSOR_QUESTION_NEXT_ACTION],
    request: ["req-1"],
  });
  const focusedBeforeVersions = cursor.state().focusedQuestion;
  assert.ok(focusedBeforeVersions);
  assert.equal(focusedBeforeVersions.operation, "load");
  assert.equal(focusedBeforeVersions.item.name, "lint-site");
  assert.equal(focusedBeforeVersions.item.version, commitB);

  const expectedIdentity = beltReviewQuestionIdentity({
    operation: "load",
    provider: "Beta",
    itemId: focusedBeforeVersions.item.id,
    version: commitB,
    subjectKey: focusedBeforeVersions.identity.subjectKey,
  });
  assert.deepEqual(focusedBeforeVersions.identity, expectedIdentity);

  // Switch to browsing versions of the focused item.
  const versionsView = cursor.handle({
    action: [BELT_REVIEW_CURSOR_OPEN_VERSIONS_ACTION],
    request: ["req-1"],
  });
  html = assertReadOnlyAccessible(versionsView);
  assert.equal(cursor.state().mode, "versions");
  assert.equal(cursor.state().focusedQuestionKey, expectedIdentity.key);
  assert.equal(cursor.state().focusedItemVersions.length, 2);
  assert.match(html, /Already answered/);
  assert.match(html, /Separate Download question also exists/);

  // Reorder providers (Beta moves ahead of Alpha, and a new provider Aardvark
  // is inserted before both!) while still in versions mode.
  const reorderedView = cursor.refresh({
    requestId: "req-2",
    belt: belt.name,
    providerOrder: ["Aardvark", "Beta", "Alpha"],
    rows: [
      {
        item: makeItem({
          id: "aardvark-skill",
          name: "new-check",
          version: "0.9.0",
          provider: "Aardvark",
          trust: "Not verified",
          flags: ["new"],
          origin: {
            kind: "skill",
            repo: "github.com/aardvark/skills",
            path: "skills/new-check",
          },
        }),
        operation: "load",
      },
      ...initialRequest.rows,
    ],
  });
  assertReadOnlyAccessible(reorderedView);
  assert.equal(cursor.state().mode, "versions");
  assert.equal(cursor.state().focusedQuestionKey, expectedIdentity.key);
  assert.equal(cursor.state().focusedQuestion?.operation, "load");
  assert.deepEqual(
    cursor.state().providerGroups.map((group) => group.label),
    ["Aardvark", "Beta", "Alpha"],
  );
  assert.equal(cursor.state().focusedProviderIndex, 1);
  assert.equal(cursor.state().progress.pendingQuestions, 4);

  // Return to providers: exact question and provider group are still focused.
  const returnedView = cursor.handle({
    action: [BELT_REVIEW_CURSOR_RETURN_PROVIDERS_ACTION],
    request: ["req-2"],
  });
  assertReadOnlyAccessible(returnedView);
  assert.equal(cursor.state().mode, "providers");
  assert.equal(cursor.state().focusedQuestionKey, expectedIdentity.key);
  assert.equal(cursor.state().focusedProviderIndex, 1);
  assert.equal(cursor.state().providerNavigation.focusedKey, "p:Beta");
});

test("keeps two providers sharing a display name distinct in both directions, including fallback collisions", () => {
  const version = "1.2.3";
  const request = {
    requestId: "req-shared-display",
    belt: "shared-providers-belt",
    rows: [
      {
        item: makeItem({
          id: "east-lint-v1",
          name: "lint",
          version: "1.0.0",
          provider: "Acme",
          trust: "Verified",
          flags: ["east-old"],
          decision: decision("allowed"),
          origin: {
            kind: "skill",
            repo: "github.com/acme-east/skills",
            path: "skills/lint",
          },
        }),
        operation: "load",
        providerId: "github.com/acme-east",
        providerDisplayName: "Acme",
      },
      {
        item: makeItem({
          id: "east-lint-v2",
          name: "lint",
          version,
          provider: "Acme",
          trust: "Verified",
          flags: ["east-flag"],
          origin: {
            kind: "skill",
            repo: "github.com/acme-east/skills",
            path: "skills/lint",
          },
        }),
        operation: "load",
        providerId: "github.com/acme-east",
        providerDisplayName: "Acme",
      },
      {
        item: makeItem({
          id: "west-lint-v2",
          name: "lint",
          version,
          provider: "Acme",
          trust: "Claimed",
          flags: ["west-flag"],
          origin: {
            kind: "skill",
            repo: "github.com/acme-west/skills",
            path: "skills/lint",
          },
        }),
        operation: "load",
        providerId: "github.com/acme-west",
        providerDisplayName: "Acme",
      },
      {
        item: makeItem({
          id: "named-unknown",
          name: "scan",
          version,
          provider: "Provider not known",
          trust: "Claimed",
          flags: ["named-fallback"],
          origin: {
            kind: "skill",
            repo: "github.com/literal/skills",
            path: "skills/scan",
          },
        }),
        operation: "load",
      },
      {
        item: makeItem({
          id: "null-unknown",
          name: "scan",
          version,
          provider: null,
          trust: "Unverified",
          flags: ["null-fallback"],
          origin: {
            kind: "skill",
            repo: "github.com/unverified/skills",
            path: "skills/scan",
          },
        }),
        operation: "load",
      },
    ],
  };

  const cursor = createBeltReviewVersionProviderCursor(request);
  const initialState = cursor.state();
  assertReadOnlyAccessible(cursor.view());

  assert.equal(initialState.providerGroups.length, 4);
  assert.equal(
    new Set(initialState.providerGroups.map((group) => group.key)).size,
    4,
  );
  assert.equal(
    new Set(initialState.providerGroups.map((group) => group.targetId)).size,
    4,
  );
  assert.equal(
    new Set(initialState.providerGroups.map((group) => group.label)).size,
    4,
  );

  const eastGroup = initialState.providerGroups.find(
    (group) => group.provider === "github.com/acme-east",
  );
  const westGroup = initialState.providerGroups.find(
    (group) => group.provider === "github.com/acme-west",
  );
  const namedUnknownGroup = initialState.providerGroups.find(
    (group) => group.provider === "Provider not known",
  );
  const nullUnknownGroup = initialState.providerGroups.find(
    (group) => group.provider === null,
  );
  assert.ok(eastGroup && westGroup && namedUnknownGroup && nullUnknownGroup);
  assert.equal(eastGroup.displayName, "Acme");
  assert.equal(westGroup.displayName, "Acme");
  assert.match(eastGroup.label, /Acme \(github\.com\/acme-east\)/);
  assert.match(westGroup.label, /Acme \(github\.com\/acme-west\)/);
  assert.match(namedUnknownGroup.label, /named provider/);
  assert.match(nullUnknownGroup.label, /unknown publisher/);

  // Focus acme-east and enter versions mode: only acme-east versions appear.
  cursor.handle({
    action: [BELT_REVIEW_PROVIDER_FOCUS_ACTION],
    request: ["req-shared-display"],
    group: [eastGroup.targetId],
  });
  const eastVersionsView = cursor.handle({
    action: [BELT_REVIEW_CURSOR_OPEN_VERSIONS_ACTION],
    request: ["req-shared-display"],
  });
  const eastVersionsHtml = assertReadOnlyAccessible(eastVersionsView);
  assert.equal(cursor.state().focusedItemVersions.length, 2);
  assert.match(eastVersionsHtml, /east-flag/);
  assert.match(eastVersionsHtml, /east-old/);
  assert.doesNotMatch(eastVersionsHtml, /west-flag/);

  // Trying to select acme-west's version entry key while browsing acme-east is refused.
  const westVersionEntryKey = westGroup.questions[0].versionEntryKey;
  cursor.handle({
    action: [BELT_REVIEW_CURSOR_VERSION_FOCUS_ACTION],
    request: ["req-shared-display"],
    version: [westVersionEntryKey],
  });
  assert.equal(cursor.state().notice?.kind, "action-refused");
  assert.equal(cursor.state().notice?.reason, "stale-version");
  assert.equal(cursor.state().focusedProviderKey, eastGroup.key);

  // Return to providers and focus the null publisher group; verify versions stay isolated.
  cursor.handle({
    action: [BELT_REVIEW_CURSOR_RETURN_PROVIDERS_ACTION],
    request: ["req-shared-display"],
  });
  assert.equal(cursor.state().focusedProviderKey, eastGroup.key);

  cursor.handle({
    action: [BELT_REVIEW_PROVIDER_FOCUS_ACTION],
    request: ["req-shared-display"],
    group: [nullUnknownGroup.targetId],
  });
  const nullVersionsHtml = assertReadOnlyAccessible(
    cursor.handle({
      action: [BELT_REVIEW_CURSOR_OPEN_VERSIONS_ACTION],
      request: ["req-shared-display"],
    }),
  );
  assert.equal(cursor.state().focusedItemVersions.length, 1);
  assert.match(nullVersionsHtml, /null-fallback/);
  assert.doesNotMatch(nullVersionsHtml, /named-fallback/);
});

test("keeps identical version labels distinct across origins and handles removed version without transferring answer", () => {
  const sharedCommit = "d".repeat(40);
  const sharedFingerprint = `sha256:${"e".repeat(64)}`;

  const initial = {
    requestId: "req-identical-versions-1",
    belt: "identical-versions-belt",
    rows: [
      {
        item: makeItem({
          id: "skill-lint",
          kind: "skill",
          name: "check",
          version: sharedCommit,
          provider: "Acme",
          trust: "Verified",
          flags: ["lint-flag"],
          origin: {
            kind: "skill",
            repo: "github.com/acme/tools",
            path: "skills/lint",
          },
        }),
        operation: "load",
        existingAnswer: "approve",
      },
      {
        item: makeItem({
          id: "skill-format",
          kind: "skill",
          name: "check",
          version: sharedCommit,
          provider: "Acme",
          trust: "Verified",
          flags: ["format-flag"],
          origin: {
            kind: "skill",
            repo: "github.com/acme/tools",
            path: "skills/format",
          },
        }),
        operation: "load",
        existingAnswer: null,
      },
      {
        item: makeItem({
          id: "tool-search-a",
          kind: "tool",
          name: "search",
          version: sharedFingerprint,
          provider: "Beta",
          trust: "Known publisher",
          flags: ["server-a-flag"],
          origin: { kind: "tool", server: "server-a" },
        }),
        operation: "load",
      },
      {
        item: makeItem({
          id: "tool-search-b",
          kind: "tool",
          name: "search",
          version: sharedFingerprint,
          provider: "Beta",
          trust: "Known publisher",
          flags: ["server-b-flag"],
          origin: { kind: "tool", server: "server-b" },
        }),
        operation: "load",
      },
    ],
  };

  const cursor = createBeltReviewVersionProviderCursor(initial);
  const acmeGroup = cursor
    .state()
    .providerGroups.find((group) => group.provider === "Acme");
  assert.ok(acmeGroup);
  assert.equal(acmeGroup.questions.length, 2);

  const lintQuestion = acmeGroup.questions.find(
    (q) => q.item.id === "skill-lint",
  );
  const formatQuestion = acmeGroup.questions.find(
    (q) => q.item.id === "skill-format",
  );
  assert.ok(lintQuestion && formatQuestion);
  assert.notEqual(lintQuestion.identity.key, formatQuestion.identity.key);
  assert.notEqual(lintQuestion.versionEntryKey, formatQuestion.versionEntryKey);
  assert.notEqual(
    lintQuestion.questionTargetId,
    formatQuestion.questionTargetId,
  );

  // Disambiguated button text distinguishes identical name + version by scope.
  const initialForms = extractForms(assertReadOnlyAccessible(cursor.view()));
  const openButtons = initialForms
    .filter(
      (form) =>
        form.values.action?.[0] === BELT_REVIEW_CURSOR_OPEN_VERSIONS_ACTION &&
        form.buttonText.includes("check"),
    )
    .map((form) => form.buttonText);
  assert.equal(openButtons.length, 2);
  assert.equal(new Set(openButtons).size, 2);
  assert.ok(openButtons.some((label) => label.includes("skills/lint")));
  assert.ok(openButtons.some((label) => label.includes("skills/format")));

  // Focus lint and switch to versions mode: format must not appear even with identical commit.
  cursor.handle({
    action: [BELT_REVIEW_CURSOR_OPEN_VERSIONS_ACTION],
    request: ["req-identical-versions-1"],
    question: [lintQuestion.questionTargetId],
  });
  const staleLintVersionKey = cursor.state().inspectedVersionEntryKey;
  assert.ok(staleLintVersionKey);
  const versionsHtml = assertReadOnlyAccessible(cursor.view());
  assert.equal(cursor.state().focusedItemVersions.length, 1);
  assert.match(versionsHtml, /skills\/lint/);
  assert.doesNotMatch(versionsHtml, /skills\/format/);

  // Refresh removes lint's version and replaces it with a new commit while format survives.
  const replacementCommit = "f".repeat(40);
  const afterRemovedVersion = cursor.refresh({
    requestId: "req-identical-versions-2",
    belt: "identical-versions-belt",
    rows: [
      {
        item: makeItem({
          id: "skill-lint",
          kind: "skill",
          name: "check",
          version: replacementCommit,
          provider: "Acme",
          trust: "Verified",
          flags: ["lint-new-flag"],
          origin: {
            kind: "skill",
            repo: "github.com/acme/tools",
            path: "skills/lint",
          },
        }),
        operation: "load",
        existingAnswer: null,
      },
      ...initial.rows.slice(1),
    ],
  });
  const afterHtml = assertReadOnlyAccessible(afterRemovedVersion);
  const afterState = cursor.state();
  assert.equal(afterState.mode, "providers");
  assert.equal(afterState.focusedProviderKey, acmeGroup.key);
  assert.equal(afterState.focusedQuestion?.item.id, "skill-format");
  assert.equal(afterState.focusedQuestion?.existingAnswer, null);
  assert.equal(afterState.notice?.kind, "question-disappeared");
  assert.equal(afterState.notice?.reason, "version-removed");
  assert.equal(afterState.notice?.previousAnswerPresent, true);
  assert.equal(afterState.notice?.answerTransferred, false);
  assert.equal(afterState.notice?.survivingGroupKey, acmeGroup.key);
  assert.match(afterHtml, /was removed/);
  assert.match(afterHtml, /not transferred/);

  // Stale version entry key from before removal is refused even if replayed on the new requestId.
  cursor.handle({
    action: [BELT_REVIEW_CURSOR_OPEN_VERSIONS_ACTION],
    request: ["req-identical-versions-2"],
  });
  const beforeStaleAttempt = cursor.state();
  cursor.handle({
    action: [BELT_REVIEW_CURSOR_VERSION_FOCUS_ACTION],
    request: ["req-identical-versions-2"],
    version: [staleLintVersionKey],
  });
  assert.equal(cursor.state().notice?.kind, "action-refused");
  assert.equal(cursor.state().notice?.reason, "stale-version");
  assert.equal(
    cursor.state().focusedQuestionKey,
    beforeStaleAttempt.focusedQuestionKey,
  );
});

test("keeps separate download and load questions distinct and explains disappearance without answer transfer", () => {
  const version = "2.0.0";
  const sharedOrigin = {
    kind: "skill",
    repo: "github.com/acme/repo",
    path: "skills/deploy",
  };

  const initial = {
    requestId: "req-ops-1",
    belt: "ops-belt",
    rows: [
      {
        item: makeItem({
          id: "deploy-skill",
          name: "deploy",
          version,
          provider: "Acme",
          trust: "Verified",
          flags: ["network-download"],
          origin: sharedOrigin,
        }),
        operation: "download",
        existingAnswer: "approve",
      },
      {
        item: makeItem({
          id: "deploy-skill",
          name: "deploy",
          version,
          provider: "Acme",
          trust: "Verified",
          flags: ["runs-commands"],
          origin: sharedOrigin,
        }),
        operation: "load",
        existingAnswer: null,
      },
      {
        item: makeItem({
          id: "other-skill",
          name: "notes",
          version: "1.0.0",
          provider: "Beta",
          trust: "Verified",
          flags: [],
          origin: {
            kind: "skill",
            repo: "github.com/beta/repo",
            path: "skills/notes",
          },
        }),
        operation: "load",
      },
    ],
  };

  const cursor = createBeltReviewVersionProviderCursor(initial);
  assert.equal(cursor.state().progress.pendingQuestions, 3);
  assert.deepEqual(cursor.state().progress.pendingByOperation, {
    total: 3,
    download: 1,
    load: 2,
  });

  const acmeQuestions = cursor.state().providerGroups[0].questions;
  assert.equal(acmeQuestions.length, 2);
  assert.equal(acmeQuestions[0].operation, "download");
  assert.equal(acmeQuestions[1].operation, "load");
  assert.notEqual(acmeQuestions[0].identity.key, acmeQuestions[1].identity.key);

  // Open versions from the Download question: only Download version appears, Load is noted separately.
  const downloadVersionsHtml = assertReadOnlyAccessible(
    cursor.handle({
      action: [BELT_REVIEW_CURSOR_OPEN_VERSIONS_ACTION],
      request: ["req-ops-1"],
      question: [acmeQuestions[0].questionTargetId],
    }),
  );
  assert.equal(cursor.state().focusedQuestion?.operation, "download");
  assert.equal(cursor.state().focusedItemVersions.length, 1);
  assert.equal(cursor.state().otherOperationQuestionsForFocusedItem.length, 1);
  assert.equal(
    cursor.state().otherOperationQuestionsForFocusedItem[0].operation,
    "load",
  );
  assert.match(downloadVersionsHtml, /Separate Load question/);

  // Attempting to select the Load version key while browsing Download versions is refused.
  cursor.handle({
    action: [BELT_REVIEW_CURSOR_VERSION_FOCUS_ACTION],
    request: ["req-ops-1"],
    version: [acmeQuestions[1].versionEntryKey],
  });
  assert.equal(cursor.state().notice?.reason, "stale-version");
  assert.equal(cursor.state().focusedQuestion?.operation, "download");

  // Refresh removes the Download question while Load stays pending.
  const afterDownloadGone = cursor.refresh({
    requestId: "req-ops-2",
    belt: "ops-belt",
    rows: initial.rows.slice(1),
  });
  const afterHtml = assertReadOnlyAccessible(afterDownloadGone);
  assert.equal(cursor.state().mode, "providers");
  assert.equal(cursor.state().notice?.kind, "question-disappeared");
  assert.equal(cursor.state().notice?.reason, "operation-removed");
  assert.equal(cursor.state().notice?.previousAnswerPresent, true);
  assert.equal(cursor.state().notice?.answerTransferred, false);
  assert.equal(cursor.state().focusedQuestion?.operation, "load");
  assert.equal(cursor.state().focusedQuestion?.existingAnswer, null);
  assert.deepEqual(cursor.state().progress.pendingByOperation, {
    total: 2,
    download: 0,
    load: 2,
  });
  assert.match(afterHtml, /no longer has a download question/);
  assert.match(afterHtml, /not transferred/);

  // Now the Load question for deploy becomes already answered: Acme group has
  // no pending questions left, so focus returns to surviving group Beta.
  const afterLoadAnswered = cursor.refresh({
    requestId: "req-ops-3",
    belt: "ops-belt",
    rows: [
      {
        ...initial.rows[1],
        item: {
          ...initial.rows[1].item,
          decision: decision("allowed"),
        },
      },
      initial.rows[2],
    ],
  });
  const answeredHtml = assertReadOnlyAccessible(afterLoadAnswered);
  assert.equal(cursor.state().mode, "providers");
  assert.equal(cursor.state().notice?.kind, "question-disappeared");
  assert.equal(cursor.state().notice?.reason, "already-answered");
  assert.equal(cursor.state().notice?.answerTransferred, false);
  assert.equal(cursor.state().notice?.survivingGroupLabel, "Beta");
  assert.equal(cursor.state().focusedProviderKey, "p:Beta");
  assert.equal(cursor.state().focusedQuestion?.item.id, "other-skill");
  assert.equal(cursor.state().progress.pendingQuestions, 1);
  assert.equal(cursor.state().progress.alreadyAnswered, 1);
  assert.match(answeredHtml, /already answered/);
  assert.match(answeredHtml, /Returned to surviving group Beta/);

  // Finally remove the last remaining question: empty state explains change cleanly.
  const emptyView = cursor.refresh({
    requestId: "req-ops-4",
    belt: "ops-belt",
    rows: [
      {
        ...initial.rows[1],
        item: { ...initial.rows[1].item, decision: decision("allowed") },
      },
      {
        ...initial.rows[2],
        item: { ...initial.rows[2].item, decision: decision("allowed") },
      },
    ],
  });
  const emptyHtml = assertReadOnlyAccessible(emptyView);
  assert.equal(cursor.state().providerGroups.length, 0);
  assert.equal(cursor.state().focusedQuestion, null);
  assert.equal(cursor.state().progress.pendingQuestions, 0);
  assert.equal(cursor.state().progress.alreadyAnswered, 2);
  assert.equal(cursor.state().notice?.kind, "question-disappeared");
  assert.equal(cursor.state().notice?.survivingGroupKey, null);
  assert.doesNotMatch(emptyHtml, /<form\b/);
  assert.match(emptyHtml, /No items need approval/);
});

test("already answered versions stay read-only in version mode and never overwrite the focused pending question", () => {
  const origin = {
    kind: "skill",
    repo: "github.com/acme/tools",
    path: "skills/audit",
  };
  const request = {
    requestId: "req-answered-1",
    belt: "audit-belt",
    rows: [
      {
        item: makeItem({
          id: "audit-v1",
          name: "audit",
          version: "1.0.0",
          provider: "Acme",
          trust: "Trusted",
          flags: ["prior-flag"],
          decision: decision("allowed"),
          origin,
        }),
        operation: "load",
      },
      {
        item: makeItem({
          id: "audit-v2",
          name: "audit",
          version: "2.0.0",
          provider: "Acme",
          trust: "Verified",
          flags: ["new-flag"],
          decision: decision("approval-required"),
          origin,
        }),
        operation: "load",
      },
      {
        item: makeItem({
          id: "audit-v3",
          name: "audit",
          version: "3.0.0",
          provider: "Acme",
          trust: "Blocked",
          flags: ["scan-failed"],
          decision: decision("paused", "Security scan failed."),
          origin,
        }),
        operation: "load",
      },
    ],
  };

  const cursor = createBeltReviewVersionProviderCursor(request);
  const initialProvidersHtml = assertReadOnlyAccessible(cursor.view());
  assert.equal(cursor.state().progress.pendingQuestions, 1);
  assert.equal(cursor.state().progress.alreadyAnswered, 1);
  assert.equal(cursor.state().progress.blocked, 1);
  assert.doesNotMatch(initialProvidersHtml, /prior-flag/);
  assert.doesNotMatch(initialProvidersHtml, /scan-failed/);
  assert.match(initialProvidersHtml, /new-flag/);

  const pendingKey = cursor.state().focusedQuestionKey;
  assert.ok(pendingKey);

  // Open versions: all 3 versions (1.0.0 already answered, 2.0.0 pending, 3.0.0 paused) are inspectable.
  cursor.handle({
    action: [BELT_REVIEW_CURSOR_OPEN_VERSIONS_ACTION],
    request: ["req-answered-1"],
  });
  assert.equal(cursor.state().focusedItemVersions.length, 3);
  assert.equal(cursor.state().progress.focusedItemVersionCount, 3);
  assert.equal(cursor.state().progress.focusedItemPendingVersionCount, 1);
  assert.equal(
    cursor.state().progress.focusedItemAlreadyAnsweredVersionCount,
    1,
  );
  assert.equal(cursor.state().inspectedVersion?.item.version, "2.0.0");

  // Step backward to the already-answered 1.0.0 version.
  const answeredVersionHtml = assertReadOnlyAccessible(
    cursor.handle({
      action: [BELT_REVIEW_CURSOR_VERSION_PREVIOUS_ACTION],
      request: ["req-answered-1"],
    }),
  );
  assert.equal(cursor.state().inspectedVersion?.item.version, "1.0.0");
  assert.equal(cursor.state().inspectedVersion?.pending, false);
  assert.equal(cursor.state().focusedQuestionKey, pendingKey);
  assert.match(answeredVersionHtml, /Already answered — not asked again/);
  assert.match(answeredVersionHtml, /prior-flag/);

  // Refresh removes the inspected 1.0.0 version while 2.0.0 survives: stays in
  // versions mode and falls back inspected focus to 2.0.0 with explanation.
  const afterInspectedGone = cursor.refresh({
    requestId: "req-answered-2",
    belt: "audit-belt",
    rows: request.rows.slice(1),
  });
  assertReadOnlyAccessible(afterInspectedGone);
  assert.equal(cursor.state().mode, "versions");
  assert.equal(cursor.state().focusedQuestionKey, pendingKey);
  assert.equal(cursor.state().inspectedVersion?.item.version, "2.0.0");
  assert.equal(cursor.state().notice?.kind, "inspected-version-disappeared");
  assert.equal(cursor.state().notice?.answerTransferred, false);

  // Return to providers: focused question is still 2.0.0.
  cursor.handle({
    action: [BELT_REVIEW_CURSOR_RETURN_PROVIDERS_ACTION],
    request: ["req-answered-2"],
  });
  assert.equal(cursor.state().mode, "providers");
  assert.equal(cursor.state().focusedQuestionKey, pendingKey);
});

test("verifies keyboard reachability and invariant progress counts end-to-end via rendered form controls in both directions", () => {
  const originAlpha = {
    kind: "skill",
    repo: "github.com/alpha/repo",
    path: "skills/build",
  };
  const originBeta = {
    kind: "skill",
    repo: "github.com/beta/repo",
    path: "skills/test",
  };

  const cursor = createBeltReviewVersionProviderCursor({
    requestId: "req-kbd-1",
    belt: "keyboard-belt",
    rows: [
      {
        item: makeItem({
          id: "alpha-build-v1",
          name: "build",
          version: "1.0.0",
          provider: "Alpha",
          decision: decision("allowed"),
          origin: originAlpha,
        }),
        operation: "load",
      },
      {
        item: makeItem({
          id: "alpha-build-v2",
          name: "build",
          version: "2.0.0",
          provider: "Alpha",
          origin: originAlpha,
        }),
        operation: "load",
      },
      {
        item: makeItem({
          id: "alpha-build-v3",
          name: "build",
          version: "3.0.0",
          provider: "Alpha",
          origin: originAlpha,
        }),
        operation: "load",
      },
      {
        item: makeItem({
          id: "beta-test-dl",
          name: "test",
          version: "1.0.0",
          provider: "Beta",
          origin: originBeta,
        }),
        operation: "download",
      },
      {
        item: makeItem({
          id: "beta-test-ld",
          name: "test",
          version: "1.0.0",
          provider: "Beta",
          origin: originBeta,
        }),
        operation: "load",
      },
    ],
  });

  // Drive purely from rendered <form> controls (simulating keyboard activation).
  let view = cursor.view();
  let html = assertReadOnlyAccessible(view);
  let forms = extractForms(html);

  const initialProgress = cursor.state().progress;
  assert.equal(initialProgress.pendingQuestions, 4);
  assert.deepEqual(initialProgress.pendingByOperation, {
    total: 4,
    download: 1,
    load: 3,
  });
  assert.equal(initialProgress.alreadyAnswered, 1);
  assert.equal(initialProgress.providerCount, 2);
  assert.equal(initialProgress.focusedProviderPosition, 1);
  assert.equal(initialProgress.focusedQuestionPosition, 1);
  assert.equal(initialProgress.focusedItemVersionCount, 3);
  assert.match(
    html,
    /Question 1 of 4 \(1 download, 3 load\)\. 1 already answered, 0 blocked\./,
  );

  // 1. Navigate to Next provider group via rendered form button.
  const nextProviderForm = forms.find(
    (form) => form.values.action?.[0] === BELT_REVIEW_PROVIDER_NEXT_ACTION,
  );
  assert.ok(nextProviderForm);
  view = cursor.handle(nextProviderForm.values);
  html = assertReadOnlyAccessible(view);
  forms = extractForms(html);
  assert.equal(cursor.state().progress.focusedProviderPosition, 2);
  assert.equal(cursor.state().progress.focusedQuestionPosition, 3);

  // 2. Navigate to Next question in provider (Beta Download -> Beta Load).
  const nextQuestionForm = forms.find(
    (form) =>
      form.values.action?.[0] === BELT_REVIEW_CURSOR_QUESTION_NEXT_ACTION,
  );
  assert.ok(nextQuestionForm);
  view = cursor.handle(nextQuestionForm.values);
  html = assertReadOnlyAccessible(view);
  forms = extractForms(html);
  assert.equal(cursor.state().focusedQuestion?.operation, "load");
  assert.equal(cursor.state().progress.focusedQuestionPosition, 4);

  // 3. Navigate back to Alpha via Previous provider group button.
  const prevProviderForm = forms.find(
    (form) => form.values.action?.[0] === BELT_REVIEW_PROVIDER_PREVIOUS_ACTION,
  );
  assert.ok(prevProviderForm);
  view = cursor.handle(prevProviderForm.values);
  html = assertReadOnlyAccessible(view);
  forms = extractForms(html);
  assert.equal(cursor.state().progress.focusedProviderPosition, 1);

  // 4. Open versions for Alpha build 2.0.0 via rendered form button.
  const openVersionsForm = forms.find(
    (form) =>
      form.values.action?.[0] === BELT_REVIEW_CURSOR_OPEN_VERSIONS_ACTION &&
      form.buttonText.includes("2.0.0"),
  );
  assert.ok(openVersionsForm);
  const progressBeforeVersions = cursor.state().progress;
  view = cursor.handle(openVersionsForm.values);
  html = assertReadOnlyAccessible(view);
  forms = extractForms(html);

  // Progress counts are 100% preserved across the direction switch.
  assert.deepEqual(cursor.state().progress, progressBeforeVersions);
  assert.match(
    html,
    /Question 1 of 4 \(1 download, 3 load\)\. 1 already answered, 0 blocked\./,
  );
  assert.match(
    html,
    /Version 2 of 3 for Load: build \(2 needing approval, 1 already answered\)\./,
  );

  // 5. Step to Next version (3.0.0, another pending version) via rendered form button.
  const nextVersionForm = forms.find(
    (form) =>
      form.values.action?.[0] === BELT_REVIEW_CURSOR_VERSION_NEXT_ACTION,
  );
  assert.ok(nextVersionForm);
  view = cursor.handle(nextVersionForm.values);
  html = assertReadOnlyAccessible(view);
  forms = extractForms(html);
  assert.equal(cursor.state().focusedQuestion?.item.version, "3.0.0");
  assert.equal(cursor.state().progress.focusedVersionPosition, 3);
  assert.equal(cursor.state().progress.focusedQuestionPosition, 2);

  // 6. Focus 1.0.0 (already answered) via its direct version button; focusedQuestion stays 3.0.0.
  const v1Form = forms.find(
    (form) =>
      form.values.action?.[0] === BELT_REVIEW_CURSOR_VERSION_FOCUS_ACTION &&
      form.buttonText.includes("1.0.0"),
  );
  assert.ok(v1Form);
  view = cursor.handle(v1Form.values);
  html = assertReadOnlyAccessible(view);
  forms = extractForms(html);
  assert.equal(cursor.state().inspectedVersion?.item.version, "1.0.0");
  assert.equal(cursor.state().focusedQuestion?.item.version, "3.0.0");
  assert.equal(cursor.state().progress.focusedVersionPosition, 1);
  assert.equal(cursor.state().progress.focusedQuestionPosition, 2);

  // 7. Return to providers via rendered "Back to providers" button.
  const backForm = forms.find(
    (form) =>
      form.values.action?.[0] === BELT_REVIEW_CURSOR_RETURN_PROVIDERS_ACTION,
  );
  assert.ok(backForm);
  view = cursor.handle(backForm.values);
  html = assertReadOnlyAccessible(view);
  assert.equal(cursor.state().mode, "providers");
  assert.equal(cursor.state().focusedQuestion?.item.version, "3.0.0");
  assert.equal(cursor.state().progress.focusedQuestionPosition, 2);
  assert.equal(cursor.state().progress.pendingQuestions, 4);
  assert.equal(cursor.state().progress.alreadyAnswered, 1);
});

test("enforces read-only authorization boundaries, rejects invalid inputs, and leaves focus unchanged on refused actions", () => {
  const mutableItem = makeItem({
    id: "item-a",
    name: "alpha",
    version: "1.0.0",
    provider: "Alpha",
    flags: ["flag-1"],
  });
  const request = {
    requestId: "req-guard",
    belt: "guard-belt",
    rows: [
      { item: mutableItem, operation: "load" },
      {
        item: makeItem({
          id: "item-answered",
          name: "done",
          version: "1.0.0",
          provider: "Alpha",
          decision: decision("allowed"),
        }),
        operation: "load",
      },
    ],
  };

  const cursor = createBeltReviewVersionProviderCursor(request);

  // Mutating caller objects after creation cannot affect cursor state.
  mutableItem.name = "tampered";
  mutableItem.flags.push("injected");
  assert.equal(cursor.state().focusedQuestion?.item.name, "alpha");
  assert.deepEqual(cursor.state().focusedQuestion?.item.flags, ["flag-1"]);

  const snapshotBefore = cursor.state();
  const assertNoFocusOrPermissionChange = () => {
    const now = cursor.state();
    assert.equal(now.readOnly, true);
    assert.equal(now.permissionsChanged, false);
    assert.equal(now.mode, snapshotBefore.mode);
    assert.equal(now.focusedProviderKey, snapshotBefore.focusedProviderKey);
    assert.equal(now.focusedQuestionKey, snapshotBefore.focusedQuestionKey);
    assert.equal(
      now.inspectedVersionEntryKey,
      snapshotBefore.inspectedVersionEntryKey,
    );
    assert.deepEqual(now.progress, snapshotBefore.progress);
  };

  // Stale request ID.
  cursor.handle({
    action: [BELT_REVIEW_CURSOR_OPEN_VERSIONS_ACTION],
    request: ["req-old"],
  });
  assert.equal(cursor.state().notice?.reason, "stale-request");
  assertNoFocusOrPermissionChange();

  // Attempted approval / permission mutation actions are refused.
  for (const forbidden of [
    "approve-belt",
    "refuse-belt",
    "grant-permission",
    "trust-provider",
    "override-scan",
  ]) {
    cursor.handle({ action: [forbidden], request: ["req-guard"] });
    assert.equal(cursor.state().notice?.reason, "unsupported-action");
    assertNoFocusOrPermissionChange();
  }

  // Unknown provider group and unknown question targets are refused.
  cursor.handle({
    action: [BELT_REVIEW_PROVIDER_FOCUS_ACTION],
    request: ["req-guard"],
    group: ["provider-group-missing"],
  });
  assert.equal(cursor.state().notice?.reason, "unknown-target");
  assertNoFocusOrPermissionChange();

  cursor.handle({
    action: [BELT_REVIEW_CURSOR_QUESTION_FOCUS_ACTION],
    request: ["req-guard"],
    question: ["question-missing"],
  });
  assert.equal(cursor.state().notice?.reason, "unknown-target");
  assertNoFocusOrPermissionChange();

  // Version actions outside versions mode are refused.
  cursor.handle({
    action: [BELT_REVIEW_CURSOR_VERSION_NEXT_ACTION],
    request: ["req-guard"],
  });
  assert.equal(cursor.state().notice?.reason, "unsupported-action");
  assertNoFocusOrPermissionChange();

  // Malformed values object is refused.
  cursor.handle(/** @type {any} */ (null));
  assert.equal(cursor.state().notice?.reason, "unsupported-action");
  assertNoFocusOrPermissionChange();

  // Boundary no-ops at start/end do not wrap or underflow.
  cursor.handle({
    action: [BELT_REVIEW_PROVIDER_PREVIOUS_ACTION],
    request: ["req-guard"],
  });
  cursor.handle({
    action: [BELT_REVIEW_PROVIDER_NEXT_ACTION],
    request: ["req-guard"],
  });
  cursor.handle({
    action: [BELT_REVIEW_CURSOR_QUESTION_PREVIOUS_ACTION],
    request: ["req-guard"],
  });
  assertNoFocusOrPermissionChange();

  // Fail-closed validation errors on duplicate identities, bad operation, or
  // conflicting provider display names for the same canonical provider.
  assert.throws(
    () =>
      createBeltReviewVersionProviderCursor({
        requestId: "req-dup",
        belt: "dup-belt",
        rows: [
          {
            item: makeItem({ id: "same", version: "1.0.0" }),
            operation: "load",
          },
          {
            item: makeItem({ id: "same", version: "1.0.0" }),
            operation: "load",
          },
        ],
      }),
    TypeError,
  );

  assert.throws(
    () =>
      createBeltReviewVersionProviderCursor({
        requestId: "req-bad-op",
        belt: "bad-belt",
        rows: [
          {
            item: makeItem({ id: "x", version: "1.0.0" }),
            operation: /** @type {any} */ ("install"),
          },
        ],
      }),
    TypeError,
  );

  assert.throws(
    () =>
      createBeltReviewVersionProviderCursor({
        requestId: "req-bad-label",
        belt: "bad-belt",
        rows: [
          {
            item: makeItem({ id: "a", version: "1.0.0" }),
            operation: "load",
            providerId: "org:acme",
            providerDisplayName: "Acme One",
          },
          {
            item: makeItem({ id: "b", version: "1.0.0" }),
            operation: "load",
            providerId: "org:acme",
            providerDisplayName: "Acme Two",
          },
        ],
      }),
    TypeError,
  );
});

test("explains paused and provider-changed disappearances and returns to the surviving group without answer transfer", () => {
  const initial = {
    requestId: "req-disappear-1",
    belt: "disappear-belt",
    rows: [
      {
        item: makeItem({
          id: "skill-alpha",
          name: "alpha-skill",
          version: "1.0.0",
          provider: "Alpha",
        }),
        operation: "load",
        existingAnswer: "approve",
      },
      {
        item: makeItem({
          id: "skill-beta",
          name: "beta-skill",
          version: "1.0.0",
          provider: "Beta",
        }),
        operation: "load",
        existingAnswer: null,
      },
    ],
  };

  const cursor = createBeltReviewVersionProviderCursor(initial);
  cursor.handle({
    action: [BELT_REVIEW_CURSOR_OPEN_VERSIONS_ACTION],
    request: ["req-disappear-1"],
  });

  // Focused question becomes paused (security scan failure).
  const pausedView = cursor.refresh({
    requestId: "req-disappear-2",
    belt: "disappear-belt",
    rows: [
      {
        item: makeItem({
          id: "skill-alpha",
          name: "alpha-skill",
          version: "1.0.0",
          provider: "Alpha",
          decision: decision("paused", "Security scan failed."),
        }),
        operation: "load",
      },
      initial.rows[1],
    ],
  });
  const pausedHtml = assertReadOnlyAccessible(pausedView);
  assert.equal(cursor.state().mode, "providers");
  assert.equal(cursor.state().notice?.kind, "question-disappeared");
  assert.equal(cursor.state().notice?.reason, "blocked");
  assert.equal(cursor.state().notice?.previousAnswerPresent, true);
  assert.equal(cursor.state().notice?.answerTransferred, false);
  assert.equal(cursor.state().focusedProviderKey, "p:Beta");
  assert.equal(cursor.state().focusedQuestion?.existingAnswer, null);
  assert.match(pausedHtml, /paused/);
  assert.match(pausedHtml, /not transferred/);

  // Focused question moves to a different provider (reassignment): exact
  // question identity disappears and does not transfer any prior answer.
  const cursor2 = createBeltReviewVersionProviderCursor(initial);
  const reassignedView = cursor2.refresh({
    requestId: "req-disappear-3",
    belt: "disappear-belt",
    rows: [
      {
        item: makeItem({
          id: "skill-alpha",
          name: "alpha-skill",
          version: "1.0.0",
          provider: "Gamma",
        }),
        operation: "load",
        existingAnswer: null,
      },
      initial.rows[1],
    ],
  });
  const reassignedHtml = assertReadOnlyAccessible(reassignedView);
  assert.equal(cursor2.state().mode, "providers");
  assert.equal(cursor2.state().notice?.kind, "question-disappeared");
  assert.equal(cursor2.state().notice?.reason, "provider-changed");
  assert.equal(cursor2.state().notice?.previousAnswerPresent, true);
  assert.equal(cursor2.state().notice?.answerTransferred, false);
  assert.equal(cursor2.state().focusedProviderKey, "p:Beta");
  assert.match(reassignedHtml, /no longer under the same provider/);
});
