import test from "node:test";
import assert from "node:assert/strict";
import {
  providerDisplayLabels,
  providerGroupKey,
  sortForApproval,
} from "../packages/picker/src/belt-approval.ts";
import {
  PICKER_FORM_LIMIT_BYTES,
  createCompactBeltReviewAdapter,
  legacyApprovalFormValues,
  measureFormBytes,
} from "../packages/picker/src/belt-review-form-size.ts";
import {
  BELT_REVIEW_INSPECT_PROVIDER_ACTION,
  BELT_REVIEW_RETURN_ACTION,
  BELT_REVIEW_SAVE_ANSWERS_ACTION,
  answerFieldName,
  createBeltReviewQuestionPage,
} from "../packages/picker/src/belt-review-question-page.ts";
import {
  beltReviewIdentityKey,
  beltReviewRequest,
} from "../packages/picker/src/belt-review-rows.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const FALLBACK_LABEL = "Provider not known";
const NAMED_FALLBACK_LABEL = "Provider not known (named provider)";
const UNKNOWN_FALLBACK_LABEL = "Provider not known (unknown publisher)";

const sha256Hex = (seed) =>
  `sha256:${seed.toString(16).padStart(64, "0").slice(0, 64)}`;
const commitHex = (seed) => seed.toString(16).padStart(40, "0").slice(0, 40);

function decision(outcome, reason = `${outcome} synthetic`) {
  return {
    outcome,
    reason,
    requiresHumanApproval:
      outcome === "approval-required" ||
      outcome === "paused" ||
      outcome === "unverified",
  };
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function isApproveForm(node) {
  return (
    typeof node !== "string" &&
    node.tag === "form" &&
    node.children.some(
      (child) =>
        typeof child !== "string" &&
        child.tag === "input" &&
        child.attrs.type === "hidden" &&
        child.attrs.name === "action" &&
        child.attrs.value === "approve-belt",
    )
  );
}

/**
 * Extract the displayed provider groups and ask-item details directly from the
 * compact adapter's approve-belt form DOM tree.
 */
function parseCompactAskForm(view) {
  const forms = findElements(view.body, isApproveForm);
  assert.equal(forms.length, 1, "expected exactly one approve-belt form");
  const form = forms[0];

  const hiddenItems = form.children.filter(
    (child) =>
      typeof child !== "string" &&
      child.tag === "input" &&
      child.attrs.type === "hidden" &&
      child.attrs.name === "item",
  );
  const hiddenSnapshots = form.children.filter(
    (child) =>
      typeof child !== "string" &&
      child.tag === "input" &&
      child.attrs.type === "hidden" &&
      child.attrs.name === "snapshot",
  );

  const groups = [];
  let activeGroup = null;
  for (const child of form.children) {
    if (typeof child === "string") continue;
    if (child.tag === "h3") {
      activeGroup = { label: textOf(child), items: [] };
      groups.push(activeGroup);
      continue;
    }
    if (child.tag === "section" && activeGroup !== null) {
      const paragraphs = child.children
        .filter((node) => typeof node !== "string" && node.tag === "p")
        .map(textOf);
      const header = paragraphs[0] ?? "";
      const colonIdx = header.indexOf(": ");
      const kind = colonIdx >= 0 ? header.slice(0, colonIdx) : "";
      const name = colonIdx >= 0 ? header.slice(colonIdx + 2) : header;
      const version =
        paragraphs
          .find((line) => line.startsWith("Version: "))
          ?.slice("Version: ".length) ?? "";
      const trust =
        paragraphs
          .find((line) => line.startsWith("Trust: "))
          ?.slice("Trust: ".length) ?? "";
      const flagsText =
        paragraphs
          .find((line) => line.startsWith("Flags: "))
          ?.slice("Flags: ".length) ?? "";
      const repo =
        paragraphs
          .find((line) => line.startsWith("Repository: "))
          ?.slice("Repository: ".length) ?? null;
      const folder =
        paragraphs
          .find((line) => line.startsWith("Folder: "))
          ?.slice("Folder: ".length) ?? null;
      const server =
        paragraphs
          .find((line) => line.startsWith("Server: "))
          ?.slice("Server: ".length) ?? null;

      activeGroup.items.push({
        providerLabel: activeGroup.label,
        kind,
        name,
        version,
        trust,
        flags: flagsText === "No flags" ? [] : flagsText.split(", "),
        repo,
        folder,
        server,
      });
    }
  }

  return {
    hiddenItemCount: hiddenItems.length,
    hiddenSnapshotCount: hiddenSnapshots.length,
    groups,
    items: groups.flatMap((group) => group.items),
  };
}

function headingTexts(view) {
  return findElements(view.body, (node) => node.tag === "h2").map(textOf);
}

function itemKey(entry) {
  return JSON.stringify([
    entry.providerLabel,
    entry.kind,
    entry.name,
    entry.version,
    entry.trust,
    [...entry.flags],
  ]);
}

function multiset(entries) {
  const counts = new Map();
  for (const entry of entries) {
    const key = itemKey(entry);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function draftFormValues(request, answersByItemId) {
  const { ask } = sortForApproval(request.items);
  const values = {
    action: [BELT_REVIEW_SAVE_ANSWERS_ACTION],
    request: [request.requestId],
    item: ask.map((item) => JSON.stringify([item.id, item.version])),
  };
  for (const [itemId, answer] of answersByItemId) {
    values[answerFieldName(itemId)] = [answer];
  }
  return values;
}

/**
 * Build a large synthetic review that exceeds 64 KiB in legacy form encoding
 * while combining:
 * - two distinct providers sharing the display label "Provider not known"
 *   (literal string provider and null unknown publisher)
 * - repeated item names across repositories, folders, servers, and providers
 * - both skill and tool operations
 * - mixed previously settled (allowed, soft-warning), blocked (paused), and
 *   pending (approval-required) items.
 */
function buildLargeSyntheticScenario() {
  const items = [];
  const facts = [];
  const providers = [FALLBACK_LABEL, null, "Alpha Org", "Beta Org"];
  const repeatedNames = ["shared-check", "audit-helper", "sync-runner"];
  const toolNames = ["inspect_state", "shared-check", "compare_diff"];

  // 360 skills across many repos/folders so legacy encoded form exceeds 64 KiB.
  let seed = 1;
  for (let i = 0; i < 360; i += 1) {
    const provider = providers[i % providers.length];
    const name = repeatedNames[i % repeatedNames.length];
    const repo = `github.com/example-org/synthetic-review-skills-${String(i % 20).padStart(2, "0")}`;
    const path = `skills/review-group-${String(i).padStart(4, "0")}-${name}`;
    const commit = commitHex(seed++);
    items.push({ kind: "skill", name, repo, path, commit });

    let outcome = "approval-required";
    let trust = "Community publisher";
    let flags = [];
    if (i % 13 === 0) {
      outcome = "allowed";
      trust = "Approved earlier";
      flags = ["pinned"];
    } else if (i % 17 === 0) {
      outcome = "soft-warning";
      trust = "Trusted with notice";
      flags = ["updated-docs"];
    } else if (i % 19 === 0) {
      outcome = "paused";
      trust = "Paused by scan";
      flags = ["scan-alert"];
    } else if (i % 3 === 0) {
      flags = ["new-publisher"];
    } else if (i % 5 === 0) {
      flags = ["network-access", "writes-files"];
    }

    facts.push({
      identity: { kind: "skill", repo, path },
      version: commit,
      trust,
      flags,
      provider,
      decision: decision(outcome, `${outcome} for skill ${i}`),
    });
  }

  // Add two skills with identical (provider, name, version) in distinct repos
  // to exercise origin disambiguation in both compact and question views.
  const collisionCommit = commitHex(9001);
  for (const suffix of ["origin-a", "origin-b"]) {
    const repo = `github.com/example-org/collision-${suffix}`;
    const path = `skills/shared-check`;
    items.push({
      kind: "skill",
      name: "shared-check",
      repo,
      path,
      commit: collisionCommit,
    });
    facts.push({
      identity: { kind: "skill", repo, path },
      version: collisionCommit,
      trust: "Collision check trust",
      flags: ["repeated-name"],
      provider: FALLBACK_LABEL,
      decision: decision("approval-required", `collision ${suffix}`),
    });
  }

  // Add 60 tools across 6 servers (10 tools per server) for multiple operations.
  for (let s = 0; s < 6; s += 1) {
    const server = `synthetic-tool-server-${s}`;
    const tools = [];
    for (let t = 0; t < 10; t += 1) {
      const idx = s * 10 + t;
      const name = `${toolNames[t % toolNames.length]}-${t}`;
      const fingerprint = sha256Hex(seed++);
      tools.push({ name, fingerprint });

      let outcome = "approval-required";
      let trust = "Verified tool";
      let flags = [];
      if (idx % 7 === 0) {
        outcome = "allowed";
        trust = "Previously approved tool";
      } else if (idx % 11 === 0) {
        outcome = "soft-warning";
        trust = "Tool notice active";
        flags = ["metadata-changed"];
      } else if (idx % 13 === 0) {
        outcome = "paused";
        trust = "Tool paused";
        flags = ["policy-hold"];
      } else if (idx % 2 === 0) {
        flags = ["exec"];
      }

      facts.push({
        identity: { kind: "tool", server, name },
        version: fingerprint,
        trust,
        flags,
        provider: providers[(idx + 1) % providers.length],
        decision: decision(outcome, `${outcome} for tool ${idx}`),
      });
    }
    items.push({
      kind: "tool",
      server,
      package: `npm:@example-org/${server}@1.0.0`,
      tools,
    });
  }

  return {
    belt: {
      format_version: 1,
      name: "large-parity-review-belt",
      version: "1.0.0",
      items,
    },
    facts,
  };
}

test("compact whole-belt form and provider question pages agree on a large mixed review and stay in parity after version and regrouping changes", () => {
  const scenario = buildLargeSyntheticScenario();
  let currentBelt = structuredClone(scenario.belt);
  let currentFacts = structuredClone(scenario.facts);
  const requestId = "req-parity-large-1";

  const initialRequest = beltReviewRequest(
    currentBelt,
    requestId,
    currentFacts,
  );
  const initialSorted = sortForApproval(initialRequest.items);
  assert.ok(initialSorted.ask.length > 200);
  assert.ok(initialSorted.covered.length > 20);
  assert.ok(initialSorted.blocked.length > 10);

  // Legacy form exceeds 64 KiB; compact adapter stays well under 1 KiB.
  const legacyBytes = measureFormBytes(
    legacyApprovalFormValues(initialRequest),
  );
  assert.ok(
    legacyBytes > PICKER_FORM_LIMIT_BYTES,
    `expected legacy form (${legacyBytes} bytes) to exceed ${PICKER_FORM_LIMIT_BYTES}`,
  );

  const adapter = createCompactBeltReviewAdapter({
    randomToken: () => "tok-parity-initial-001",
  });
  const opened = adapter.open(initialRequest);
  assert.equal(opened.snapshotToken, "tok-parity-initial-001");
  assert.ok(opened.formBytes < 1024);
  assert.ok(opened.formBytes < PICKER_FORM_LIMIT_BYTES);
  assert.equal(opened.legacyFormBytes, legacyBytes);

  const compactParsed = parseCompactAskForm(opened.view);
  assert.equal(compactParsed.hiddenItemCount, 0);
  assert.equal(compactParsed.hiddenSnapshotCount, 1);

  const compactHeadings = headingTexts(opened.view);
  assert.ok(
    compactHeadings.includes(`Covered items: ${initialSorted.covered.length}`),
  );
  assert.ok(
    compactHeadings.includes(`Blocked items: ${initialSorted.blocked.length}`),
  );
  assert.ok(
    compactHeadings.includes(
      `Items needing approval: ${initialSorted.ask.length}`,
    ),
  );

  // Verify origin disambiguation appears for the repeated (provider, name, version) skills.
  const collisionRows = compactParsed.items.filter(
    (row) => row.version === commitHex(9001),
  );
  assert.equal(collisionRows.length, 2);
  assert.ok(
    collisionRows.every(
      (row) =>
        row.repo !== null &&
        row.folder !== null &&
        row.providerLabel === NAMED_FALLBACK_LABEL,
    ),
  );

  // Open provider question pages over the same belt and facts.
  const page = createBeltReviewQuestionPage({
    belt: currentBelt,
    requestId,
    readFacts: () => currentFacts,
  });

  const initialState = page.state();
  assert.equal(initialState.applied, false);
  assert.equal(initialState.persisted, false);

  // Two providers sharing the display label stay in separate disambiguated groups.
  const namedFallbackGroup = initialState.groups.find(
    (group) => group.provider === FALLBACK_LABEL,
  );
  const unknownFallbackGroup = initialState.groups.find(
    (group) => group.provider === null,
  );
  assert.ok(namedFallbackGroup !== undefined);
  assert.ok(unknownFallbackGroup !== undefined);
  assert.equal(namedFallbackGroup.label, NAMED_FALLBACK_LABEL);
  assert.equal(unknownFallbackGroup.label, UNKNOWN_FALLBACK_LABEL);
  assert.notEqual(namedFallbackGroup.key, unknownFallbackGroup.key);
  assert.notEqual(namedFallbackGroup.targetId, unknownFallbackGroup.targetId);

  // Union of grouped questions equals the compact adapter's displayed ask items.
  const expectedLabels = providerDisplayLabels(initialRequest.items);
  const groupedItems = initialState.groups.flatMap((group) => group.items);
  assert.equal(
    new Set(groupedItems.map((item) => item.id)).size,
    groupedItems.length,
    "grouped questions must not repeat an item ID",
  );
  assert.equal(groupedItems.length, initialSorted.ask.length);
  assert.equal(compactParsed.items.length, groupedItems.length);

  assert.deepEqual(
    multiset(compactParsed.items),
    multiset(
      groupedItems.map((item) => ({
        providerLabel: expectedLabels.get(providerGroupKey(item.provider)),
        kind: item.kind,
        name: item.name,
        version: item.version,
        trust: item.trust,
        flags: item.flags,
      })),
    ),
  );

  // Record draft answers only (never submit approvals or store decisions).
  const versionChangeTarget = initialSorted.ask.find(
    (item) => item.kind === "skill" && item.provider === "Alpha Org",
  );
  const regroupTarget = initialSorted.ask.find(
    (item) =>
      item.kind === "skill" &&
      item.provider === "Alpha Org" &&
      item.id !== versionChangeTarget.id,
  );
  const newlySettledTarget = initialSorted.ask.find(
    (item) => item.kind === "tool" && item.provider === "Beta Org",
  );
  const alreadySettledSkill = initialSorted.covered.find(
    (item) => item.kind === "skill" && item.decision.outcome === "allowed",
  );
  const stableTarget = initialSorted.ask.find(
    (item) =>
      item.id !== versionChangeTarget.id &&
      item.id !== regroupTarget.id &&
      item.id !== newlySettledTarget.id &&
      item.provider === FALLBACK_LABEL,
  );
  assert.ok(versionChangeTarget);
  assert.ok(regroupTarget);
  assert.ok(newlySettledTarget);
  assert.ok(stableTarget);
  assert.ok(alreadySettledSkill);

  const initialDrafts = new Map([
    [versionChangeTarget.id, "approve"],
    [regroupTarget.id, "defer"],
    [newlySettledTarget.id, "approve"],
    [stableTarget.id, "refuse"],
  ]);
  page.handle(draftFormValues(initialRequest, initialDrafts));

  // Inspect both colliding-label groups' read-only publisher evidence and return.
  for (const group of [namedFallbackGroup, unknownFallbackGroup]) {
    const evidenceView = page.handle({
      action: [BELT_REVIEW_INSPECT_PROVIDER_ACTION],
      request: [requestId],
      group: [group.targetId],
    });
    assert.equal(evidenceView.title, `Publisher evidence: ${group.label}`);
    page.handle({
      action: [BELT_REVIEW_RETURN_ACTION],
      request: [requestId],
      group: [group.targetId],
    });
  }

  // Summarize draft answers before any fact changes.
  const initialSummary = page.summarize();
  assert.equal(initialSummary.applied, false);
  assert.equal(initialSummary.persisted, false);
  assert.equal(initialSummary.totalQuestions, initialSorted.ask.length);
  assert.equal(initialSummary.answeredCount, initialDrafts.size);
  assert.equal(
    initialSummary.unansweredCount,
    initialSorted.ask.length - initialDrafts.size,
  );
  assert.deepEqual(
    multiset(compactParsed.items),
    multiset(initialSummary.proposedAnswers),
  );

  // Mutate facts and belt commit for the version-changed item:
  // 1) Change one pending item's version and trust label.
  // 2) Regroup one pending item from "Alpha Org" to null (unknown publisher).
  // 3) Settle one previously pending tool so it becomes allowed.
  // Leave the already-settled skill untouched.
  const refreshedCommit = commitHex(0xabcdef);
  const refreshedTrust = "Refreshed verified publisher";

  const beltSkillToUpdate = currentBelt.items.find(
    (entry) =>
      entry.kind === "skill" &&
      entry.repo === versionChangeTarget.origin.repo &&
      entry.path === versionChangeTarget.origin.path,
  );
  assert.ok(beltSkillToUpdate);
  beltSkillToUpdate.commit = refreshedCommit;

  const updatedFacts = currentFacts.map((fact) => {
    const id = beltReviewIdentityKey(fact.identity);
    if (id === versionChangeTarget.id) {
      return {
        ...fact,
        version: refreshedCommit,
        trust: refreshedTrust,
        flags: ["version-bumped"],
      };
    }
    if (id === regroupTarget.id) {
      return {
        ...fact,
        provider: null,
        trust: "Regrouped unknown publisher",
      };
    }
    if (id === newlySettledTarget.id) {
      return {
        ...fact,
        decision: decision("allowed", "Settled in refreshed facts"),
      };
    }
    return fact;
  });
  currentFacts = updatedFacts;

  // Rebuild page against the updated belt commit while keeping the same requestId.
  // First verify the existing page detects the version change, regrouping, and settled row
  // on reread (using the same belt object whose commit was updated in place).
  const refreshedSummary = page.summarize();
  assert.equal(refreshedSummary.applied, false);
  assert.equal(refreshedSummary.persisted, false);

  const changedVersionRow = refreshedSummary.changedRows.find(
    (row) => row.itemId === versionChangeTarget.id,
  );
  assert.ok(changedVersionRow, "version-changed item must return for review");
  assert.ok(changedVersionRow.reasons.includes("version"));
  assert.ok(changedVersionRow.reasons.includes("trust"));
  assert.ok(changedVersionRow.reasons.includes("flag"));
  assert.equal(changedVersionRow.droppedDraftAnswer, "approve");

  const regroupedRow = refreshedSummary.changedRows.find(
    (row) => row.itemId === regroupTarget.id,
  );
  assert.ok(regroupedRow, "regrouped item must return for review");
  assert.ok(regroupedRow.reasons.includes("provider"));
  assert.ok(regroupedRow.reasons.includes("trust"));
  assert.equal(regroupedRow.droppedDraftAnswer, "defer");

  const settledRow = refreshedSummary.settledRows.find(
    (row) => row.itemId === newlySettledTarget.id,
  );
  assert.ok(settledRow, "newly settled item must drop from open questions");
  assert.equal(settledRow.outcome, "allowed");
  assert.equal(settledRow.droppedDraftAnswer, "approve");

  assert.deepEqual(refreshedSummary.keptDraftIds, [stableTarget.id]);
  assert.equal(refreshedSummary.answeredCount, 1);

  // Build refreshed request for the compact adapter and re-check parity across all three views.
  const refreshedRequest = beltReviewRequest(
    currentBelt,
    requestId,
    currentFacts,
  );
  const refreshedSorted = sortForApproval(refreshedRequest.items);
  assert.equal(refreshedSorted.ask.length, initialSorted.ask.length - 1);
  assert.equal(
    refreshedSorted.covered.length,
    initialSorted.covered.length + 1,
  );
  assert.ok(
    !refreshedSorted.ask.some((item) => item.id === newlySettledTarget.id),
    "newly settled item must not be asked about again",
  );
  assert.ok(
    !refreshedSorted.ask.some((item) => item.id === alreadySettledSkill.id),
    "previously settled item must remain settled",
  );

  const refreshedAdapter = createCompactBeltReviewAdapter({
    randomToken: () => "tok-parity-refreshed-002",
  });
  const refreshedOpened = refreshedAdapter.open(refreshedRequest);
  assert.equal(refreshedOpened.snapshotToken, "tok-parity-refreshed-002");
  assert.ok(refreshedOpened.formBytes < 1024);

  const refreshedCompact = parseCompactAskForm(refreshedOpened.view);
  assert.equal(refreshedCompact.hiddenItemCount, 0);
  assert.equal(refreshedCompact.hiddenSnapshotCount, 1);

  const refreshedState = page.state();
  const refreshedGrouped = refreshedState.groups.flatMap(
    (group) => group.items,
  );
  const refreshedLabels = providerDisplayLabels(refreshedRequest.items);

  assert.equal(refreshedGrouped.length, refreshedSorted.ask.length);
  assert.equal(refreshedCompact.items.length, refreshedGrouped.length);
  assert.equal(refreshedSummary.totalQuestions, refreshedGrouped.length);

  assert.deepEqual(
    multiset(refreshedCompact.items),
    multiset(refreshedSummary.proposedAnswers),
  );
  assert.deepEqual(
    multiset(refreshedCompact.items),
    multiset(
      refreshedGrouped.map((item) => ({
        providerLabel: refreshedLabels.get(providerGroupKey(item.provider)),
        kind: item.kind,
        name: item.name,
        version: item.version,
        trust: item.trust,
        flags: item.flags,
      })),
    ),
  );

  // Confirm visible refreshed version, trust label, and provider group match everywhere.
  const compactVersionMatch = refreshedCompact.items.find(
    (entry) => entry.version === refreshedCommit,
  );
  assert.ok(compactVersionMatch);
  assert.equal(compactVersionMatch.trust, refreshedTrust);
  assert.deepEqual(compactVersionMatch.flags, ["version-bumped"]);

  const summaryVersionMatch = refreshedSummary.proposedAnswers.find(
    (entry) => entry.itemId === versionChangeTarget.id,
  );
  assert.ok(summaryVersionMatch);
  assert.equal(summaryVersionMatch.version, refreshedCommit);
  assert.equal(summaryVersionMatch.trust, refreshedTrust);
  assert.equal(summaryVersionMatch.proposedAnswer, null);

  const summaryRegroupMatch = refreshedSummary.proposedAnswers.find(
    (entry) => entry.itemId === regroupTarget.id,
  );
  assert.ok(summaryRegroupMatch);
  assert.equal(summaryRegroupMatch.provider, null);
  assert.equal(summaryRegroupMatch.providerLabel, UNKNOWN_FALLBACK_LABEL);
  assert.equal(summaryRegroupMatch.trust, "Regrouped unknown publisher");
  assert.equal(summaryRegroupMatch.proposedAnswer, null);

  const summaryStableMatch = refreshedSummary.proposedAnswers.find(
    (entry) => entry.itemId === stableTarget.id,
  );
  assert.ok(summaryStableMatch);
  assert.equal(summaryStableMatch.proposedAnswer, "refuse");

  // Confirm rendered HTML surfaces the refreshed version and trust labels and omits legacy item inputs.
  const compactHtml = renderNodes(refreshedOpened.view.body);
  assert.match(compactHtml, new RegExp(refreshedCommit));
  assert.match(compactHtml, /Refreshed verified publisher/);
  assert.match(compactHtml, /Regrouped unknown publisher/);
  assert.equal((compactHtml.match(/name="item"/g) ?? []).length, 0);

  // Neither adapter nor page ever submitted or stored a real approval.
  assert.equal(adapter.activeCount(), 1);
  assert.equal(refreshedAdapter.activeCount(), 1);
  assert.equal(page.state().applied, false);
  assert.equal(page.state().persisted, false);
});

test("mismatched fact version fails closed identically in the compact adapter and provider question page", () => {
  const scenario = buildLargeSyntheticScenario();
  const mismatchedFacts = scenario.facts.map((fact, index) =>
    index === 0 ? { ...fact, version: commitHex(0x999999) } : fact,
  );
  const request = beltReviewRequest(
    scenario.belt,
    "req-parity-mismatch-1",
    mismatchedFacts,
  );

  assert.equal(sortForApproval(request.items).ask.length, 0);
  assert.equal(
    sortForApproval(request.items).blocked.length,
    request.items.length,
  );

  const adapter = createCompactBeltReviewAdapter();
  const opened = adapter.open(request);
  assert.equal(opened.snapshotToken, null);
  assert.equal(opened.formBytes, 0);
  assert.equal(adapter.activeCount(), 0);
  assert.ok(
    headingTexts(opened.view).includes(
      `Blocked items: ${request.items.length}`,
    ),
  );

  const page = createBeltReviewQuestionPage({
    belt: scenario.belt,
    requestId: "req-parity-mismatch-1",
    readFacts: () => mismatchedFacts,
  });
  const summary = page.summarize();
  assert.equal(page.state().groups.length, 0);
  assert.equal(summary.totalQuestions, 0);
  assert.equal(summary.applied, false);
  assert.equal(summary.persisted, false);
});
