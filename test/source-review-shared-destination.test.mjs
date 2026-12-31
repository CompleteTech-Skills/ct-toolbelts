import assert from "node:assert/strict";
import test from "node:test";
import { applySourceUpdate } from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildSharedDestinationReport,
  sourceReviewSharedDestinationView,
} from "../packages/picker/src/source-review-shared-destination.ts";

const makeSource = (overrides = {}) => ({
  id: "source-a",
  name: "Source A",
  connector: "skillsmp",
  baseUrl: "https://alpha.example",
  enabled: true,
  saveResults: false,
  ...overrides,
});

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
  }
  return value;
}

test("two new waiting entries sharing an exact baseUrl are associated with each other", () => {
  const state = deepFreeze({
    list: {
      format: 1,
      revision: 2,
      sources: [
        makeSource({
          id: "existing",
          name: "Existing",
          connector: "skills.sh",
          baseUrl: "https://existing.example",
        }),
      ],
    },
    waiting: [
      makeSource({
        id: "new-one",
        name: "Catalog One",
        connector: "skills-directory",
        baseUrl: "https://shared.example",
        enabled: true,
      }),
      makeSource({
        id: "new-two",
        name: "Catalog Two",
        connector: "agentskill.sh",
        baseUrl: "https://shared.example",
        enabled: true,
      }),
    ],
  });

  const report = buildSharedDestinationReport(state);
  assert.equal(report.revision, 2);
  assert.equal(report.proposals.length, 2);
  assert.equal(report.sharedGroups.length, 1);

  const [first, second] = report.proposals;
  assert.equal(first.proposal.id, "new-one");
  assert.equal(first.changeKind, "new-source");
  assert.equal(first.ownPreviousEntry, null);
  assert.equal(first.hasSharedDestination, true);
  assert.deepEqual(first.sharedActiveIds, []);
  assert.deepEqual(first.sharedWaitingIds, ["new-two"]);
  assert.equal(first.otherListings.length, 1);
  assert.equal(first.otherListings[0].id, "new-two");
  assert.equal(first.otherListings[0].name, "Catalog Two");
  assert.equal(first.otherListings[0].connector, "agentskill.sh");
  assert.equal(first.otherListings[0].scope, "waiting");
  assert.match(first.otherListings[0].reviewStatus, /independent|separate/i);
  assert.match(first.independentReviewNote, /accepting one does not cover/i);

  assert.equal(second.proposal.id, "new-two");
  assert.equal(second.changeKind, "new-source");
  assert.equal(second.ownPreviousEntry, null);
  assert.equal(second.hasSharedDestination, true);
  assert.deepEqual(second.sharedActiveIds, []);
  assert.deepEqual(second.sharedWaitingIds, ["new-one"]);
  assert.equal(second.otherListings[0].name, "Catalog One");
  assert.equal(second.otherListings[0].connector, "skills-directory");

  assert.equal(report.sharedGroups[0].baseUrl, "https://shared.example");
  assert.deepEqual(report.sharedGroups[0].activeIds, []);
  assert.deepEqual(report.sharedGroups[0].waitingIds, ["new-one", "new-two"]);

  const view = sourceReviewSharedDestinationView(state);
  const html = renderNodes(view.body);
  assert.match(html, /Catalog One/);
  assert.match(html, /Catalog Two/);
  assert.match(html, /new-one/);
  assert.match(html, /new-two/);
  assert.match(html, /skills-directory/);
  assert.match(html, /agentskill\.sh/);
  assert.match(html, /https:\/\/shared\.example/);
  assert.match(html, /does not cover/i);
  assert.match(view.announcement ?? "", /shared destination/i);
});

test("an address change matching a disabled active source distinguishes own previous entry and labels disabled state", () => {
  const state = deepFreeze({
    list: {
      format: 1,
      revision: 4,
      sources: [
        makeSource({
          id: "moving",
          name: "Moving Source",
          connector: "skillsmp",
          baseUrl: "https://old.example",
          enabled: true,
        }),
        makeSource({
          id: "parked",
          name: "Parked Source",
          connector: "skills-directory",
          baseUrl: "https://destination.example",
          enabled: false,
        }),
      ],
    },
    waiting: [
      makeSource({
        id: "moving",
        name: "Moving Source",
        connector: "skillsmp",
        baseUrl: "https://destination.example",
        enabled: true,
      }),
    ],
  });

  const report = buildSharedDestinationReport(state);
  assert.equal(report.proposals.length, 1);

  const [entry] = report.proposals;
  assert.equal(entry.changeKind, "address-changed");
  assert.notEqual(entry.ownPreviousEntry, null);
  assert.equal(entry.ownPreviousEntry.id, "moving");
  assert.equal(entry.ownPreviousEntry.baseUrl, "https://old.example");
  assert.equal(entry.ownPreviousEntry.scope, "active");
  assert.equal(entry.ownPreviousEntry.sharesBaseUrl, false);

  assert.equal(entry.hasSharedDestination, true);
  assert.deepEqual(entry.sharedActiveIds, ["parked"]);
  assert.deepEqual(entry.sharedWaitingIds, []);
  assert.equal(entry.otherListings.length, 1);
  assert.equal(entry.otherListings[0].id, "parked");
  assert.equal(entry.otherListings[0].name, "Parked Source");
  assert.equal(entry.otherListings[0].connector, "skills-directory");
  assert.equal(entry.otherListings[0].enabled, false);
  assert.equal(entry.otherListings[0].enabledLabel, "Disabled");
  assert.equal(entry.otherListings[0].scope, "active");

  assert.equal(report.sharedGroups.length, 1);
  assert.equal(report.sharedGroups[0].baseUrl, "https://destination.example");
  assert.deepEqual(report.sharedGroups[0].activeIds, ["parked"]);
  assert.deepEqual(report.sharedGroups[0].waitingIds, ["moving"]);

  const view = sourceReviewSharedDestinationView(state);
  const html = renderNodes(view.body);
  assert.match(html, /Own previous entry/i);
  assert.match(html, /https:\/\/old\.example/);
  assert.match(html, /Parked Source/);
  assert.match(html, /parked/);
  assert.match(html, /Disabled/);
  assert.match(html, /skills-directory/);
  assert.match(html, /does not cover/i);
});

test("equal names on different origins are not grouped as sharing a destination", () => {
  const state = deepFreeze({
    list: {
      format: 1,
      revision: 3,
      sources: [
        makeSource({
          id: "active-copy",
          name: "Example Catalog",
          connector: "skills.sh",
          baseUrl: "https://origin-a.example",
          enabled: true,
        }),
      ],
    },
    waiting: [
      makeSource({
        id: "waiting-one",
        name: "Example Catalog",
        connector: "skills.sh",
        baseUrl: "https://origin-b.example",
        enabled: true,
      }),
      makeSource({
        id: "waiting-two",
        name: "Example Catalog",
        connector: "skills.sh",
        baseUrl: "https://origin-b.example/",
        enabled: true,
      }),
    ],
  });

  const report = buildSharedDestinationReport(state);
  assert.equal(report.proposals.length, 2);
  assert.equal(report.sharedGroups.length, 0);

  for (const proposal of report.proposals) {
    assert.equal(proposal.hasSharedDestination, false);
    assert.deepEqual(proposal.otherListings, []);
    assert.deepEqual(proposal.sharedActiveIds, []);
    assert.deepEqual(proposal.sharedWaitingIds, []);
  }

  const view = sourceReviewSharedDestinationView(state);
  const html = renderNodes(view.body);
  assert.match(
    html,
    /No other active or waiting source lists this exact destination/i,
  );
});

test("a later revision splitting the group updates associations without mutating the prior report", () => {
  const baseState = {
    list: {
      format: 1,
      revision: 1,
      sources: [
        makeSource({
          id: "anchor",
          name: "Anchor",
          connector: "skillsmp",
          baseUrl: "https://anchor.example",
        }),
      ],
    },
    waiting: [],
  };

  const rev2Update = {
    format: 1,
    revision: 2,
    sources: [
      makeSource({
        id: "anchor",
        name: "Anchor",
        connector: "skillsmp",
        baseUrl: "https://anchor.example",
      }),
      makeSource({
        id: "pair-a",
        name: "Pair A",
        connector: "skills-directory",
        baseUrl: "https://pair.example",
      }),
      makeSource({
        id: "pair-b",
        name: "Pair B",
        connector: "agentskill.sh",
        baseUrl: "https://pair.example",
      }),
    ],
  };

  const rev2 = applySourceUpdate(baseState, rev2Update).state;
  const rev2Report = buildSharedDestinationReport(rev2);
  assert.equal(rev2Report.revision, 2);
  assert.equal(rev2Report.sharedGroups.length, 1);
  assert.deepEqual(rev2Report.sharedGroups[0].waitingIds, ["pair-a", "pair-b"]);

  const rev3Update = {
    format: 1,
    revision: 3,
    sources: [
      makeSource({
        id: "anchor",
        name: "Anchor",
        connector: "skillsmp",
        baseUrl: "https://anchor.example",
      }),
      makeSource({
        id: "pair-a",
        name: "Pair A",
        connector: "skills-directory",
        baseUrl: "https://pair-a.example",
      }),
      makeSource({
        id: "pair-b",
        name: "Pair B",
        connector: "agentskill.sh",
        baseUrl: "https://pair-b.example",
      }),
    ],
  };

  const rev3 = applySourceUpdate(rev2, rev3Update).state;
  const rev3Report = buildSharedDestinationReport(rev3);
  assert.equal(rev3Report.revision, 3);
  assert.equal(rev3Report.sharedGroups.length, 0);
  for (const proposal of rev3Report.proposals) {
    assert.equal(proposal.hasSharedDestination, false);
    assert.deepEqual(proposal.otherListings, []);
  }

  // Prior report remains intact.
  assert.equal(rev2Report.revision, 2);
  assert.equal(rev2Report.sharedGroups.length, 1);
  assert.deepEqual(rev2Report.sharedGroups[0].waitingIds, ["pair-a", "pair-b"]);
});

test("own previous active entry sharing the same baseUrl is not treated as another listing", () => {
  const state = deepFreeze({
    list: {
      format: 1,
      revision: 5,
      sources: [
        makeSource({
          id: "same-id",
          name: "Same Entry",
          connector: "skillsmp",
          baseUrl: "https://same.example",
          enabled: true,
        }),
      ],
    },
    waiting: [
      makeSource({
        id: "same-id",
        name: "Same Entry",
        connector: "skills-directory",
        baseUrl: "https://same.example",
        enabled: true,
      }),
    ],
  });

  const report = buildSharedDestinationReport(state);
  const [entry] = report.proposals;
  assert.equal(entry.changeKind, "address-changed");
  assert.notEqual(entry.ownPreviousEntry, null);
  assert.equal(entry.ownPreviousEntry.id, "same-id");
  assert.equal(entry.ownPreviousEntry.sharesBaseUrl, true);
  assert.equal(entry.ownPreviousEntry.connector, "skillsmp");
  assert.equal(entry.hasSharedDestination, false);
  assert.deepEqual(entry.otherListings, []);
  assert.equal(report.sharedGroups.length, 0);
});

test("lobehub disabled-by-default label is preserved when no opt-in is passed", () => {
  const state = deepFreeze({
    list: {
      format: 1,
      revision: 6,
      sources: [
        makeSource({
          id: "existing-dir",
          name: "Existing Dir",
          connector: "skills-directory",
          baseUrl: "https://hub.example",
          enabled: false,
        }),
      ],
    },
    waiting: [
      makeSource({
        id: "lobe-new",
        name: "Lobe Candidate",
        connector: "lobehub",
        baseUrl: "https://hub.example",
        enabled: true,
      }),
    ],
  });

  const withoutOptIn = buildSharedDestinationReport(state);
  assert.equal(
    withoutOptIn.proposals[0].proposal.enabledLabel,
    "Disabled by default (separate opt-in required)",
  );
  assert.equal(
    withoutOptIn.proposals[0].otherListings[0].enabledLabel,
    "Disabled",
  );

  const withOptIn = buildSharedDestinationReport(state, {
    optIns: new Set(["lobe-new"]),
  });
  assert.equal(
    withOptIn.proposals[0].proposal.enabledLabel,
    "Enabled while the opt-in remains on",
  );
});

test("empty waiting list returns an empty report and reassuring view", () => {
  const state = deepFreeze({
    list: {
      format: 1,
      revision: 1,
      sources: [makeSource()],
    },
    waiting: [],
  });

  const report = buildSharedDestinationReport(state);
  assert.equal(report.revision, 1);
  assert.deepEqual(report.proposals, []);
  assert.deepEqual(report.sharedGroups, []);

  const view = sourceReviewSharedDestinationView(state);
  const html = renderNodes(view.body);
  assert.match(html, /No pending source proposals/i);
  assert.equal(view.announcement, null);
});
