import assert from "node:assert/strict";
import test from "node:test";
import { BUILT_IN_SOURCES } from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  ACCEPT_SOURCE_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
  sourceEntryDigest,
} from "../packages/picker/src/source-review-actions.ts";
import {
  buildRevisionCatchup,
  resolveCatchupReviewAction,
  sourceReviewRevisionCatchupView,
} from "../packages/picker/src/source-review-revision-catchup.ts";

function makeEntry(overrides = {}) {
  return {
    id: "skillsmp",
    name: "SkillsMP",
    connector: "skillsmp",
    baseUrl: "https://skillsmp.example",
    enabled: true,
    saveResults: false,
    dailyLimit: 50,
    ...overrides,
  };
}

function makeSnapshot(revision, sources, waiting = [], options = {}) {
  return {
    state: {
      list: {
        format: 1,
        revision,
        sources: structuredClone(sources),
      },
      waiting: structuredClone(waiting),
      ...(options.lobehubAvailability !== undefined
        ? { lobehubAvailability: structuredClone(options.lobehubAvailability) }
        : {}),
    },
    notices: structuredClone(options.notices ?? []),
    ...(options.optIns !== undefined
      ? { optIns: new Set(options.optIns) }
      : {}),
  };
}

function extractForms(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === "form") {
    const fields = {};
    let buttonText = "";
    const walk = (child) => {
      if (!child || typeof child !== "object") return;
      if (child.tag === "input" && child.attrs?.type === "hidden") {
        const name = child.attrs.name;
        const value = child.attrs.value;
        fields[name] = fields[name] ? [...fields[name], value] : [value];
      } else if (child.tag === "button") {
        buttonText = child.children
          .filter((part) => typeof part === "string")
          .join("");
      }
      if (Array.isArray(child.children)) {
        for (const nested of child.children) walk(nested);
      }
    };
    walk(node);
    out.push({ fields, buttonText });
    return out;
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) extractForms(child, out);
  }
  return out;
}

test("changed address restored before review is grouped as restored and records intervening detour when history supports it", () => {
  const original = makeEntry({
    id: "skillsmp",
    name: "SkillsMP",
    baseUrl: "https://skillsmp.example",
  });
  const detour = makeEntry({
    id: "skillsmp",
    name: "SkillsMP",
    baseUrl: "https://mirror.example",
  });

  const reviewed = makeSnapshot(1, [original]);
  const rev2 = makeSnapshot(2, [original], [detour]);
  const current = makeSnapshot(3, [original], [original], {
    notices: [
      {
        kind: "address-changed",
        id: "skillsmp",
        message: "Address restored for SkillsMP.",
      },
    ],
  });

  const catchup = buildRevisionCatchup({
    reviewed,
    current,
    history: [rev2],
  });

  assert.equal(catchup.reviewedRevision, 1);
  assert.equal(catchup.currentRevision, 3);
  assert.equal(catchup.historyComplete, true);
  assert.deepEqual(catchup.historyGaps, []);

  assert.equal(catchup.groups.restoredToReviewed.length, 1);
  assert.equal(catchup.groups.restoredToReviewed[0].sourceId, "skillsmp");
  assert.equal(catchup.groups.destinationChanged.length, 0);
  assert.equal(catchup.groups.metadataOrPolicyChanged.length, 0);
  assert.equal(catchup.groups.newSources.length, 0);

  const skillsmpEvents = catchup.interveningChanges.filter(
    (event) => event.sourceId === "skillsmp",
  );
  assert.ok(skillsmpEvents.length >= 2);
  assert.ok(
    skillsmpEvents.some(
      (event) =>
        event.revision === 2 &&
        event.fields.includes("baseUrl") &&
        event.after?.baseUrl === "https://mirror.example",
    ),
  );
  assert.ok(
    skillsmpEvents.some(
      (event) =>
        event.revision === 3 &&
        event.fields.includes("baseUrl") &&
        event.after?.baseUrl === "https://skillsmp.example",
    ),
  );

  const view = sourceReviewRevisionCatchupView({
    reviewed,
    current,
    history: [rev2],
  });
  const html = renderNodes(view.body);
  assert.match(html, /Restored to reviewed copy/);
  assert.match(html, /skillsmp/);
});

test("entry renamed twice reports both intervening renames and cumulative name change", () => {
  const rev1Entry = makeEntry({ id: "alpha", name: "Alpha Original" });
  const rev2Entry = makeEntry({ id: "alpha", name: "Alpha Renamed Once" });
  const rev3Entry = makeEntry({ id: "alpha", name: "Alpha Renamed Twice" });

  const reviewed = makeSnapshot(1, [rev1Entry]);
  const rev2 = makeSnapshot(2, [rev1Entry], [rev2Entry]);
  const current = makeSnapshot(3, [rev1Entry], [rev3Entry]);

  const catchup = buildRevisionCatchup({
    reviewed,
    current,
    history: [rev2],
  });

  assert.equal(catchup.historyComplete, true);
  assert.equal(catchup.groups.metadataOrPolicyChanged.length, 1);
  const item = catchup.groups.metadataOrPolicyChanged[0];
  assert.equal(item.sourceId, "alpha");
  assert.deepEqual(item.diffFields, ["name"]);
  assert.equal(item.reviewed?.name, "Alpha Original");
  assert.equal(item.proposed.name, "Alpha Renamed Twice");

  const renameEvents = catchup.interveningChanges.filter(
    (event) => event.sourceId === "alpha" && event.fields.includes("name"),
  );
  assert.equal(renameEvents.length, 2);
  assert.equal(renameEvents[0].before?.name, "Alpha Original");
  assert.equal(renameEvents[0].after?.name, "Alpha Renamed Once");
  assert.equal(renameEvents[1].before?.name, "Alpha Renamed Once");
  assert.equal(renameEvents[1].after?.name, "Alpha Renamed Twice");

  const view = sourceReviewRevisionCatchupView({
    reviewed,
    current,
    history: [rev2],
  });
  const html = renderNodes(view.body);
  assert.match(html, /Alpha Renamed Once/);
  assert.match(html, /Alpha Renamed Twice/);
});

test("newly added source later removed is marked obsolete and gets no action form", () => {
  const stable = makeEntry({ id: "skillsmp", name: "SkillsMP" });
  const ephemeral = makeEntry({
    id: "temp-site",
    name: "Temporary Site",
    baseUrl: "https://temp.example",
  });

  const reviewed = makeSnapshot(1, [stable]);
  const rev2 = makeSnapshot(2, [stable], [ephemeral]);
  const current = makeSnapshot(3, [stable], []);

  const catchup = buildRevisionCatchup({
    reviewed,
    current,
    history: [rev2],
  });

  assert.equal(catchup.historyComplete, true);
  assert.equal(catchup.groups.newSources.length, 0);
  assert.equal(catchup.groups.obsoleteProposals.length, 1);
  const obsolete = catchup.groups.obsoleteProposals[0];
  assert.equal(obsolete.sourceId, "temp-site");
  assert.equal(obsolete.reason, "added-then-removed");
  assert.equal(obsolete.lastSeenRevision, 2);

  const view = sourceReviewRevisionCatchupView({
    reviewed,
    current,
    history: [rev2],
  });
  const html = renderNodes(view.body);
  assert.match(html, /Obsolete proposals/);
  assert.match(html, /temp-site/);
  const forms = view.body.flatMap((node) => extractForms(node));
  assert.equal(
    forms.some((form) => form.fields.sourceId?.[0] === "temp-site"),
    false,
  );
});

test("history gap is reported without fabricating intervening changes inside the missing range", () => {
  const base = makeEntry({
    id: "skillsmp",
    name: "SkillsMP",
    baseUrl: "https://skillsmp.example",
  });
  const changed = makeEntry({
    id: "skillsmp",
    name: "SkillsMP",
    baseUrl: "https://new-skillsmp.example",
  });
  const temp = makeEntry({
    id: "seen-at-2",
    name: "Seen At Two",
    baseUrl: "https://seen.example",
  });

  const reviewed = makeSnapshot(1, [base]);
  const rev2 = makeSnapshot(2, [base], [temp]);
  const current = makeSnapshot(5, [base], [changed]);

  const catchup = buildRevisionCatchup({
    reviewed,
    current,
    history: [rev2],
  });

  assert.equal(catchup.historyComplete, false);
  assert.deepEqual(catchup.historyGaps, [
    {
      fromRevision: 2,
      toRevision: 5,
      missingRevisions: 2,
    },
  ]);

  // Revision 1 -> 2 is contiguous and supported by supplied history.
  assert.ok(
    catchup.interveningChanges.some(
      (event) =>
        event.fromRevision === 1 &&
        event.revision === 2 &&
        event.sourceId === "seen-at-2",
    ),
  );
  // No intervening transition should be fabricated across the 2 -> 5 gap.
  assert.equal(
    catchup.interveningChanges.some(
      (event) => event.fromRevision === 2 && event.revision === 5,
    ),
    false,
  );

  // Cumulative comparison still classifies skillsmp accurately.
  assert.equal(catchup.groups.destinationChanged.length, 1);
  assert.equal(catchup.groups.destinationChanged[0].sourceId, "skillsmp");

  const view = sourceReviewRevisionCatchupView({
    reviewed,
    current,
    history: [rev2],
  });
  const html = renderNodes(view.body);
  assert.match(html, /History gaps/);
  assert.match(html, /revisions 2 and 5/i);
});

test("current inbox remains authoritative for all actions and rejects stale snapshots without side effects", () => {
  const base = makeEntry({
    id: "skillsmp",
    name: "SkillsMP",
    baseUrl: "https://skillsmp.example",
  });
  const oldProposal = makeEntry({
    id: "skillsmp",
    name: "SkillsMP",
    baseUrl: "https://old-mirror.example",
  });
  const currentProposal = makeEntry({
    id: "skillsmp",
    name: "SkillsMP",
    baseUrl: "https://current-mirror.example",
  });

  const reviewed = makeSnapshot(1, [base], [oldProposal]);
  const rev2 = makeSnapshot(2, [base], [oldProposal]);
  const current = makeSnapshot(3, [base], [currentProposal]);

  const beforeReviewed = structuredClone(reviewed);
  const beforeRev2 = structuredClone(rev2);
  const beforeCurrent = structuredClone(current);

  // Stale action from rev2 must be rejected.
  const staleResult = resolveCatchupReviewAction(
    {
      action: [ACCEPT_SOURCE_ACTION],
      sourceId: ["skillsmp"],
      revision: ["2"],
      changeKind: ["address-changed"],
      entryDigest: [sourceEntryDigest(oldProposal)],
    },
    current,
  );
  assert.equal(staleResult.status, "rejected");
  assert.equal(staleResult.reason, "revision-changed");
  assert.equal(staleResult.nextState, null);

  // Action targeting current revision with stale entry digest must be rejected.
  const staleDigestResult = resolveCatchupReviewAction(
    {
      action: [ACCEPT_SOURCE_ACTION],
      sourceId: ["skillsmp"],
      revision: ["3"],
      changeKind: ["address-changed"],
      entryDigest: [sourceEntryDigest(oldProposal)],
    },
    current,
  );
  assert.equal(staleDigestResult.status, "rejected");
  assert.equal(staleDigestResult.reason, "entry-changed");
  assert.equal(staleDigestResult.nextState, null);

  // Valid action derived from the rendered view uses the authoritative current snapshot.
  const view = sourceReviewRevisionCatchupView({
    reviewed,
    current,
    history: [rev2],
  });
  const forms = view.body.flatMap((node) => extractForms(node));
  const acceptForm = forms.find(
    (form) =>
      form.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      form.fields.sourceId?.[0] === "skillsmp",
  );
  assert.ok(acceptForm, "expected accept form for skillsmp");
  assert.equal(acceptForm.fields.revision[0], "3");
  assert.equal(
    acceptForm.fields.entryDigest[0],
    sourceEntryDigest(currentProposal),
  );

  const accepted = resolveCatchupReviewAction(acceptForm.fields, current);
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.revision, 3);
  assert.equal(
    accepted.nextState.list.sources.find((s) => s.id === "skillsmp")?.baseUrl,
    "https://current-mirror.example",
  );

  // Leave-pending action works and makes no state change.
  const leaveForm = forms.find(
    (form) =>
      form.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION &&
      form.fields.sourceId?.[0] === "skillsmp",
  );
  assert.ok(leaveForm, "expected leave-pending form for skillsmp");
  const left = resolveCatchupReviewAction(leaveForm.fields, current);
  assert.equal(left.status, "left-pending");
  assert.equal(left.nextState, null);

  // Inputs were never mutated.
  assert.deepEqual(reviewed, beforeReviewed);
  assert.deepEqual(rev2, beforeRev2);
  assert.deepEqual(current, beforeCurrent);
});

test("lobehub opt-ins are preserved in catchup view and accepted state", () => {
  const lobehub = structuredClone(
    BUILT_IN_SOURCES.sources.find((source) => source.id === "lobehub"),
  );
  assert.ok(lobehub);
  const lobehubUpdate = {
    ...lobehub,
    enabled: true,
    baseUrl: "https://market-next.lobehub.com",
  };

  const reviewed = makeSnapshot(1, [lobehub], [], {
    lobehubAvailability: { lobehub: true },
  });
  const currentWithoutOptIn = makeSnapshot(2, [lobehub], [lobehubUpdate], {
    lobehubAvailability: { lobehub: true },
  });
  const currentWithOptIn = makeSnapshot(2, [lobehub], [lobehubUpdate], {
    lobehubAvailability: { lobehub: true },
    optIns: new Set(["lobehub"]),
  });

  // Without opt-in, lobehub must remain disabled.
  const viewNoOptIn = sourceReviewRevisionCatchupView({
    reviewed,
    current: currentWithoutOptIn,
  });
  assert.match(
    renderNodes(viewNoOptIn.body),
    /Disabled by default \(separate opt-in required\)/,
  );
  const acceptedNoOptIn = resolveCatchupReviewAction(
    {
      action: [ACCEPT_SOURCE_ACTION],
      sourceId: ["lobehub"],
      revision: ["2"],
      changeKind: ["address-changed"],
      entryDigest: [sourceEntryDigest(lobehubUpdate)],
    },
    currentWithoutOptIn,
  );
  assert.equal(acceptedNoOptIn.status, "accepted");
  assert.equal(
    acceptedNoOptIn.nextState.list.sources.find((s) => s.id === "lobehub")
      ?.enabled,
    false,
  );

  // With explicit opt-in, lobehub stays enabled when accepted.
  const viewWithOptIn = sourceReviewRevisionCatchupView({
    reviewed,
    current: currentWithOptIn,
  });
  assert.match(
    renderNodes(viewWithOptIn.body),
    /Enabled while the opt-in remains on/,
  );
  const acceptedWithOptIn = resolveCatchupReviewAction(
    {
      action: [ACCEPT_SOURCE_ACTION],
      sourceId: ["lobehub"],
      revision: ["2"],
      changeKind: ["address-changed"],
      entryDigest: [sourceEntryDigest(lobehubUpdate)],
    },
    currentWithOptIn,
  );
  assert.equal(acceptedWithOptIn.status, "accepted");
  assert.equal(
    acceptedWithOptIn.nextState.list.sources.find((s) => s.id === "lobehub")
      ?.enabled,
    true,
  );
});

test("no gap is reported when current revision does not advance past reviewed revision", () => {
  const base = makeEntry({ id: "skillsmp", name: "SkillsMP" });
  const reviewed = makeSnapshot(3, [base]);
  const current = makeSnapshot(3, [base]);
  const catchup = buildRevisionCatchup({ reviewed, current });
  assert.equal(catchup.historyComplete, true);
  assert.deepEqual(catchup.historyGaps, []);
  assert.deepEqual(catchup.interveningChanges, []);
});
