import assert from "node:assert/strict";
import test from "node:test";
import { listTrust } from "../packages/core/src/trust-settings.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  TRUST_SEARCH_CLEAR_ACTION,
  TRUST_SEARCH_REFRESH_ACTION,
  TRUST_SEARCH_SELECT_ACTION,
} from "../packages/picker/src/trust-settings-operation-search.ts";
import {
  startTrustSearchReview,
  refreshTrustSearchReview,
} from "../packages/picker/src/trust-search-refresh-explanation.ts";

function saved(scopeId, fields = {}, label = "Shared") {
  return {
    label,
    savedAt: "2026-01-02T00:00:00Z",
    grant: {
      valid: true,
      scope: "skill",
      scopeId,
      setting: "one-time",
      operations: ["load"],
      approvedVersion: "v1",
      ...fields,
    },
  };
}

const snapshot = (grants, organizations = []) => ({ grants, organizations });
const keyOf = (grant) => listTrust(snapshot([grant]))[0].key;
const review = (key) => ({ action: [TRUST_SEARCH_SELECT_ACTION], key: [key] });
const clear = { action: [TRUST_SEARCH_CLEAR_ACTION] };
const marking = { login: "Team", membership: "unchecked" };

function checkView(state, ...patterns) {
  const page = renderPage(state.view);
  const { main, announcement } = renderUpdate(state.view);
  assert.ok(page.includes('<main id="main">' + main + "</main>"));
  assert.ok(announcement);
  for (const pattern of patterns) {
    assert.match(main, pattern);
    assert.match(announcement, pattern);
    assert.match(page.split('id="announcement"')[1], pattern);
  }
  return main;
}

test("the initial page identifies the selected namesake and offers the full list", () => {
  const provider = saved("north", { scope: "provider" });
  const source = saved("south", { scope: "source" });
  const data = snapshot(
    [source, provider, saved("other", {}, "Elsewhere")],
    [marking],
  );
  const selectedKey = keyOf(source);
  const initial = startTrustSearchReview(data, {
    query: "  shared ",
    operation: "load",
    selectedKey,
  });
  const main = checkView(
    initial,
    /2 of 4/,
    /load/,
    /shared/,
    /Selected.*source.*south.*v1/i,
  );
  assert.match(main, /provider.*north/);
  assert.match(main, /Show all settings/);
  assert.doesNotMatch(main, /Team|Elsewhere|trust-remove|grant-permission/);
  assert.equal(initial.search.selectedIndex, 1);

  const full = refreshTrustSearchReview(initial, data, clear);
  assert.equal(full.search.selectedKey, selectedKey);
  assert.deepEqual(
    full.search.matchingEntries.map((e) => e.row),
    listTrust(data),
  );
  assert.match(
    checkView(full, /4 of 4/),
    /Team.*membership.*unchecked.*no explicit operations/i,
  );
  assert.equal(initial.search.counts.matching, 2);
});

test("a renamed selection can leave and rejoin the matches without being removed", () => {
  const a = saved("north");
  const b = saved("south");
  const selectedKey = keyOf(b);
  const initial = startTrustSearchReview(snapshot([a, b]), {
    query: "shared",
    operation: "load",
    selectedKey,
  });
  const renamed = snapshot([a, { ...b, label: "Revised" }]);
  const hidden = refreshTrustSearchReview(initial, renamed);
  const main = checkView(
    hidden,
    /1 of 2/,
    /south/,
    /no longer matches/i,
    /still saved/i,
  );
  assert.doesNotMatch(main, /removed|Review Revised/i);
  assert.equal(hidden.search.selectedKey, null);
  assert.equal(hidden.selectedKey, selectedKey);
  const all = refreshTrustSearchReview(hidden, renamed, clear);
  assert.equal(all.search.selectedEntry.row.label, "Revised");

  const returned = refreshTrustSearchReview(hidden, snapshot([a, b]));
  assert.equal(returned.search.selectedKey, selectedKey);
  checkView(returned, /now matches/i, /2 of 2/);
});

test("explains operation changes separately from actual removals and additions", () => {
  const old = saved("north");
  const changed = saved("north", { operations: ["download"] });
  const selectedKey = keyOf(old);
  const state = startTrustSearchReview(snapshot([old, saved("south")]), {
    operation: "load",
    selectedKey,
  });
  const after = snapshot([changed, saved("east")]);
  const next = refreshTrustSearchReview(state, after, {
    action: [TRUST_SEARCH_REFRESH_ACTION],
  });
  const main = checkView(
    next,
    /1 of 2/,
    /north.*load.*download/i,
    /no longer matches/i,
    /south.*removed/i,
    /east.*added/i,
  );
  assert.equal(next.selectedKey, null);
  assert.equal(next.search.selectedEntry, null);
  assert.deepEqual(
    next.search.matchingEntries.map((e) => e.row.scopeId),
    ["east"],
  );
  assert.doesNotMatch(main, /Review Shared[^"]*north/);
  const all = refreshTrustSearchReview(next, after, clear);
  assert.equal(all.selectedKey, null);
  assert.equal(
    all.search.matchingEntries.find((e) => e.row.scopeId === "north").row.key,
    keyOf(changed),
  );
  const reverse = refreshTrustSearchReview(next, state.snapshot);
  checkView(reverse, /north.*download.*load/i, /now matches/i);
});

test("operation changes never transfer a selection, even if the new grant matches", () => {
  const old = saved("same");
  const current = saved("same", { operations: ["load", "unload"] });
  const initial = startTrustSearchReview(snapshot([old]), {
    operation: "load",
    selectedKey: keyOf(old),
  });
  const next = refreshTrustSearchReview(initial, snapshot([current]));
  checkView(next, /load.*unload/, /1 of 1/);
  assert.equal(next.selectedKey, null);
  assert.equal(next.search.selectedEntry, null);

  const sibling = saved("same", { operations: ["search"] });
  const ambiguous = refreshTrustSearchReview(
    startTrustSearchReview(snapshot([old, sibling]), {
      operation: "load",
      selectedKey: keyOf(old),
    }),
    snapshot([current, sibling]),
  );
  assert.equal(ambiguous.selectedKey, null);
  assert.doesNotMatch(
    checkView(ambiguous, /removed/i, /added/i),
    /no longer matches/i,
  );
});

test("a unique version update shows current evidence before a fresh review", () => {
  const belt = (approvedVersion, version) =>
    saved("checks", {
      scope: "belt",
      approvedVersion,
      operations: ["load", "download"],
      observedVersions: [{ itemId: "links", version }],
    });
  const old = belt("v1", "r1");
  const current = belt("v2", "r2");
  const after = snapshot([current]);
  const initial = startTrustSearchReview(snapshot([old]), {
    operation: "download",
    selectedKey: keyOf(old),
  });
  const updated = refreshTrustSearchReview(initial, after, review(keyOf(old)));
  assert.equal(updated.search.selectedKey, keyOf(current));
  assert.equal(updated.reviewedEntry, null);
  const main = checkView(
    updated,
    /v1.*links r1.*v2.*links r2/,
    /current version v2/i,
    /choose again/i,
  );
  assert.ok(main.indexOf("current version v2") < main.indexOf(">Review<"));
  assert.doesNotMatch(main, /<form[^]*v1|<form[^]*r1|removed/i);
  const opened = refreshTrustSearchReview(
    updated,
    after,
    review(keyOf(current)),
  );
  assert.equal(opened.reviewedEntry.row.key, keyOf(current));
  assert.match(checkView(opened, /v2/, /links r2/), /2026-01-02/);
  const observedOnly = refreshTrustSearchReview(
    opened,
    snapshot([belt("v2", "r3")]),
  );
  assert.equal(observedOnly.reviewedEntry, null);
  checkView(observedOnly, /links r2.*links r3/);
});

test("a version-specific query hides the current version until the filter is cleared", () => {
  const old = saved("north");
  const updated = saved("north", { approvedVersion: "v2" });
  const data = snapshot([updated]);
  const initial = startTrustSearchReview(snapshot([old]), {
    operation: "load",
    query: "v1",
    selectedKey: keyOf(old),
  });
  const hidden = refreshTrustSearchReview(initial, data);
  const main = checkView(hidden, /0 of 1/, /v1.*v2/, /no longer matches/i);
  assert.doesNotMatch(main, /removed|>Review</i);
  assert.equal(hidden.search.selectedKey, null);
  const all = refreshTrustSearchReview(hidden, data, clear);
  assert.equal(all.search.selectedKey, keyOf(updated));
});

test("a surviving version with the same label prevents speculative version pairing", () => {
  const old = saved("north");
  const sibling = saved("north", { approvedVersion: "v2" });
  const latest = saved("north", { approvedVersion: "v3" });
  const before = snapshot([old, sibling]);
  const after = snapshot([sibling, latest]);
  const first = startTrustSearchReview(before, {
    operation: "load",
    selectedKey: keyOf(old),
  });
  const second = startTrustSearchReview(before, {
    operation: "load",
    selectedKey: keyOf(sibling),
  });
  const removed = refreshTrustSearchReview(first, after);
  checkView(removed, /v1.*removed/i, /v3.*added/i);
  assert.equal(removed.selectedKey, null);
  assert.equal(
    refreshTrustSearchReview(second, after).selectedKey,
    keyOf(sibling),
  );
});

test("two open views independently reconcile a removal and reject a stale review", () => {
  const a = saved("north");
  const b = saved("south");
  const data = snapshot([a, b]);
  const previous = structuredClone(data);
  const first = startTrustSearchReview(data, {
    operation: "load",
    selectedKey: keyOf(a),
  });
  const second = startTrustSearchReview(data, {
    operation: "load",
    selectedKey: keyOf(b),
  });
  const secondPage = renderPage(second.view);
  const next = snapshot([a]);
  const kept = refreshTrustSearchReview(first, next);
  assert.equal(kept.search.selectedEntry.row.scopeId, "north");
  checkView(kept, /south.*removed/i, /Selected.*north/i);
  assert.equal(renderPage(second.view), secondPage);
  assert.equal(second.search.selectedKey, keyOf(b));
  const stale = refreshTrustSearchReview(second, next, review(keyOf(b)));
  assert.equal(stale.selectedKey, null);
  assert.equal(stale.reviewedEntry, null);
  checkView(stale, /south.*removed/i, /choose again/i, /1 of 1/);
  assert.deepEqual(data, previous);
  assert.deepEqual(next, snapshot([a]));
});

test("organization membership is independent from a grant and has no operation", () => {
  const grant = saved("team", { scope: "organization" }, "Team");
  const data = snapshot([grant], [marking]);
  const membershipKey = listTrust(data).find((r) => r.membership).key;
  const checked = snapshot(
    [grant],
    [{ login: "TEAM", membership: "confirmed" }],
  );
  const initial = startTrustSearchReview(data, { selectedKey: membershipKey });
  const next = refreshTrustSearchReview(initial, checked);
  assert.equal(next.search.selectedKey, membershipKey);
  assert.equal(next.search.selectedEntry.kind, "organization-marking");
  checkView(next, /membership.*unchecked.*confirmed/i);
  const gone = refreshTrustSearchReview(next, snapshot([grant]));
  assert.equal(gone.selectedKey, null);
  checkView(gone, /membership.*removed/i, /1 of 1/);
  const filtered = startTrustSearchReview(data, { operation: "load" });
  const updated = refreshTrustSearchReview(filtered, checked);
  assert.equal(updated.search.counts.organizationMarkings, 0);
  assert.doesNotMatch(checkView(updated, /1 of 2/), /confirmed/);
  assert.match(
    renderUpdate(refreshTrustSearchReview(updated, checked, clear).view).main,
    /confirmed/,
  );
});

test("an empty filter result and a cleared or unchanged store have distinct explanations", () => {
  const entry = saved("north", { operations: ["search"] });
  const data = snapshot([entry]);
  const filtered = startTrustSearchReview(data, { operation: "unload" });
  assert.match(checkView(filtered, /0 of 1/), /Show all settings/);
  const same = refreshTrustSearchReview(filtered, data);
  checkView(same, /no changes/i);
  const empty = refreshTrustSearchReview(same, snapshot([]));
  checkView(empty, /0 of 0/, /settings are now empty/i);
  assert.doesNotMatch(renderPage(empty.view), />Review</);
});

test("review requires one visible key from the displayed and current results", () => {
  const a = saved("north");
  const b = saved("south", { operations: ["unload"] });
  const data = snapshot([a, b]);
  const initial = startTrustSearchReview(data, { operation: "load" });
  const ok = refreshTrustSearchReview(initial, data, review(keyOf(a)));
  assert.equal(ok.reviewedEntry.row.key, keyOf(a));
  for (const request of [
    review(keyOf(b)),
    review("unknown"),
    { ...review(keyOf(a)), key: [keyOf(a), keyOf(a)] },
    { action: [TRUST_SEARCH_SELECT_ACTION] },
    { action: [TRUST_SEARCH_SELECT_ACTION, TRUST_SEARCH_CLEAR_ACTION] },
    { action: ["trust-remove"], key: [keyOf(a)] },
  ]) {
    const refused = refreshTrustSearchReview(initial, data, request);
    assert.equal(refused.reviewedEntry, null);
    assert.equal(refused.selectedKey, null);
    assert.equal(refused.search.filters.operation, "load");
    checkView(refused, /choose again/i);
  }
  const newItem = saved("later");
  const late = refreshTrustSearchReview(
    initial,
    snapshot([a, newItem]),
    review(keyOf(newItem)),
  );
  assert.equal(late.reviewedEntry, null);
  assert.equal(late.selectedKey, null);
});

test("copies snapshot evidence, escapes display text and rejects malformed data", () => {
  const old = saved("north", {}, "A < B\u202e");
  const data = snapshot([old]);
  const initial = startTrustSearchReview(data, { selectedKey: keyOf(old) });
  old.grant.approvedVersion = "v2";
  const next = refreshTrustSearchReview(initial, data);
  assert.equal(initial.search.selectedEntry.row.version, "v1");
  const { main, announcement } = renderUpdate(next.view);
  assert.match(main, /A &lt; B/);
  assert.doesNotMatch(main, /A < B|\u202e/);
  assert.doesNotMatch(announcement, /\u202e/);
  assert.match(announcement, /v1.*v2/);
  assert.throws(
    () => refreshTrustSearchReview(initial, { grants: [] }),
    TypeError,
  );
  assert.throws(
    () => startTrustSearchReview(data, { operation: "other" }),
    TypeError,
  );
  assert.equal(initial.search.selectedKey, keyOf(saved("north")));
});

test("a reordered list keeps the exact selection and its new position", () => {
  const a = saved("north", {}, "First");
  const b = saved("south", { operations: ["unload", "load"] }, "Second");
  const oldKey = keyOf(b);
  const initial = startTrustSearchReview(snapshot([a, b]), {
    operation: "load",
    selectedKey: oldKey,
  });
  assert.equal(initial.search.selectedIndex, 1);
  const renamed = saved("south", { operations: ["load", "unload"] }, "Earlier");
  const current = snapshot([renamed, a]);
  const changed = refreshTrustSearchReview(initial, current, review(oldKey));
  assert.equal(changed.search.selectedIndex, 0);
  assert.equal(changed.selectedKey, oldKey);
  assert.equal(changed.reviewedEntry, null);
  checkView(changed, /Second.*Earlier/, /Selected Earlier/, /choose again/i);
  const opened = refreshTrustSearchReview(changed, current, review(oldKey));
  assert.equal(opened.reviewedEntry.row.key, oldKey);
});

test("clearing during a refresh describes the full list and identifies the lost selection", () => {
  const selected = saved("south");
  const initial = startTrustSearchReview(
    snapshot([saved("north"), selected], [marking]),
    {
      operation: "load",
      selectedKey: keyOf(selected),
    },
  );
  const all = refreshTrustSearchReview(
    initial,
    snapshot(
      [saved("north", { operations: ["search"] })],
      [{ login: "Team", membership: "confirmed" }],
    ),
    clear,
  );
  assert.equal(all.selectedKey, null);
  const main = checkView(
    all,
    /2 of 2/,
    /previously selected Shared \(skill south\).*removed/i,
    /membership.*unchecked.*confirmed/i,
  );
  assert.doesNotMatch(main, /no longer matches/i);
});
