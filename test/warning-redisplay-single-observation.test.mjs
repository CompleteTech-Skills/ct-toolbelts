import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  CONFIRM_LOAD_WARNING_ACTION,
  RETURN_TO_SELECTION_ACTION,
  createWarningConfirmationReview,
  readWarningConfirmationResponse,
} from "../packages/picker/src/warning-confirmation-review.ts";

const scoreAt = (score) =>
  calculateLoadScore({
    items: [{ kind: "tool", tokens: 12_400, loaded: true }],
    totalContext: 100_000,
    multiplier: (score * 2 - 1) / 12.4,
  });

function proposal(proposalId, items) {
  return { proposalId, items };
}

function baseItems(version = "1.0.0") {
  return [
    { id: "tool-a", kind: "tool", name: "Alpha", version },
    { id: "skill-b", kind: "skill", name: "Beta", version: "2.0.0" },
  ];
}

function createReadCountingInput(observations) {
  const counts = Object.create(null);
  const bump = (key) => {
    counts[key] = (counts[key] ?? 0) + 1;
    return counts[key] - 1;
  };
  const pick = (key, selector) => {
    const index = Math.min(bump(key), observations.length - 1);
    return selector(observations[index]);
  };
  const makeItemProxy = (item, idx) => ({
    get id() {
      bump(`items[${idx}].id`);
      return item.id;
    },
    get kind() {
      bump(`items[${idx}].kind`);
      return item.kind;
    },
    get name() {
      bump(`items[${idx}].name`);
      return item.name;
    },
    get version() {
      bump(`items[${idx}].version`);
      return item.version;
    },
  });

  const input = {
    get proposal() {
      const current = pick("proposal", (obs) => obs.proposal);
      return {
        get proposalId() {
          bump("proposal.proposalId");
          return current.proposalId;
        },
        get items() {
          bump("proposal.items");
          return current.items.map((item, idx) => makeItemProxy(item, idx));
        },
      };
    },
    get score() {
      const current = pick("score", (obs) => obs.score);
      return {
        get itemCount() {
          bump("score.itemCount");
          return current.itemCount;
        },
        get tokensUsed() {
          bump("score.tokensUsed");
          return current.tokensUsed;
        },
        get contextCapacity() {
          bump("score.contextCapacity");
          return current.contextCapacity;
        },
        get percentUsed() {
          bump("score.percentUsed");
          return current.percentUsed;
        },
        get rawScore() {
          bump("score.rawScore");
          return current.rawScore;
        },
        get display() {
          bump("score.display");
          return current.display;
        },
        get level() {
          bump("score.level");
          return current.level;
        },
      };
    },
    get options() {
      const current = pick("options", (obs) => obs.options);
      return {
        get estimate() {
          bump("options.estimate");
          return current.estimate;
        },
        get personPresent() {
          bump("options.personPresent");
          return current.personPresent;
        },
        get usageBasis() {
          bump("options.usageBasis");
          return current.usageBasis;
        },
        get contextBasis() {
          bump("options.contextBasis");
          return current.contextBasis;
        },
        get usageEstimate() {
          bump("options.usageEstimate");
          return current.usageEstimate;
        },
        get contextEstimate() {
          bump("options.contextEstimate");
          return current.contextEstimate;
        },
      };
    },
  };

  return { input, counts };
}

function assertSingleObservationReads(counts, itemCount) {
  assert.equal(counts.proposal, 1);
  assert.equal(counts["proposal.proposalId"], 1);
  assert.equal(counts["proposal.items"], 1);
  assert.equal(counts.score, 1);
  assert.equal(counts["score.itemCount"], 1);
  assert.equal(counts["score.tokensUsed"], 1);
  assert.equal(counts["score.contextCapacity"], 1);
  assert.equal(counts["score.percentUsed"], 1);
  assert.equal(counts["score.rawScore"], 1);
  assert.equal(counts["score.display"], 1);
  assert.equal(counts["score.level"], 1);
  assert.equal(counts.options, 1);
  assert.equal(counts["options.estimate"], 1);
  assert.equal(counts["options.personPresent"], 1);
  assert.equal(counts["options.usageBasis"], 1);
  assert.equal(counts["options.contextBasis"], 1);
  assert.equal(counts["options.usageEstimate"], 1);
  assert.equal(counts["options.contextEstimate"], 1);
  for (let i = 0; i < itemCount; i += 1) {
    assert.equal(counts[`items[${i}].id`], 1);
    assert.equal(counts[`items[${i}].kind`], 1);
    assert.equal(counts[`items[${i}].name`], 1);
    assert.equal(counts[`items[${i}].version`], 1);
  }
}

function formsOf(node, found = []) {
  if (typeof node === "string") return found;
  if (node.tag === "form") found.push(node);
  for (const child of node.children) formsOf(child, found);
  return found;
}

function hiddenFields(form) {
  const out = {};
  for (const child of form.children) {
    if (
      typeof child !== "string" &&
      child.tag === "input" &&
      child.attrs.type === "hidden"
    ) {
      out[child.attrs.name] = child.attrs.value;
    }
  }
  return out;
}

function viewForms(view) {
  return view.body.flatMap((node) => formsOf(node)).map(hiddenFields);
}

function assertNoPermissionFields(result) {
  assert.equal("mayLoad" in result, false);
  assert.equal("allowed" in result, false);
  assert.equal("loaded" in result, false);
  assert.deepEqual(accessibilityProblems(result.view), []);
}

function assertViewMatchesObservation(result, expected, expectedNotice) {
  const rendered = renderUpdate(result.view);
  assert.equal(result.proposalId, expected.proposalId);
  assert.equal(result.proposalToken, expected.proposalToken);
  assert.deepEqual(result.warning, expected.warning);

  assert.ok(
    rendered.main.includes(`<dd>${expected.warning.score}</dd>`),
    `expected score ${expected.warning.score} in view`,
  );
  const htmlSymbol = expected.warning.symbol.replaceAll(">", "&gt;");
  assert.ok(
    rendered.main.includes(`${htmlSymbol} ${expected.warning.label}`),
    `expected level ${expected.warning.symbol} ${expected.warning.label} in view`,
  );
  if (expected.warning.message !== null) {
    assert.ok(rendered.main.includes(expected.warning.message));
  }
  if (expected.warning.note !== null) {
    assert.ok(rendered.main.includes(expected.warning.note));
  }
  for (const item of expected.items) {
    if (item.name) assert.ok(rendered.main.includes(item.name));
    if (item.version) assert.ok(rendered.main.includes(item.version));
  }

  const expectedStatus =
    expected.warning.confirm === "waiting"
      ? "Waiting for a person to be present."
      : expected.warning.confirm === "click"
        ? "Confirmation required."
        : "No confirmation required.";
  const expectedAnnouncement = [
    expectedNotice,
    `Score ${expected.warning.score}, ${expected.warning.symbol} ${expected.warning.label}.`,
    expected.warning.message,
    expected.warning.note,
    expectedStatus,
  ]
    .filter((part) => part !== null)
    .join(" ");
  assert.equal(result.view.announcement, expectedAnnouncement);
  assert.equal(rendered.announcement, expectedAnnouncement);

  const expectedForms =
    expected.warning.confirm === "waiting"
      ? []
      : expected.warning.confirm === "click"
        ? [
            {
              action: CONFIRM_LOAD_WARNING_ACTION,
              proposalId: expected.proposalId,
              proposalToken: expected.proposalToken,
            },
            {
              action: RETURN_TO_SELECTION_ACTION,
              proposalId: expected.proposalId,
              proposalToken: expected.proposalToken,
            },
          ]
        : [
            {
              action: RETURN_TO_SELECTION_ACTION,
              proposalId: expected.proposalId,
              proposalToken: expected.proposalToken,
            },
          ];
  assert.deepEqual(viewForms(result.view), expectedForms);
  assertNoPermissionFields(result);
}

test("crossings at 25, 50 and 75 read each observation once and match metadata, announcement and form fields", () => {
  const crossings = [
    [
      24.94,
      "24.9",
      "good",
      "Good",
      "+",
      24.96,
      "25",
      "warning",
      "Warning",
      "!",
    ],
    [
      49.94,
      "49.9",
      "warning",
      "Warning",
      "!",
      49.96,
      "50",
      "slow-down",
      "Slow down",
      ">",
    ],
    [
      74.94,
      "74.9",
      "slow-down",
      "Slow down",
      ">",
      74.96,
      "75",
      "strong-warning",
      "Strong warning",
      "!!",
    ],
  ];

  for (const [
    rawA,
    displayA,
    levelA,
    labelA,
    symbolA,
    rawB,
    displayB,
    levelB,
    labelB,
    symbolB,
  ] of crossings) {
    const obsA = {
      proposal: proposal("prop-cross", baseItems("1.0.0")),
      score: scoreAt(rawA),
      options: { estimate: false, personPresent: true },
    };
    const obsB = {
      proposal: proposal("prop-cross", baseItems("2.0.0")),
      score: scoreAt(rawB),
      options: {
        estimate: true,
        personPresent: true,
        usageBasis: "estimated",
        contextBasis: "user-setting",
      },
    };

    const expectedA = createWarningConfirmationReview(obsA);
    assert.equal(expectedA.warning.score, displayA);
    assert.equal(expectedA.warning.level, levelA);
    assert.equal(expectedA.warning.label, labelA);
    assert.equal(expectedA.warning.symbol, symbolA);

    const expectedB = createWarningConfirmationReview(obsB);
    assert.equal(expectedB.warning.score, displayB);
    assert.equal(expectedB.warning.level, levelB);
    assert.equal(expectedB.warning.label, labelB);
    assert.equal(expectedB.warning.symbol, symbolB);

    // Unanswered response while obsA transitions to obsB on any second read
    const unansweredRun = createReadCountingInput([obsA, obsB]);
    const unanswered = readWarningConfirmationResponse({}, unansweredRun.input);
    assert.equal(unanswered.status, "redisplay");
    assert.equal(unanswered.reason, "unanswered");
    assertSingleObservationReads(unansweredRun.counts, 2);
    assertViewMatchesObservation(unanswered, expectedA, unanswered.message);

    // Stale token from obsA submitted against obsB while obsB would revert to obsA
    const staleRun = createReadCountingInput([obsB, obsA]);
    const stale = readWarningConfirmationResponse(
      {
        action: [RETURN_TO_SELECTION_ACTION],
        proposalId: [expectedA.proposalId],
        proposalToken: [expectedA.proposalToken],
      },
      staleRun.input,
    );
    assert.equal(stale.status, "redisplay");
    assert.equal(stale.reason, "stale-proposal");
    assertSingleObservationReads(staleRun.counts, 2);
    assertViewMatchesObservation(stale, expectedB, stale.message);
  }
});

test("unanswered, repeated, invalid, return-to-selection and confirmation-not-required responses use one observation", () => {
  const obsStrong = {
    proposal: proposal("prop-resp", baseItems("1.0.0")),
    score: scoreAt(74.96),
    options: { estimate: false, personPresent: true },
  };
  const obsLow = {
    proposal: proposal("prop-resp", baseItems("9.9.9")),
    score: scoreAt(24.94),
    options: { estimate: true, personPresent: true },
  };
  const expectedStrong = createWarningConfirmationReview(obsStrong);
  const expectedLow = createWarningConfirmationReview(obsLow);

  const cases = [
    ["unanswered empty", {}, "redisplay", "unanswered"],
    [
      "unanswered blank action",
      {
        action: ["   "],
        proposalId: [expectedStrong.proposalId],
        proposalToken: [expectedStrong.proposalToken],
      },
      "redisplay",
      "unanswered",
    ],
    [
      "repeated action values",
      {
        action: [CONFIRM_LOAD_WARNING_ACTION, RETURN_TO_SELECTION_ACTION],
        proposalId: [expectedStrong.proposalId],
        proposalToken: [expectedStrong.proposalToken],
      },
      "redisplay",
      "unanswered",
    ],
    [
      "repeated proposalToken values",
      {
        action: [CONFIRM_LOAD_WARNING_ACTION],
        proposalId: [expectedStrong.proposalId],
        proposalToken: [
          expectedStrong.proposalToken,
          expectedStrong.proposalToken,
        ],
      },
      "redisplay",
      "unanswered",
    ],
    ["null submission", null, "redisplay", "invalid-submission"],
    [
      "unknown action",
      {
        action: ["other-action"],
        proposalId: [expectedStrong.proposalId],
        proposalToken: [expectedStrong.proposalToken],
      },
      "redisplay",
      "invalid-submission",
    ],
  ];

  for (const [label, values, expectedStatus, expectedReason] of cases) {
    const run = createReadCountingInput([obsStrong, obsLow]);
    const result = readWarningConfirmationResponse(values, run.input);
    assert.equal(result.status, expectedStatus, label);
    assert.equal(result.reason, expectedReason, label);
    assertSingleObservationReads(run.counts, 2);
    assertViewMatchesObservation(result, expectedStrong, result.message);
  }

  // Return to selection uses the captured strong observation
  const returnRun = createReadCountingInput([obsStrong, obsLow]);
  const returned = readWarningConfirmationResponse(
    {
      action: [RETURN_TO_SELECTION_ACTION],
      proposalId: [expectedStrong.proposalId],
      proposalToken: [expectedStrong.proposalToken],
    },
    returnRun.input,
  );
  assert.equal(returned.status, "return-to-selection");
  assertSingleObservationReads(returnRun.counts, 2);
  assertViewMatchesObservation(
    returned,
    expectedStrong,
    "Returned to item selection.",
  );

  // Confirming a valid proposal below 75 redisplays confirmation-not-required from that same observation
  const notReqRun = createReadCountingInput([obsLow, obsStrong]);
  const notReq = readWarningConfirmationResponse(
    {
      action: [CONFIRM_LOAD_WARNING_ACTION],
      proposalId: [expectedLow.proposalId],
      proposalToken: [expectedLow.proposalToken],
    },
    notReqRun.input,
  );
  assert.equal(notReq.status, "redisplay");
  assert.equal(notReq.reason, "confirmation-not-required");
  assertSingleObservationReads(notReqRun.counts, 2);
  assertViewMatchesObservation(notReq, expectedLow, notReq.message);

  // Reordered identical items keep the same proposal token and confirm once
  const obsReordered = {
    proposal: proposal("prop-resp", [
      baseItems("1.0.0")[1],
      baseItems("1.0.0")[0],
    ]),
    score: scoreAt(74.96),
    options: { estimate: false, personPresent: true },
  };
  const expectedReordered = createWarningConfirmationReview(obsReordered);
  assert.equal(expectedReordered.proposalToken, expectedStrong.proposalToken);
  const confirmRun = createReadCountingInput([obsReordered, obsLow]);
  const confirmed = readWarningConfirmationResponse(
    {
      action: [CONFIRM_LOAD_WARNING_ACTION],
      proposalId: [expectedStrong.proposalId],
      proposalToken: [expectedStrong.proposalToken],
    },
    confirmRun.input,
  );
  assert.equal(confirmed.status, "confirmed");
  assertSingleObservationReads(confirmRun.counts, 2);
  assertViewMatchesObservation(
    confirmed,
    expectedReordered,
    "Confirmation recorded for this review step only. No items were loaded.",
  );
});

test("changed item version redisplays stale proposal with updated version from one observation", () => {
  const obsV1 = {
    proposal: proposal("prop-version", baseItems("1.0.0")),
    score: scoreAt(74.96),
    options: { estimate: false, personPresent: true },
  };
  const obsV2 = {
    proposal: proposal("prop-version", baseItems("2.1.0")),
    score: scoreAt(74.96),
    options: { estimate: false, personPresent: true },
  };
  const obsV3 = {
    proposal: proposal("prop-version", baseItems("3.0.0")),
    score: scoreAt(24.94),
    options: { estimate: true, personPresent: false },
  };

  const reviewV1 = createWarningConfirmationReview(obsV1);
  const reviewV2 = createWarningConfirmationReview(obsV2);

  const run = createReadCountingInput([obsV2, obsV3]);
  const result = readWarningConfirmationResponse(
    {
      action: [CONFIRM_LOAD_WARNING_ACTION],
      proposalId: [reviewV1.proposalId],
      proposalToken: [reviewV1.proposalToken],
    },
    run.input,
  );
  assert.equal(result.status, "redisplay");
  assert.equal(result.reason, "stale-proposal");
  assertSingleObservationReads(run.counts, 2);
  assertViewMatchesObservation(result, reviewV2, result.message);
  assert.ok(!renderUpdate(result.view).main.includes("3.0.0"));
});

test("person leaving returns waiting with no confirmation controls and reads presence once", () => {
  const obsPresent = {
    proposal: proposal("prop-presence", baseItems("1.0.0")),
    score: scoreAt(74.96),
    options: { estimate: false, personPresent: true },
  };
  const obsAbsent = {
    proposal: proposal("prop-presence", baseItems("1.0.0")),
    score: scoreAt(74.96),
    options: { estimate: false, personPresent: false },
  };

  const reviewPresent = createWarningConfirmationReview(obsPresent);
  const reviewAbsent = createWarningConfirmationReview(obsAbsent);

  const leaveRun = createReadCountingInput([obsAbsent, obsPresent]);
  const left = readWarningConfirmationResponse(
    {
      action: [CONFIRM_LOAD_WARNING_ACTION],
      proposalId: [reviewPresent.proposalId],
      proposalToken: [reviewPresent.proposalToken],
    },
    leaveRun.input,
  );
  assert.equal(left.status, "waiting");
  assert.equal(left.reason, "person-absent");
  assertSingleObservationReads(leaveRun.counts, 2);
  assertViewMatchesObservation(left, reviewAbsent, null);
  assert.doesNotMatch(renderUpdate(left.view).main, /confirm-load-warning/);
});

test("rejects sparse proposed item lists with a TypeError", () => {
  const trailingHole = [];
  trailingHole.length = 2;
  trailingHole[0] = { id: "tool-a", kind: "tool", name: "Alpha" };

  assert.throws(
    () =>
      createWarningConfirmationReview({
        proposal: proposal("prop-sparse-trailing", trailingHole),
        score: scoreAt(24.94),
        options: { estimate: false, personPresent: true },
      }),
    { name: "TypeError", message: /proposal\.items\[1\]/ },
  );

  // eslint-disable-next-line no-sparse-arrays
  const leadingHole = [, { id: "skill-b", kind: "skill", name: "Beta" }];
  assert.throws(
    () =>
      readWarningConfirmationResponse(
        {},
        {
          proposal: proposal("prop-sparse-leading", leadingHole),
          score: scoreAt(74.96),
          options: { estimate: false, personPresent: true },
        },
      ),
    { name: "TypeError", message: /proposal\.items\[0\]/ },
  );
});
