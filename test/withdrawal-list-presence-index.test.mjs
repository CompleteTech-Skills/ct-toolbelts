import assert from "node:assert/strict";
import test from "node:test";
import { checkBeltNotice } from "../packages/core/src/belt-notices.ts";
import { reconcileWithdrawalPublicList } from "../packages/core/src/withdrawal-public-list-reconciliation.ts";

const NOW = new Date("2026-12-31T12:00:00.000Z");
const FRESH_CHECKED_AT = "2026-12-31T11:30:00.000Z";
const STALE_CHECKED_AT = "2026-12-20T08:15:00.000Z";
const WITHDRAWN_AT = "2026-12-29T10:00:00.000Z";
const HOLD_AT = "2026-12-30T14:30:00.000Z";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

function referenceReconcile(input) {
  return {
    rows: input.library.map((copy) => {
      let publicStatus = "absent";
      if (input.publicList.refreshFailed) {
        publicStatus = "unavailable";
      } else if (
        input.publicList.entries.some(
          (entry) => entry.name === copy.name && entry.version === copy.version,
        )
      ) {
        publicStatus = "present";
      } else if (
        input.publicList.entries.some((entry) => entry.name === copy.name)
      ) {
        publicStatus = "reappeared-different-version";
      }
      const noticeCheck = checkBeltNotice({
        belt: copy.name,
        version: copy.version,
        saved: input.notices,
        now: input.now,
        maxAgeMs: input.maxAgeMs,
      });
      return {
        id: copy.id,
        origin: copy.origin,
        name: copy.name,
        version: copy.version,
        publicStatus,
        noticeCheck,
        reason: noticeCheck.notice?.reason ?? null,
        lastChecked: noticeCheck.lastChecked,
      };
    }),
  };
}

function trackEntries(entries) {
  let indexReads = 0;
  let fieldReads = 0;
  const perEntryReads = new Array(entries.length).fill(0);
  const trackedItems = entries.map((entry, index) =>
    Object.freeze({
      get name() {
        fieldReads += 1;
        perEntryReads[index] += 1;
        return entry.name;
      },
      get version() {
        fieldReads += 1;
        perEntryReads[index] += 1;
        return entry.version;
      },
    }),
  );
  const proxy = new Proxy(trackedItems, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) {
        indexReads += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    entries: proxy,
    getIndexReads: () => indexReads,
    getFieldReads: () => fieldReads,
    getMaxPerEntryReads: () =>
      perEntryReads.reduce((max, count) => (count > max ? count : max), 0),
  };
}

function buildLargeSyntheticFixture() {
  const totalBelts = 2500;
  const entries = [];

  for (let i = 0; i < totalBelts; i += 1) {
    const name = `belt-${String(i).padStart(4, "0")}`;
    if (i % 5 === 0) {
      // Exact version present alongside an alternate version.
      entries.push({ name, version: "2.0.0" });
      entries.push({ name, version: "1.0.0" });
    } else if (i % 5 === 1) {
      // Duplicate exact version entries.
      entries.push({ name, version: "1.0.0" });
      entries.push({ name, version: "1.0.0" });
    } else if (i % 5 === 2) {
      // Only alternate versions present (reappeared-different-version).
      entries.push({ name, version: "3.1.0" });
      entries.push({ name, version: "4.0.0" });
    } else if (i % 5 === 3) {
      // Intentionally absent from public list.
    } else {
      entries.push({ name, version: "1.5.0" });
    }
  }

  // Prototype-like names must never collide with object properties.
  entries.push({ name: "toString", version: "1.0.0" });
  entries.push({ name: "constructor", version: "2.0.0" });

  // Deterministic shuffled order so matches appear at varied positions.
  const orderedEntries = [];
  const stride = 73;
  for (let offset = 0; offset < stride; offset += 1) {
    for (let i = offset; i < entries.length; i += stride) {
      orderedEntries.push(entries[i]);
    }
  }

  const library = [];
  for (let i = 0; i < 250; i += 1) {
    const beltIndex = i * 7;
    const name = `belt-${String(beltIndex).padStart(4, "0")}`;
    const origin = i % 2 === 0 ? "saved" : "imported";
    const version =
      beltIndex % 5 === 4 ? (i % 4 === 0 ? "1.5.0" : "9.9.9") : "1.0.0";
    library.push({ id: `copy-${i}`, origin, name, version });
  }
  // Extra copies for prototype-like names (exact, alternate, absent).
  library.push(
    {
      id: "proto-present",
      origin: "saved",
      name: "toString",
      version: "1.0.0",
    },
    {
      id: "proto-alt",
      origin: "imported",
      name: "constructor",
      version: "1.0.0",
    },
    {
      id: "proto-absent",
      origin: "saved",
      name: "__proto__",
      version: "1.0.0",
    },
    {
      id: "proto-absent-2",
      origin: "imported",
      name: "hasOwnProperty",
      version: "1.0.0",
    },
  );

  // Notices covering present, alternate-version, absent, withdrawn, on-hold,
  // and version-agnostic (version: null) entries.
  const notices = [
    {
      belt: "belt-0000",
      version: "1.0.0",
      state: "withdrawn",
      reason: "Synthetic withdrawal on a present belt.",
      at: WITHDRAWN_AT,
    },
    {
      belt: "belt-0007",
      version: "1.0.0",
      state: "withdrawn",
      reason: "Synthetic withdrawal on a reappeared belt.",
      at: WITHDRAWN_AT,
    },
    {
      belt: "belt-0028",
      version: null,
      state: "withdrawn",
      reason: "Synthetic all-version withdrawal on an absent belt.",
      at: WITHDRAWN_AT,
    },
    {
      belt: "belt-0035",
      version: "1.0.0",
      state: "on-hold",
      reason: "Synthetic hold awaiting review.",
      at: HOLD_AT,
    },
    {
      belt: "belt-0042",
      version: "9.9.9",
      state: "withdrawn",
      reason: "Synthetic withdrawal on a different version.",
      at: WITHDRAWN_AT,
    },
    {
      belt: "constructor",
      version: "1.0.0",
      state: "on-hold",
      reason: "Synthetic hold on prototype-named belt.",
      at: HOLD_AT,
    },
  ];

  return { orderedEntries, library, notices };
}

test("large synthetic list matches reference and visits each public entry once", () => {
  const { orderedEntries, library, notices } = buildLargeSyntheticFixture();
  const tracker = trackEntries(orderedEntries);
  const savedNotices = {
    list: {
      format_version: 1,
      generated_at: FRESH_CHECKED_AT,
      notices,
    },
    checkedAt: FRESH_CHECKED_AT,
  };

  const actual = reconcileWithdrawalPublicList({
    library,
    publicList: { entries: tracker.entries, refreshFailed: false },
    notices: savedNotices,
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });

  const expected = referenceReconcile({
    library,
    publicList: { entries: orderedEntries, refreshFailed: false },
    notices: savedNotices,
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });

  assert.deepEqual(actual, expected);

  // Bounded work: each public entry is visited once, not once or twice per copy.
  assert.equal(tracker.getIndexReads(), orderedEntries.length);
  assert.equal(tracker.getFieldReads(), orderedEntries.length * 2);
  assert.equal(tracker.getMaxPerEntryReads(), 2);

  // All four statuses exercised (unavailable is tested separately).
  const statuses = new Set(actual.rows.map((row) => row.publicStatus));
  assert.deepEqual([...statuses].sort(), [
    "absent",
    "present",
    "reappeared-different-version",
  ]);

  // Verify checkBeltNotice stays authoritative regardless of public presence.
  const byId = new Map(actual.rows.map((row) => [row.id, row]));
  assert.equal(byId.get("copy-0").publicStatus, "present");
  assert.equal(byId.get("copy-0").noticeCheck.status, "warn");
  assert.equal(
    byId.get("copy-0").reason,
    "Synthetic withdrawal on a present belt.",
  );
  assert.equal(byId.get("copy-0").lastChecked, FRESH_CHECKED_AT);

  assert.equal(byId.get("copy-1").publicStatus, "reappeared-different-version");
  assert.equal(byId.get("copy-1").noticeCheck.status, "warn");
  assert.equal(
    byId.get("copy-1").reason,
    "Synthetic withdrawal on a reappeared belt.",
  );
  assert.equal(byId.get("copy-1").lastChecked, FRESH_CHECKED_AT);

  assert.equal(byId.get("copy-4").publicStatus, "absent");
  assert.equal(byId.get("copy-4").noticeCheck.status, "warn");
  assert.equal(
    byId.get("copy-4").reason,
    "Synthetic all-version withdrawal on an absent belt.",
  );
  assert.equal(byId.get("copy-4").lastChecked, FRESH_CHECKED_AT);

  // Different-version notice must not warn for copy-6 (version 1.0.0).
  assert.equal(byId.get("copy-6").noticeCheck.status, "clear");
  assert.equal(byId.get("copy-6").reason, null);
  assert.equal(byId.get("copy-6").lastChecked, FRESH_CHECKED_AT);

  // Prototype-like names handled safely.
  assert.equal(byId.get("proto-present").publicStatus, "present");
  assert.equal(
    byId.get("proto-alt").publicStatus,
    "reappeared-different-version",
  );
  assert.equal(byId.get("proto-alt").noticeCheck.status, "warn");
  assert.equal(
    byId.get("proto-alt").reason,
    "Synthetic hold on prototype-named belt.",
  );
  assert.equal(byId.get("proto-absent").publicStatus, "absent");
  assert.equal(byId.get("proto-absent-2").publicStatus, "absent");
});

test("mixed entry orderings produce identical results to reference", () => {
  const { orderedEntries, library, notices } = buildLargeSyntheticFixture();
  const savedNotices = {
    list: {
      format_version: 1,
      generated_at: FRESH_CHECKED_AT,
      notices,
    },
    checkedAt: FRESH_CHECKED_AT,
  };
  const reversedEntries = [...orderedEntries].reverse();
  const tracker = trackEntries(reversedEntries);

  const actual = reconcileWithdrawalPublicList({
    library,
    publicList: { entries: tracker.entries, refreshFailed: false },
    notices: savedNotices,
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  const expected = referenceReconcile({
    library,
    publicList: { entries: orderedEntries, refreshFailed: false },
    notices: savedNotices,
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });

  assert.deepEqual(actual, expected);
  assert.equal(tracker.getIndexReads(), reversedEntries.length);
  assert.equal(tracker.getMaxPerEntryReads(), 2);
});

test("failed refresh skips public list scan and preserves stale notice warnings and last check dates", () => {
  const { orderedEntries, library, notices } = buildLargeSyntheticFixture();
  const tracker = trackEntries(orderedEntries);
  const staleNotices = {
    list: {
      format_version: 1,
      generated_at: STALE_CHECKED_AT,
      notices,
    },
    checkedAt: STALE_CHECKED_AT,
  };

  const actual = reconcileWithdrawalPublicList({
    library,
    publicList: { entries: tracker.entries, refreshFailed: true },
    notices: staleNotices,
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  const expected = referenceReconcile({
    library,
    publicList: { entries: orderedEntries, refreshFailed: true },
    notices: staleNotices,
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });

  assert.deepEqual(actual, expected);
  assert.equal(tracker.getIndexReads(), 0);
  assert.equal(tracker.getFieldReads(), 0);
  assert.ok(actual.rows.every((row) => row.publicStatus === "unavailable"));
  assert.ok(actual.rows.every((row) => row.noticeCheck.stale === true));
  assert.ok(actual.rows.every((row) => row.lastChecked === STALE_CHECKED_AT));

  const warned = actual.rows.filter((row) => row.noticeCheck.status === "warn");
  const unknown = actual.rows.filter(
    (row) => row.noticeCheck.status === "unknown",
  );
  assert.ok(warned.length > 0);
  assert.ok(unknown.length > 0);
  assert.ok(warned.every((row) => typeof row.reason === "string"));
  assert.ok(warned.every((row) => row.noticeCheck.needsPerson === true));
  assert.ok(unknown.every((row) => row.reason === null));
});

test("missing notice snapshot reports unknown with null reason and lastChecked", () => {
  const library = [
    { id: "a", origin: "saved", name: "alpha", version: "1.0.0" },
    { id: "b", origin: "imported", name: "beta", version: "2.0.0" },
  ];
  const entries = [{ name: "alpha", version: "1.0.0" }];
  const actual = reconcileWithdrawalPublicList({
    library,
    publicList: { entries, refreshFailed: false },
    notices: null,
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  const expected = referenceReconcile({
    library,
    publicList: { entries, refreshFailed: false },
    notices: null,
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(actual, expected);
  assert.deepEqual(
    actual.rows.map((row) => [
      row.publicStatus,
      row.noticeCheck.status,
      row.reason,
      row.lastChecked,
    ]),
    [
      ["present", "unknown", null, null],
      ["absent", "unknown", null, null],
    ],
  );
});

test("empty library does not scan public list entries", () => {
  const tracker = trackEntries([
    { name: "belt-0", version: "1.0.0" },
    { name: "belt-1", version: "2.0.0" },
  ]);
  const result = reconcileWithdrawalPublicList({
    library: [],
    publicList: { entries: tracker.entries, refreshFailed: false },
    notices: null,
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(result, { rows: [] });
  assert.equal(tracker.getIndexReads(), 0);
  assert.equal(tracker.getFieldReads(), 0);
});

test("index is scoped per call and reflects snapshot changes immediately", () => {
  const library = [
    { id: "c1", origin: "saved", name: "alpha", version: "1.0.0" },
  ];
  const notices = {
    list: { format_version: 1, generated_at: FRESH_CHECKED_AT, notices: [] },
    checkedAt: FRESH_CHECKED_AT,
  };
  const states = [
    { entries: [{ name: "alpha", version: "1.0.0" }], refreshFailed: false },
    { entries: [{ name: "alpha", version: "2.0.0" }], refreshFailed: false },
    { entries: [], refreshFailed: false },
    { entries: [{ name: "alpha", version: "1.0.0" }], refreshFailed: true },
  ];
  const statuses = states.map(
    (publicList) =>
      reconcileWithdrawalPublicList({
        library,
        publicList,
        notices,
        now: NOW,
        maxAgeMs: MAX_AGE_MS,
      }).rows[0].publicStatus,
  );
  assert.deepEqual(statuses, [
    "present",
    "reappeared-different-version",
    "absent",
    "unavailable",
  ]);
});

test("input validation rejects invalid library and publicList snapshots", () => {
  const validCopy = {
    id: "c1",
    origin: "saved",
    name: "alpha",
    version: "1.0.0",
  };
  assert.throws(
    () =>
      reconcileWithdrawalPublicList({
        library: null,
        publicList: { entries: [], refreshFailed: false },
        notices: null,
        now: NOW,
        maxAgeMs: MAX_AGE_MS,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      reconcileWithdrawalPublicList({
        library: [validCopy],
        publicList: { entries: null, refreshFailed: false },
        notices: null,
        now: NOW,
        maxAgeMs: MAX_AGE_MS,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      reconcileWithdrawalPublicList({
        library: [{ ...validCopy, origin: "other" }],
        publicList: { entries: [], refreshFailed: false },
        notices: null,
        now: NOW,
        maxAgeMs: MAX_AGE_MS,
      }),
    TypeError,
  );
});
