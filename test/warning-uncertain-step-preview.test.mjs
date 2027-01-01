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

test("a hidden tool with inherited visibility stays out of both scores and the summary total", () => {
  class HiddenTool {
    kind = "tool";
    loaded = false;
    tokens = 30_000;
    get definitionInContext() {
      return false;
    }
  }

  const result = previewUncertainWarningStep({
    initial: {
      items: [new HiddenTool()],
      totalContext: 100_000,
      uncertainItemIndexes: [0],
    },
    groups: [],
    options: defaultOptions,
  });

  assert.equal(result.initial.noneRetained.score, "0");
  assert.equal(result.initial.allRetained.score, "0");
  assert.equal(result.uncertainTokens, 0);
  const update = renderUpdate(result.view);
  for (const text of [update.main, update.announcement]) {
    assert.match(text, /definition is not in context/);
    assert.doesNotMatch(text, /Strong warning|Confirm with a click/);
  }
});

test("inherited resident fields and hidden additions preserve the fixed measurement", () => {
  const removed = Object.create({
    kind: "skill",
    loaded: false,
    inContext: false,
    resident: true,
    tokens: 2_000,
  });
  Object.defineProperty(removed, "residentTokens", { value: 9_000 });
  const hidden = Object.defineProperty(tool(30_000), "definitionInContext", {
    value: false,
    enumerable: false,
  });
  const result = previewUncertainWarningStep({
    initial: {
      items: [
        { kind: "tool", loaded: true, resident: true, tokens: 1_000 },
        removed,
      ],
      freeContext: 90_000,
      uncertainItemIndexes: [1],
    },
    groups: [
      {
        name: "Additions",
        items: [hidden, { kind: "tool", loaded: true, tokens: 800 }],
      },
    ],
    options: defaultOptions,
  });

  // Capacity includes both measured residents. Only the current 2,000 tokens can remain.
  assert.equal(result.uncertainTokens, 2_000);
  assert.equal(result.initial.noneRetained.score, "3");
  assert.equal(result.initial.allRetained.score, "8.5");
  assert.equal(result.final.noneRetained.score, "5.5");
  assert.equal(result.final.allRetained.score, "11");
});

test("selection and item getters supply one snapshot for all scores and the summary", () => {
  let selections = 0;
  let sizes = 0;
  const item = {
    kind: "tool",
    loaded: false,
    get tokens() {
      return ++sizes === 1 ? 400 : 0;
    },
  };
  const result = previewUncertainWarningStep({
    initial: {
      items: [item],
      totalContext: 100_000,
      get uncertainItemIndexes() {
        return ++selections === 1 ? [0] : [];
      },
    },
    groups: [{ name: "New tool", items: [tool(200)] }],
    options: defaultOptions,
  });
  assert.equal(result.initial.allRetained.score, "1.5");
  assert.equal(result.final.allRetained.score, "2.5");
  assert.equal(result.uncertainTokens, 400);
  assert.equal(selections, 1);
  assert.equal(sizes, 1);
});

test("fractional totals distinguish the two sides of the confirmation threshold", () => {
  for (const [second, total, score, confirm] of [
    [295.6999, 295.7999, "74.9", "none"],
    [295.7, 295.8, "75", "click"],
  ]) {
    const result = preview({
      initial: {
        items: [tool(0.1, { loaded: false }), tool(second, { loaded: false })],
        totalContext: 1_000,
        uncertainItemIndexes: [0, 1],
      },
      groups: [],
      options: defaultOptions,
    });
    assert.equal(result.uncertainTokens, total);
    assert.equal(result.initial.allRetained.score, score);
    assert.equal(result.initial.allRetained.confirm, confirm);
    for (const text of [result.update.main, result.update.announcement]) {
      assert.ok(text.includes(`(${total} tokens) may remain in context.`));
      assert.equal(text.includes("Confirm with a click"), confirm === "click");
    }
  }
});

for (const [size, label, score, confirm] of [
  [0.9999999999999999, "just under 29,580", "74.9", "none"],
  [1, "29,580", "75", "click"],
  [1.0000000000000002, "just over 29,580", "75", "click"],
]) {
  test(`both renderings describe ${label} tokens at the confirmation threshold`, () => {
    // All three totals become the same Number. Exactly 29,580 gives 74.95.
    const result = preview({
      initial: {
        items: [
          skill(29_579, { loaded: false }),
          tool(size, { loaded: false }),
        ],
        totalContext: 100_000,
        uncertainItemIndexes: [0, 1],
      },
      groups: [],
      options: defaultOptions,
    });

    assert.equal(result.uncertainTokens, 29_580);
    assert.equal(result.initial.allRetained.score, score);
    assert.equal(result.initial.allRetained.confirm, confirm);
    for (const text of [result.update.main, result.update.announcement]) {
      assert.ok(text.includes(`(${label} tokens) may remain in context.`));
      assert.ok(text.includes(`If all remain: ${score} (`));
      assert.equal(text.includes("Confirm with a click"), confirm === "click");
    }
  });
}

test("only eligible retained sizes affect the qualifier for a single token", () => {
  // The current sizes sum to 1 - 1e-18. Including any measured or hidden
  // tokens would put the sum above the displayed value.
  const result = preview({
    initial: {
      items: [
        { kind: "skill", loaded: true, resident: true, tokens: 200 },
        skill(0.9999999999999999, {
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 300,
        }),
        { kind: "tool", loaded: false, tokens: 9.9e-17 },
        tool(500, { loaded: false, definitionInContext: false }),
      ],
      uncertainItemIndexes: [1, 2, 3],
      freeContext: 99_500,
    },
    groups: [
      {
        name: "Addition",
        items: [{ kind: "tool", loaded: true, tokens: 200 }],
      },
    ],
    options: defaultOptions,
  });

  assert.equal(result.uncertainTokens, 1);
  assert.equal(result.final.noneRetained.score, "2");
  assert.equal(result.final.allRetained.score, "3");
  for (const text of [result.update.main, result.update.announcement]) {
    assert.ok(text.includes("(just under 1 token) may remain in context."));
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

for (const [personPresent, instruction] of [
  [
    false,
    "Waiting for a person to confirm before loading, or request fewer items.",
  ],
  [true, "Confirm with a click before loading."],
]) {
  test(`a later strong warning is announced after the initial difference with personPresent=${personPresent}`, () => {
    const { update } = preview({
      initial: {
        items: [tool(9_580), tool(0, { loaded: false })],
        totalContext: 100_000,
        uncertainItemIndexes: [1],
      },
      groups: [{ name: "Addition", items: [tool(19_800)] }],
      options: { estimate: false, personPresent },
    });
    assert.ok(update.main.includes(`If all remain: ${instruction}`));
    assert.ok(
      update.announcement.endsWith(
        "Scores at step 0. If none remain: 24.5 (+ Good). If all remain: 25 (! Warning). " +
          "Scores at step 1. If none remain: 74.5 (> Slow down). If all remain: 75 (!! Strong warning). " +
          `If all remain: ${instruction}`,
      ),
    );
  });
}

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
  assert.ok(
    result.update.announcement.endsWith(
      "Scores at step 2. If none remain: 76 (!! Strong warning). If all remain: 76.5 (!! Strong warning). " +
        "Waiting for a person to confirm before loading, or request fewer items.",
    ),
  );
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
  assert.doesNotMatch(split.update.announcement, /Scores at step 2/);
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

test("both outcomes and subsequent steps use one reading of each warning option", () => {
  const values = {
    personPresent: false,
    estimate: true,
    usageBasis: "estimated",
    contextBasis: "user-setting",
    usageEstimate: true,
    contextEstimate: true,
  };
  const reads = [];
  const options = {};
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(options, name, {
      get() {
        const repeated = reads.includes(name);
        reads.push(name);
        return name === "personPresent" && repeated ? true : value;
      },
    });
  }
  const result = previewUncertainWarningStep({
    initial: { items: [tool(30_000)], totalContext: 100_000 },
    groups: [{ name: "Extra", items: [tool(200)] }],
    options,
  });

  for (const step of [result.initial, result.final]) {
    assert.equal(step.noneRetained.confirm, "waiting");
    assert.deepEqual(step.allRetained, step.noneRetained);
    assert.match(
      step.noneRetained.note,
      /item sizes are estimated and context size uses your setting/,
    );
  }
  const update = renderUpdate(result.view);
  for (const text of [update.main, update.announcement]) {
    assert.match(text, /Waiting for a person/);
    assert.doesNotMatch(text, /Confirm with a click/);
  }
  assert.deepEqual(reads.sort(), Object.keys(values).sort());
});

test("the validated group name is used for the step and both renderings", () => {
  let reads = 0;
  const result = previewUncertainWarningStep({
    initial: {
      items: [tool(0, { loaded: false })],
      totalContext: 100_000,
      uncertainItemIndexes: [0],
    },
    groups: [
      {
        get name() {
          return ++reads === 1 ? "Search" : "";
        },
        items: [tool(9_580)],
      },
    ],
    options: defaultOptions,
  });
  assert.equal(reads, 1);
  assert.equal(result.firstDisagreement.name, "Search");
  const update = renderUpdate(result.view);
  assert.match(update.main, /First difference at step 1 \(Search\)/);
  assert.match(update.announcement, /introduced at step 1 \(Search\)/);
});

test("a missing item is reported by index without reading the group twice", () => {
  let reads = 0;
  const groups = [];
  Object.defineProperty(groups, 0, {
    get() {
      reads += 1;
      return { name: "Search", items: [tool(100), undefined] };
    },
  });
  assert.throws(
    () =>
      previewUncertainWarningStep({
        initial: { items: [] },
        groups,
        options: defaultOptions,
      }),
    { name: "TypeError", message: "groups[0][1] is missing" },
  );
  assert.equal(reads, 1);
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
