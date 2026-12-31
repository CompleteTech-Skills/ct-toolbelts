import assert from "node:assert/strict";
import test from "node:test";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { previewUncertainWarningStep } from "../packages/picker/src/warning-uncertain-step-preview.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

const defaultOptions = { estimate: false, personPresent: true };

function preview(input) {
  const before = structuredClone(input);
  const result = previewUncertainWarningStep(input);
  assert.deepEqual(input, before);

  const html = renderNodes([result.section]);
  assert.match(html, /^<section aria-label=/);
  // Informational only: never render interactive controls or links.
  assert.doesNotMatch(html, /<(?:form|button|input|select|a)\b/);
  assert.doesNotMatch(html, /\bstyle=/);

  const update = renderUpdate(result.view);
  assert.equal(update.title, result.view.title);
  assert.equal(update.announcement, result.view.announcement);
  assert.ok(
    typeof update.announcement === "string" && update.announcement.length > 0,
  );

  const page = renderPage(result.view);
  assert.match(page, /aria-live="polite"/);

  return { ...result, html, update, page };
}

function assertExplanation(result, expected) {
  assert.equal(result.explanation, expected);
  assert.ok(
    result.html.includes(`<strong>${renderNodes([expected])}</strong>`),
  );
  assert.ok(result.update.announcement.startsWith(`${expected} `));
}

test("equal rounded levels across all steps report agreement without claiming a difference", () => {
  // With totalContext = 100_000 and multiplier = 5:
  // score = (count + tokens / 200) / 2
  // Uncertain tool of 20 tokens adds 0.55 when retained.
  // Step 0: none = 0 (Good), all = 0.6 -> 0.6 (Good)
  // Step 1: loaded tool 4_000 -> none = (1 + 20)/2 = 10.5 (Good), all = (2 + 20.1)/2 = 11.1 (Good)
  const result = preview({
    initial: {
      items: [tool(20, { loaded: false })],
      totalContext: 100_000,
      uncertainItemIndexes: [0],
    },
    groups: [
      { name: "Search", items: [tool(4_000)] },
      { name: "Notes", items: [tool(200)] },
    ],
    options: defaultOptions,
  });

  assert.equal(result.status, "agrees");
  assert.equal(result.firstDisagreementStep, null);
  assert.equal(result.firstDisagreement, null);
  assert.equal(result.hasUnknownContext, false);
  assert.equal(result.convergedLater, false);
  assert.equal(result.uncertainItemCount, 1);
  assert.equal(result.uncertainTokens, 20);

  assert.equal(result.initial.noneRetained.level, "good");
  assert.equal(result.initial.allRetained.level, "good");
  assert.equal(result.final.noneRetained.level, "good");
  assert.equal(result.final.allRetained.level, "good");

  assert.match(result.html, /No warning level difference/);
  assert.match(result.html, /1 previously unloaded tool/);
  assert.match(result.html, /20 tokens/);
  assert.match(result.html, /\+ Good/);
  assert.match(result.html, /informational only/i);
  assert.match(result.view.announcement, /No warning level difference/);
  assert.match(result.view.announcement, /\+ Good/);
  assert.doesNotMatch(result.html, /already present before the proposal/i);
  assert.doesNotMatch(result.html, /introduced at step/i);
});

test("equal rounded levels near 25 agree when both round to the same displayed score", () => {
  // With totalContext = 100_000:
  // Step 0: 1 loaded tool of 9_780 -> (1 + 48.9)/2 = 24.95 -> 25 (Warning)
  // Uncertain 0-token tool? No, adding an item adds 0.5.
  // Use a hidden uncertain tool (definitionInContext: false): neither count nor tokens change.
  const result = preview({
    initial: {
      items: [
        tool(9_780),
        tool(5_000, { loaded: false, definitionInContext: false }),
      ],
      totalContext: 100_000,
      uncertainItemIndexes: [1],
    },
    groups: [{ name: "Follow-up", items: [tool(200)] }],
    options: defaultOptions,
  });

  assert.equal(result.status, "agrees");
  assert.equal(result.firstDisagreementStep, null);
  assert.equal(result.initial.noneRetained.score, "25");
  assert.equal(result.initial.allRetained.score, "25");
  assert.equal(result.initial.noneRetained.level, "warning");
  assert.equal(result.initial.allRetained.level, "warning");
  assert.match(result.html, /! Warning/);
  assert.match(result.html, /25/);
  assert.match(result.html, /definition is not in context/i);
});

test("a hidden tool definition contributes no potentially retained tokens", () => {
  const result = preview({
    initial: {
      items: [tool(5_000, { loaded: false, definitionInContext: false })],
      totalContext: 100_000,
      uncertainItemIndexes: [0],
    },
    groups: [],
    options: defaultOptions,
  });

  assert.equal(result.initial.noneRetained.score, "0");
  assert.equal(result.initial.allRetained.score, "0");
  assert.equal(result.uncertainItemCount, 1);
  assert.equal(result.uncertainTokens, 0);
  for (const text of [result.html, result.update.announcement]) {
    assert.match(
      text,
      /1 previously unloaded tool definition is not in context/,
    );
    assert.doesNotMatch(text, /5,000|may remain/);
  }
});

test("mixed selections separate hidden definitions from retained tokens and measured residents", () => {
  const result = preview({
    initial: {
      items: [
        { kind: "tool", tokens: 1_000, loaded: true, resident: true },
        tool(5_000, { loaded: false, definitionInContext: false }),
        skill(500, { loaded: false }),
        tool(200, { loaded: false, definitionInContext: false }),
      ],
      freeContext: 99_000,
      uncertainItemIndexes: [1, 2, 3],
    },
    groups: [
      {
        name: "New tool",
        items: [{ kind: "tool", tokens: 800, loaded: true }],
      },
    ],
    options: defaultOptions,
  });

  assert.equal(result.initial.noneRetained.score, "3");
  assert.equal(result.initial.allRetained.score, "4.8");
  assert.equal(result.final.noneRetained.score, "5.5");
  assert.equal(result.final.allRetained.score, "7.3");
  assert.equal(result.uncertainItemCount, 3);
  assert.equal(result.uncertainTokens, 500);
  for (const text of [result.html, result.update.announcement]) {
    assert.ok(
      text.includes(
        "1 previously unloaded skill (500 tokens) may remain in context.",
      ),
    );
    assert.match(
      text,
      /2 previously unloaded tool definitions are not in context/,
    );
  }
});

test("difference already present before the proposal is distinguished from later steps", () => {
  // Step 0: 49 loaded 0-token tools + 1 uncertain 0-token tool -> 24.5 (Good) vs 25 (Warning)
  const result = preview({
    initial: {
      items: [
        ...Array.from({ length: 49 }, () => tool(0)),
        tool(0, { loaded: false }),
      ],
      totalContext: 10_000,
      uncertainItemIndexes: [49],
    },
    groups: [
      { name: "Extra tool", items: [tool(0)] },
      {
        name: "Big batch",
        items: Array.from({ length: 100 }, () => tool(200)),
      },
    ],
    options: defaultOptions,
  });

  assert.equal(result.status, "already-differs");
  assert.equal(result.firstDisagreementStep, 0);
  assert.equal(result.convergedLater, true);
  assert.equal(result.firstDisagreement.step, 0);
  assert.equal(result.firstDisagreement.name, null);
  assert.equal(result.firstDisagreement.noneRetained.score, "24.5");
  assert.equal(result.firstDisagreement.noneRetained.level, "good");
  assert.equal(result.firstDisagreement.allRetained.score, "25");
  assert.equal(result.firstDisagreement.allRetained.level, "warning");

  assert.equal(result.final.noneRetained.level, "strong-warning");
  assert.equal(result.final.allRetained.level, "strong-warning");

  assert.match(result.html, /already present before the proposal/i);
  assert.match(result.html, /24\.5/);
  assert.match(result.html, /\+ Good/);
  assert.match(result.html, /25/);
  assert.match(result.html, /! Warning/);
  assertExplanation(
    result,
    "The warning level difference is already present before the proposal (step 0). The warning levels converge at step 1 (Warning).",
  );
  assert.match(
    result.view.announcement,
    /already present before the proposal/i,
  );
  assert.match(result.view.announcement, /24\.5/);
  assert.match(result.view.announcement, /25/);
  assert.match(result.view.announcement, /converge/i);
});

test("difference introduced at a later step splits across 75 with nobody present", () => {
  // totalContext = 100_000, multiplier = 5 => score = (count + tokens / 200) / 2
  // Uncertain tool: 0 tokens (adds 0.5 when retained)
  // Step 0: 0 vs 0.5 (both Good)
  // Step 1: 1 loaded tool of 29_580 tokens:
  //   none = (1 + 147.9) / 2 = 74.45 -> 74.5 (Slow down)
  //   all  = (2 + 147.9) / 2 = 74.95 -> 75   (Strong warning)
  // personPresent = false => confirm is "waiting" on allRetained only.
  const result = preview({
    initial: {
      items: [tool(0, { loaded: false })],
      totalContext: 100_000,
      uncertainItemIndexes: [0],
    },
    groups: [
      { name: "Charts & <maps>", items: [tool(29_580)] },
      { name: "Final check", items: [tool(400)] },
    ],
    options: { estimate: false, personPresent: false },
  });

  assert.equal(result.status, "differs-at-step");
  assert.equal(result.firstDisagreementStep, 1);
  assert.equal(result.convergedLater, true);
  assert.equal(result.firstDisagreement.step, 1);
  assert.equal(result.firstDisagreement.name, "Charts & <maps>");

  assert.equal(result.firstDisagreement.noneRetained.score, "74.5");
  assert.equal(result.firstDisagreement.noneRetained.level, "slow-down");
  assert.equal(result.firstDisagreement.noneRetained.confirm, "none");

  assert.equal(result.firstDisagreement.allRetained.score, "75");
  assert.equal(result.firstDisagreement.allRetained.level, "strong-warning");
  assert.equal(result.firstDisagreement.allRetained.confirm, "waiting");

  assert.match(result.html, /introduced at step 1/i);
  assert.match(result.html, /Charts &amp; &lt;maps&gt;/);
  assert.match(result.html, /74\.5/);
  assert.match(result.html, /&gt; Slow down/);
  assert.match(result.html, /75/);
  assert.match(result.html, /!! Strong warning/);
  assert.match(result.html, /Waiting for a person to confirm/i);
  assert.equal(result.final.noneRetained.score, "76");
  assert.equal(result.final.allRetained.score, "76.5");
  assertExplanation(
    result,
    "First different warning introduced at step 1 (Charts & <maps>). The warning levels converge at step 2 (Strong warning).",
  );
  assert.doesNotMatch(result.html, /Confirm with a click/i);
  assert.doesNotMatch(result.html, /74\.95/);

  assert.match(result.view.announcement, /step 1/i);
  assert.match(result.view.announcement, /74\.5/);
  assert.match(result.view.announcement, /75/);
  assert.match(result.view.announcement, /Waiting for a person to confirm/i);
});

test("agreement before the first difference does not count as convergence", () => {
  const initial = {
    items: [tool(0, { loaded: false })],
    totalContext: 100_000,
    uncertainItemIndexes: [0],
  };
  const groups = [
    { name: "Small addition", items: [tool(200)] },
    { name: "Search", items: [tool(9_180)] },
  ];
  const split = preview({ initial, groups, options: defaultOptions });
  assert.equal(split.firstDisagreementStep, 2);
  assert.equal(split.convergedLater, false);
  assertExplanation(
    split,
    "First different warning introduced at step 2 (Search).",
  );

  const agreement = preview({
    initial,
    groups: [...groups, { name: "Notes", items: [tool(200)] }],
    options: defaultOptions,
  });
  assert.equal(agreement.convergedLater, true);
  assertExplanation(
    agreement,
    "First different warning introduced at step 2 (Search). The warning levels converge at step 3 (Warning).",
  );
});

test("the first agreement after a split survives a later split", () => {
  const initial = {
    items: [tool(9_580), tool(0, { loaded: false })],
    totalContext: 100_000,
    uncertainItemIndexes: [1],
  };
  const groups = [{ name: "Small addition", items: [tool(200)] }];
  const agreement = preview({ initial, groups, options: defaultOptions });
  const split = preview({
    initial,
    groups: [...groups, { name: "Large addition", items: [tool(9_400)] }],
    options: defaultOptions,
  });

  assert.equal(agreement.final.noneRetained.score, "25.5");
  assert.equal(agreement.final.allRetained.score, "26");
  assert.equal(split.final.noneRetained.score, "49.5");
  assert.equal(split.final.allRetained.score, "50");
  assert.equal(split.firstDisagreementStep, 0);
  assert.equal(split.convergedLater, true);
  const explanation =
    "The warning level difference is already present before the proposal (step 0). The warning levels converge at step 1 (Warning).";
  assertExplanation(agreement, explanation);
  assertExplanation(
    split,
    `${explanation} The final warning levels differ again at step 2.`,
  );
  assert.match(
    split.update.announcement,
    /Scores at step 0[.] If none remain: 24[.]5/,
  );
});

for (const [name, context, reason] of [
  ["missing", {}, /context size is not known/i],
  ["zero", { freeContext: 0 }, /No context space remains/i],
]) {
  test(`${name} capacity prevents comparison and preserves the score note`, () => {
    const result = preview({
      initial: {
        items: [skill(500, { loaded: false })],
        uncertainItemIndexes: [0],
        ...context,
      },
      groups: [{ name: "Extra", items: [tool(1_000)] }],
      options: defaultOptions,
    });

    assert.equal(result.status, "unknown-context");
    assert.equal(result.firstDisagreementStep, null);
    assert.equal(result.hasUnknownContext, true);
    assert.equal(result.convergedLater, false);
    assert.equal(result.initial.noneRetained.level, null);
    assert.equal(result.initial.allRetained.level, null);
    assert.equal(result.initial.noneRetained.score, "unknown");
    assert.equal(result.initial.allRetained.score, "unknown");

    assert.match(result.html, /\? Unknown/);
    assertExplanation(
      result,
      "Warning levels cannot be compared across the proposed load.",
    );
    for (const text of [result.html, result.update.announcement]) {
      assert.match(text, reason);
      if (context.freeContext === 0) {
        assert.doesNotMatch(
          text,
          /capacity is unknown|context size is not known/i,
        );
      }
    }
    assert.doesNotMatch(result.html, /No warning level difference/i);
    assert.doesNotMatch(result.html, /introduced at step/i);
    assert.doesNotMatch(result.html, /already present before the proposal/i);
    assert.match(result.view.announcement, /\? Unknown/);
  });
}

test("estimated usage notes are preserved for both outcomes", () => {
  const result = preview({
    initial: {
      items: [skill(1_200, { loaded: false }), tool(800, { loaded: false })],
      totalContext: 100_000,
      uncertainItemIndexes: [0, 1],
    },
    groups: [{ name: "Review", items: [tool(8_000)] }],
    options: {
      estimate: true,
      personPresent: true,
      usageBasis: "estimated",
      contextBasis: "user-setting",
    },
  });

  assert.equal(result.uncertainItemCount, 2);
  assert.equal(result.uncertainTokens, 2_000);
  assert.match(result.html, /1 skill and 1 tool/);
  assert.match(result.html, /2,000 tokens/);
  assert.match(
    result.html,
    /item sizes are estimated and context size uses your setting/,
  );
  assert.match(
    result.view.announcement,
    /item sizes are estimated and context size uses your setting/,
  );
});

test("rejects invalid group names and invalid uncertain selections without mutating inputs", () => {
  const initial = {
    items: [tool(100, { loaded: false }), tool(200, { loaded: true })],
    totalContext: 10_000,
    uncertainItemIndexes: [0],
  };
  const groups = [{ name: "   ", items: [tool(50)] }];
  const initialSnapshot = structuredClone(initial);
  const groupsSnapshot = structuredClone(groups);

  assert.throws(
    () =>
      previewUncertainWarningStep({
        initial,
        groups,
        options: defaultOptions,
      }),
    TypeError,
  );

  assert.throws(
    () =>
      previewUncertainWarningStep({
        initial: { ...initial, uncertainItemIndexes: [1] },
        groups: [{ name: "Valid", items: [tool(50)] }],
        options: defaultOptions,
      }),
    RangeError,
  );

  assert.deepEqual(initial, initialSnapshot);
  assert.deepEqual(groups, groupsSnapshot);
});

test("empty proposal and no uncertain items produce readable informational output", () => {
  const result = preview({
    initial: { items: [], totalContext: 50_000 },
    groups: [],
    options: defaultOptions,
  });

  assert.equal(result.status, "agrees");
  assert.equal(result.firstDisagreementStep, null);
  assert.equal(result.uncertainItemCount, 0);
  assert.equal(result.uncertainTokens, 0);
  assert.equal(result.steps.length, 0);
  assert.match(
    result.html,
    /No previously unloaded items are marked uncertain/,
  );
  assert.match(result.html, /No warning level difference/);
  assert.match(result.html, /informational only/i);
});
