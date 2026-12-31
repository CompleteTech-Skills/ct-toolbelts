import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILT_IN_SOURCES,
  applySourceUpdate,
  parseSourceList,
} from "../packages/connectors/src/source-list.ts";

const UNCHANGED_BUILT_IN = structuredClone(
  BUILT_IN_SOURCES.sources.find((entry) => entry.id === "skills.sh"),
);

assert.ok(UNCHANGED_BUILT_IN, "expected built-in skills.sh entry");

const MOVING_V1 = {
  id: "moving-catalog",
  name: "Moving Catalog",
  connector: "skills-directory",
  baseUrl: "https://origin-v1.example",
  enabled: true,
  saveResults: true,
  dailyLimit: 40,
};

const MOVING_V2 = {
  ...MOVING_V1,
  baseUrl: "https://origin-v2.example",
};

const MOVING_V3 = {
  ...MOVING_V1,
  baseUrl: "https://origin-v3.example",
};

const TEMP_SOURCE = {
  id: "temp-source",
  name: "Temp Source",
  connector: "agentskill.sh",
  baseUrl: "https://temp-source.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 25,
};

const listText = (revision, sources) =>
  JSON.stringify({ format: 1, revision, sources });

function applyText(state, rawText) {
  const parsed = parseSourceList(rawText);
  return applySourceUpdate(state, parsed);
}

function tryApplyText(state, rawText) {
  try {
    return { ...applyText(state, rawText), rejected: false };
  } catch {
    return { state, notices: [], rejected: true };
  }
}

test("direct jump over missed revisions matches stepped updates for active entries, waiting entries, and final notices", () => {
  const builtInSnapshot = structuredClone(BUILT_IN_SOURCES);
  const initialState = {
    list: parseSourceList(listText(2, [UNCHANGED_BUILT_IN, MOVING_V1])),
    waiting: [],
  };
  const initialSnapshot = structuredClone(initialState);

  const rev3Text = listText(3, [UNCHANGED_BUILT_IN, MOVING_V1, TEMP_SOURCE]);
  const rev4Text = listText(4, [UNCHANGED_BUILT_IN, MOVING_V2, TEMP_SOURCE]);
  const rev5Text = listText(5, [UNCHANGED_BUILT_IN, MOVING_V3]);

  // Direct jump from revision 2 to revision 5, skipping 3 and 4.
  const direct = applyText(initialState, rev5Text);

  // Step through every intermediate revision without reviewing pending items.
  const step3 = applyText(initialState, rev3Text);
  assert.equal(step3.state.list.revision, 3);
  assert.deepEqual(step3.state.list.sources, [UNCHANGED_BUILT_IN, MOVING_V1]);
  assert.deepEqual(step3.state.waiting, [TEMP_SOURCE]);
  assert.deepEqual(
    step3.notices.map((notice) => [notice.kind, notice.id]),
    [["new-source", TEMP_SOURCE.id]],
  );

  const step4 = applyText(step3.state, rev4Text);
  assert.equal(step4.state.list.revision, 4);
  assert.deepEqual(step4.state.list.sources, [UNCHANGED_BUILT_IN, MOVING_V1]);
  assert.deepEqual(step4.state.waiting, [MOVING_V2, TEMP_SOURCE]);
  assert.deepEqual(
    step4.notices.map((notice) => [notice.kind, notice.id]),
    [["address-changed", MOVING_V1.id]],
  );

  const step5 = applyText(step4.state, rev5Text);

  // Both paths must agree on active entries, waiting entries, and final notices.
  assert.deepEqual(direct.state, step5.state);
  assert.deepEqual(direct.notices, step5.notices);

  assert.equal(direct.state.list.revision, 5);
  assert.deepEqual(direct.state.list.sources, [UNCHANGED_BUILT_IN, MOVING_V1]);
  assert.deepEqual(direct.state.waiting, [MOVING_V3]);
  assert.deepEqual(
    direct.notices.map((notice) => [notice.kind, notice.id]),
    [["address-changed", MOVING_V3.id]],
  );
  assert.equal(
    direct.state.list.sources.some((entry) => entry.id === TEMP_SOURCE.id),
    false,
  );
  assert.equal(
    direct.state.waiting.some((entry) => entry.id === TEMP_SOURCE.id),
    false,
  );
  assert.equal(
    direct.state.waiting.some((entry) => entry.baseUrl === MOVING_V2.baseUrl),
    false,
  );
  assert.equal(
    direct.notices.some((notice) => notice.id === TEMP_SOURCE.id),
    false,
  );

  // Pure update functions must not mutate caller state or shipped defaults.
  assert.deepEqual(initialState, initialSnapshot);
  assert.deepEqual(BUILT_IN_SOURCES, builtInSnapshot);
});

test("replaying older revisions or damaged updates after a jump keeps the last good copy and hides obsolete origins", () => {
  const initialState = {
    list: parseSourceList(listText(2, [UNCHANGED_BUILT_IN, MOVING_V1])),
    waiting: [],
  };
  const rev5Text = listText(5, [UNCHANGED_BUILT_IN, MOVING_V3]);
  const jumped = applyText(initialState, rev5Text);
  const lastGoodSnapshot = structuredClone(jumped.state);

  const staleReplays = [
    ["older rev 1 with built-in list", listText(1, [UNCHANGED_BUILT_IN])],
    [
      "older rev 2 with v1 origin",
      listText(2, [UNCHANGED_BUILT_IN, MOVING_V1]),
    ],
    [
      "older rev 3 with temp source and v1 origin",
      listText(3, [UNCHANGED_BUILT_IN, MOVING_V1, TEMP_SOURCE]),
    ],
    [
      "older rev 4 with temp source and v2 origin",
      listText(4, [UNCHANGED_BUILT_IN, MOVING_V2, TEMP_SOURCE]),
    ],
    [
      "equal rev 5 carrying obsolete origin and temp source",
      listText(5, [UNCHANGED_BUILT_IN, MOVING_V2, TEMP_SOURCE]),
    ],
  ];

  for (const [label, payload] of staleReplays) {
    const replayed = applyText(jumped.state, payload);
    assert.deepEqual(replayed.state, lastGoodSnapshot, label);
    assert.deepEqual(replayed.notices, [], `${label}: must emit no notices`);
    assert.equal(
      replayed.state.waiting.some((entry) => entry.id === TEMP_SOURCE.id),
      false,
      `${label}: removed temp source must not reappear`,
    );
    assert.equal(
      replayed.state.waiting.some(
        (entry) => entry.baseUrl === MOVING_V2.baseUrl,
      ),
      false,
      `${label}: obsolete v2 origin must not reappear`,
    );
  }

  const damagedUpdates = [
    ["malformed json", '{"format":1,"revision":6'],
    [
      "wrong format version",
      JSON.stringify({
        format: 2,
        revision: 6,
        sources: [UNCHANGED_BUILT_IN, MOVING_V2, TEMP_SOURCE],
      }),
    ],
    [
      "unknown connector",
      listText(6, [
        UNCHANGED_BUILT_IN,
        { ...MOVING_V2, connector: "unknown-connector" },
      ]),
    ],
    [
      "non-public local origin",
      listText(6, [
        UNCHANGED_BUILT_IN,
        { ...TEMP_SOURCE, baseUrl: "https://internal.local" },
      ]),
    ],
    [
      "loopback IPv4 origin",
      listText(6, [
        UNCHANGED_BUILT_IN,
        { ...TEMP_SOURCE, baseUrl: "https://127.0.0.1" },
      ]),
    ],
    [
      "duplicate source id",
      listText(6, [UNCHANGED_BUILT_IN, MOVING_V2, MOVING_V3]),
    ],
    [
      "unexpected extra field",
      JSON.stringify({
        format: 1,
        revision: 6,
        sources: [UNCHANGED_BUILT_IN],
        extra: true,
      }),
    ],
    ["oversized payload", "x".repeat(65 * 1024)],
  ];

  for (const [label, payload] of damagedUpdates) {
    assert.throws(() => parseSourceList(payload), label);
    const recovered = tryApplyText(jumped.state, payload);
    assert.equal(recovered.rejected, true, `${label}: must be rejected`);
    assert.deepEqual(recovered.state, lastGoodSnapshot, label);
    assert.deepEqual(recovered.notices, [], `${label}: no choice notices`);
    assert.deepEqual(
      recovered.state.waiting,
      [MOVING_V3],
      `${label}: only latest valid pending origin remains`,
    );
  }
});

test("stepping through an intermediate restriction preserves tightened active limits compared with a direct jump", () => {
  const initialState = {
    list: parseSourceList(listText(2, [UNCHANGED_BUILT_IN, MOVING_V1])),
    waiting: [],
  };

  const tightenedV2 = {
    ...MOVING_V2,
    saveResults: false,
    dailyLimit: 10,
  };
  const relaxedV3 = {
    ...MOVING_V3,
    saveResults: true,
    dailyLimit: 60,
  };

  const rev3Text = listText(3, [UNCHANGED_BUILT_IN, MOVING_V1, TEMP_SOURCE]);
  const rev4Text = listText(4, [UNCHANGED_BUILT_IN, tightenedV2, TEMP_SOURCE]);
  const rev5Text = listText(5, [UNCHANGED_BUILT_IN, relaxedV3]);

  const direct = applyText(initialState, rev5Text);
  const step3 = applyText(initialState, rev3Text);
  const step4 = applyText(step3.state, rev4Text);
  const step5 = applyText(step4.state, rev5Text);

  const directMoving = direct.state.list.sources.find(
    (entry) => entry.id === MOVING_V1.id,
  );
  const steppedMoving = step5.state.list.sources.find(
    (entry) => entry.id === MOVING_V1.id,
  );

  // Direct jump only sees rev 2 (40, saveResults: true) and rev 5 (60, saveResults: true).
  assert.equal(directMoving.dailyLimit, 40);
  assert.equal(directMoving.saveResults, true);

  // Stepped updates keep the tighter limits seen in intermediate rev 4.
  assert.equal(steppedMoving.dailyLimit, 10);
  assert.equal(steppedMoving.saveResults, false);

  // Both paths still agree on revision, unchanged built-in, waiting entry, and notices.
  assert.equal(direct.state.list.revision, step5.state.list.revision);
  assert.deepEqual(direct.state.list.sources[0], UNCHANGED_BUILT_IN);
  assert.deepEqual(step5.state.list.sources[0], UNCHANGED_BUILT_IN);
  assert.deepEqual(direct.state.waiting, [relaxedV3]);
  assert.deepEqual(step5.state.waiting, [relaxedV3]);
  assert.deepEqual(direct.notices, step5.notices);
});
