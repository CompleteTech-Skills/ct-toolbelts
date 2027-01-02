import assert from "node:assert/strict";
import test from "node:test";
import { loadSources } from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { buildSourceReviewPolicyComparison } from "../packages/picker/src/source-review-policy-comparison.ts";
import { compareSourceReviewPolicyUnits } from "../packages/picker/src/source-review-policy-units.ts";
import {
  buildSharedDestinationReport,
  sourceReviewSharedDestinationView,
} from "../packages/picker/src/source-review-shared-destination.ts";

const ALPHA_URL = "https://alpha.example";
const BETA_URL = "https://beta.example";

function makeBaseEntries(order = ["source-a", "source-b", "source-c"]) {
  const byId = new Map([
    [
      "source-a",
      {
        id: "source-a",
        name: "Catalog Alpha",
        connector: "skillsmp",
        baseUrl: ALPHA_URL,
        enabled: true,
        saveResults: false,
        dailyLimit: 20,
      },
    ],
    [
      "source-b",
      {
        id: "source-b",
        name: "Catalog Beta",
        connector: "skills.sh",
        baseUrl: BETA_URL,
        enabled: true,
        saveResults: true,
        dailyLimit: 40,
      },
    ],
    [
      "source-c",
      {
        id: "source-c",
        name: "Catalog Gamma",
        connector: "skills-directory",
        baseUrl: BETA_URL,
        enabled: false,
        saveResults: false,
        dailyLimit: 15,
      },
    ],
  ]);
  return order.map((id) => ({ ...byId.get(id) }));
}

function makeExchangeUpdate(
  revision,
  { order = ["source-a", "source-b", "source-c"], alphaDailyLimit = 20 } = {},
) {
  const exchangedUrl = {
    "source-a": BETA_URL,
    "source-b": ALPHA_URL,
    "source-c": BETA_URL,
  };
  return {
    format: 1,
    revision,
    sources: makeBaseEntries(order).map((entry) => ({
      ...entry,
      baseUrl: exchangedUrl[entry.id],
      ...(entry.id === "source-a" ? { dailyLimit: alphaDailyLimit } : {}),
    })),
  };
}

function createMemoryStore(initialState) {
  let saved = JSON.stringify(initialState);
  let saveCount = 0;
  return {
    get saveCount() {
      return saveCount;
    },
    async readSaved() {
      return saved;
    },
    async save(text) {
      saved = text;
      saveCount += 1;
    },
  };
}

function entriesById(entries) {
  return Object.fromEntries(
    [...entries]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((entry) => [
        entry.id,
        {
          baseUrl: entry.baseUrl,
          connector: entry.connector,
          enabled: entry.enabled,
          saveResults: entry.saveResults,
          dailyLimit: entry.dailyLimit,
        },
      ]),
  );
}

function normalizeSharedReport(report) {
  const proposals = Object.fromEntries(
    [...report.proposals]
      .sort((left, right) => left.proposal.id.localeCompare(right.proposal.id))
      .map((item) => [
        item.proposal.id,
        {
          changeKind: item.changeKind,
          proposedUrl: item.proposal.baseUrl,
          proposedEnabledLabel: item.proposal.enabledLabel,
          ownPreviousId: item.ownPreviousEntry?.id ?? null,
          ownPreviousUrl: item.ownPreviousEntry?.baseUrl ?? null,
          sharesOwnUrl: item.ownPreviousEntry?.sharesBaseUrl ?? null,
          sharedActiveIds: [...item.sharedActiveIds].sort(),
          sharedWaitingIds: [...item.sharedWaitingIds].sort(),
          otherEnabledLabels: Object.fromEntries(
            [...item.otherListings]
              .sort((left, right) => left.id.localeCompare(right.id))
              .map((other) => [other.id, other.enabledLabel]),
          ),
        },
      ]),
  );
  const sharedGroups = [...report.sharedGroups]
    .sort((left, right) => left.baseUrl.localeCompare(right.baseUrl))
    .map((group) => ({
      baseUrl: group.baseUrl,
      activeIds: [...group.activeIds].sort(),
      waitingIds: [...group.waitingIds].sort(),
    }));
  return { revision: report.revision, proposals, sharedGroups };
}

function normalizePolicyRows(comparison) {
  return Object.fromEntries(
    [...comparison.rows]
      .sort((left, right) => left.sourceId.localeCompare(right.sourceId))
      .map((row) => [
        row.sourceId,
        {
          status: row.status,
          statusLabel: row.statusLabel,
          sourceChange: row.sourceChange,
          addressChanged: row.addressChanged,
          current: row.current,
          proposed: row.proposed,
          currentStatusLabel: row.currentStatusLabel,
          proposedStatusLabel: row.proposedStatusLabel,
          limitChange: row.limitChange,
          saveResultsChange: row.saveResultsChange,
        },
      ]),
  );
}

async function runExchangeScenario({ order, alphaDailyLimit }) {
  const initialState = {
    list: {
      format: 1,
      revision: 1,
      sources: makeBaseEntries(order),
    },
    waiting: [],
  };
  const store = createMemoryStore(initialState);

  const initial = await loadSources({
    readSaved: () => store.readSaved(),
    save: (text) => store.save(text),
  });
  assert.equal(store.saveCount, 0);
  assert.deepEqual(initial.notices, []);

  const update = makeExchangeUpdate(2, { order, alphaDailyLimit });
  const updated = await loadSources({
    readSaved: () => store.readSaved(),
    save: (text) => store.save(text),
    fetchText: async () => JSON.stringify(update),
  });
  assert.equal(store.saveCount, 1);

  const sharedBefore = buildSharedDestinationReport(updated.state);
  const sharedViewBefore = sourceReviewSharedDestinationView(updated.state);
  const policyBefore = buildSourceReviewPolicyComparison(
    initial.state,
    updated.state,
  );
  const unitsBefore = compareSourceReviewPolicyUnits([
    initial.state.list,
    updated.state.list,
  ]);

  // Damaged follow-up updates must be rejected without changing saved state.
  const damagedJson = await loadSources({
    readSaved: () => store.readSaved(),
    save: (text) => store.save(text),
    fetchText: async () => "{damaged-json",
  });
  assert.equal(store.saveCount, 1);
  assert.deepEqual(
    damagedJson.notices.map((notice) => notice.kind),
    ["update-failed"],
  );
  assert.deepEqual(damagedJson.state, updated.state);

  const damagedSchema = await loadSources({
    readSaved: () => store.readSaved(),
    save: (text) => store.save(text),
    fetchText: async () =>
      JSON.stringify(makeExchangeUpdate(3, { order, alphaDailyLimit: 0 })),
  });
  assert.equal(store.saveCount, 1);
  assert.deepEqual(
    damagedSchema.notices.map((notice) => notice.kind),
    ["update-failed"],
  );
  assert.deepEqual(damagedSchema.state, updated.state);

  // Reopen strictly from synthetic storage with no fetch.
  const reopened = await loadSources({
    readSaved: () => store.readSaved(),
    save: (text) => store.save(text),
  });
  assert.equal(store.saveCount, 1);
  assert.deepEqual(reopened.notices, []);
  assert.deepEqual(reopened.state, updated.state);

  const sharedAfter = buildSharedDestinationReport(reopened.state);
  const sharedViewAfter = sourceReviewSharedDestinationView(reopened.state);
  const policyAfter = buildSourceReviewPolicyComparison(
    initial.state,
    reopened.state,
  );
  const unitsAfter = compareSourceReviewPolicyUnits([
    initial.state.list,
    reopened.state.list,
  ]);

  return {
    initial,
    updated,
    reopened,
    sharedBefore,
    sharedAfter,
    sharedViewBefore,
    sharedViewAfter,
    policyBefore,
    policyAfter,
    unitsBefore,
    unitsAfter,
  };
}

test("destination exchange with one raised limit keeps active limit capped, preserves shared third source, and survives damaged follow-up updates", async () => {
  const result = await runExchangeScenario({
    order: ["source-a", "source-b", "source-c"],
    alphaDailyLimit: 35,
  });

  // Update notices identify only the two exchanging sources.
  assert.deepEqual(
    result.updated.notices.map((notice) => [notice.kind, notice.id]),
    [
      ["address-changed", "source-a"],
      ["address-changed", "source-b"],
    ],
  );

  // Active entries keep original addresses and cap source-a's daily limit.
  assert.deepEqual(entriesById(result.reopened.state.list.sources), {
    "source-a": {
      baseUrl: ALPHA_URL,
      connector: "skillsmp",
      enabled: true,
      saveResults: false,
      dailyLimit: 20,
    },
    "source-b": {
      baseUrl: BETA_URL,
      connector: "skills.sh",
      enabled: true,
      saveResults: true,
      dailyLimit: 40,
    },
    "source-c": {
      baseUrl: BETA_URL,
      connector: "skills-directory",
      enabled: false,
      saveResults: false,
      dailyLimit: 15,
    },
  });

  // Waiting entries carry the exchanged addresses and proposed limits by ID.
  assert.deepEqual(entriesById(result.reopened.state.waiting), {
    "source-a": {
      baseUrl: BETA_URL,
      connector: "skillsmp",
      enabled: true,
      saveResults: false,
      dailyLimit: 35,
    },
    "source-b": {
      baseUrl: ALPHA_URL,
      connector: "skills.sh",
      enabled: true,
      saveResults: true,
      dailyLimit: 40,
    },
  });

  // Shared destination report keeps previous addresses and includes disabled source-c.
  const expectedShared = {
    revision: 2,
    proposals: {
      "source-a": {
        changeKind: "address-changed",
        proposedUrl: BETA_URL,
        proposedEnabledLabel: "Enabled",
        ownPreviousId: "source-a",
        ownPreviousUrl: ALPHA_URL,
        sharesOwnUrl: false,
        sharedActiveIds: ["source-b", "source-c"],
        sharedWaitingIds: [],
        otherEnabledLabels: {
          "source-b": "Enabled",
          "source-c": "Disabled",
        },
      },
      "source-b": {
        changeKind: "address-changed",
        proposedUrl: ALPHA_URL,
        proposedEnabledLabel: "Enabled",
        ownPreviousId: "source-b",
        ownPreviousUrl: BETA_URL,
        sharesOwnUrl: false,
        sharedActiveIds: ["source-a"],
        sharedWaitingIds: [],
        otherEnabledLabels: {
          "source-a": "Enabled",
        },
      },
    },
    sharedGroups: [
      {
        baseUrl: ALPHA_URL,
        activeIds: ["source-a"],
        waitingIds: ["source-b"],
      },
      {
        baseUrl: BETA_URL,
        activeIds: ["source-b", "source-c"],
        waitingIds: ["source-a"],
      },
    ],
  };
  assert.deepEqual(normalizeSharedReport(result.sharedBefore), expectedShared);
  assert.deepEqual(normalizeSharedReport(result.sharedAfter), expectedShared);

  // Policy comparison tracks effective active and proposed limits by ID.
  const expectedPolicy = {
    "source-a": {
      status: "waiting",
      statusLabel: "Waiting for review",
      sourceChange: "existing-source",
      addressChanged: true,
      current: { saveResults: false, dailyLimit: 20 },
      proposed: { saveResults: false, dailyLimit: 35 },
      currentStatusLabel: "Enabled",
      proposedStatusLabel: "Enabled",
      limitChange: "changed",
      saveResultsChange: "unchanged",
    },
    "source-b": {
      status: "waiting",
      statusLabel: "Waiting for review",
      sourceChange: "existing-source",
      addressChanged: true,
      current: { saveResults: true, dailyLimit: 40 },
      proposed: { saveResults: true, dailyLimit: 40 },
      currentStatusLabel: "Enabled",
      proposedStatusLabel: "Enabled",
      limitChange: "unchanged",
      saveResultsChange: "unchanged",
    },
  };
  assert.deepEqual(normalizePolicyRows(result.policyBefore), expectedPolicy);
  assert.deepEqual(normalizePolicyRows(result.policyAfter), expectedPolicy);

  // Active policy units show no transition because source-a was not widened while waiting.
  assert.deepEqual(result.unitsBefore, {
    policyTransitions: [],
    introduced: [],
    removed: [],
    gaps: [],
  });
  assert.deepEqual(result.unitsAfter, result.unitsBefore);

  // Reopened rendered view keeps review labels, own previous entries, and disabled third source.
  const htmlBefore = renderNodes(result.sharedViewBefore.body);
  const htmlAfter = renderNodes(result.sharedViewAfter.body);
  assert.equal(htmlAfter, htmlBefore);
  assert.match(htmlAfter, /Catalog Alpha/);
  assert.match(htmlAfter, /Catalog Beta/);
  assert.match(htmlAfter, /Catalog Gamma/);
  assert.match(htmlAfter, /Own previous entry/i);
  assert.match(htmlAfter, /Disabled/);
  assert.match(htmlAfter, /does not cover/i);
  assert.match(
    result.sharedViewAfter.announcement ?? "",
    /2 shared destination groups/i,
  );
});

test("destination exchange with one lowered limit records that active limit unit transition while keeping other sources unchanged", async () => {
  const result = await runExchangeScenario({
    order: ["source-a", "source-b", "source-c"],
    alphaDailyLimit: 12,
  });

  // Lowered limit caps active source-a immediately while address change remains pending.
  assert.equal(
    entriesById(result.reopened.state.list.sources)["source-a"].dailyLimit,
    12,
  );
  assert.equal(
    entriesById(result.reopened.state.list.sources)["source-a"].baseUrl,
    ALPHA_URL,
  );
  assert.equal(
    entriesById(result.reopened.state.waiting)["source-a"].dailyLimit,
    12,
  );
  assert.equal(
    entriesById(result.reopened.state.waiting)["source-a"].baseUrl,
    BETA_URL,
  );

  const expectedUnits = {
    policyTransitions: [
      {
        fromRevision: 1,
        revision: 2,
        sourceId: "source-a",
        dailyLimit: {
          from: { kind: "value", value: 20 },
          to: { kind: "value", value: 12 },
        },
      },
    ],
    introduced: [],
    removed: [],
    gaps: [],
  };
  assert.deepEqual(result.unitsBefore, expectedUnits);
  assert.deepEqual(result.unitsAfter, expectedUnits);

  const policyRows = normalizePolicyRows(result.policyAfter);
  assert.deepEqual(policyRows["source-a"].current, {
    saveResults: false,
    dailyLimit: 12,
  });
  assert.deepEqual(policyRows["source-a"].proposed, {
    saveResults: false,
    dailyLimit: 12,
  });
  assert.equal(policyRows["source-a"].limitChange, "unchanged");
  assert.equal(policyRows["source-b"].current.dailyLimit, 40);
  assert.equal(policyRows["source-b"].proposed.dailyLimit, 40);
  assert.equal(policyRows["source-b"].limitChange, "unchanged");
});

test("reordered control with no policy change produces equivalent shared destination, policy comparison, and reopened state", async () => {
  const canonical = await runExchangeScenario({
    order: ["source-a", "source-b", "source-c"],
    alphaDailyLimit: 20,
  });
  const reordered = await runExchangeScenario({
    order: ["source-c", "source-b", "source-a"],
    alphaDailyLimit: 20,
  });

  assert.deepEqual(
    entriesById(reordered.reopened.state.list.sources),
    entriesById(canonical.reopened.state.list.sources),
  );
  assert.deepEqual(
    entriesById(reordered.reopened.state.waiting),
    entriesById(canonical.reopened.state.waiting),
  );
  assert.deepEqual(
    normalizeSharedReport(reordered.sharedAfter),
    normalizeSharedReport(canonical.sharedAfter),
  );
  assert.deepEqual(
    normalizePolicyRows(reordered.policyAfter),
    normalizePolicyRows(canonical.policyAfter),
  );
  assert.equal(
    normalizePolicyRows(reordered.policyAfter)["source-a"].limitChange,
    "unchanged",
  );
  assert.equal(
    normalizePolicyRows(reordered.policyAfter)["source-b"].limitChange,
    "unchanged",
  );
  assert.deepEqual(reordered.unitsAfter, {
    policyTransitions: [],
    introduced: [],
    removed: [],
    gaps: [],
  });
  assert.deepEqual(reordered.unitsAfter, canonical.unitsAfter);
});
