import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { createWarningKeyboardReview } from "../packages/adapters/pi/src/warning-keyboard-review.ts";

const items = [
  { id: "tool-a", kind: "tool", name: "Alpha", version: "1.0.0" },
  { id: "skill-b", kind: "skill", name: "Beta", version: "2.1.0" },
];

function input(
  raw,
  options = { estimate: false, personPresent: true },
  proposed = items,
) {
  return {
    proposal: { proposalId: "proposal-1", items: proposed },
    score: calculateLoadScore({
      items: [{ kind: "tool", tokens: 12_400, loaded: true }],
      totalContext: 100_000,
      multiplier: (raw * 2 - 1) / 12.4,
    }),
    options,
  };
}

function enterActions(screen) {
  screen.handleInput("\t");
  screen.handleInput("\t");
}

test("shows the shared exact score, level, wording, estimate, and proposed items at half-up boundaries", () => {
  const cases = [
    [24.94, "24.9", "Good", null],
    [24.96, "25", "Warning", "Results may suffer with this much loaded."],
    [49.94, "49.9", "Warning", "Results may suffer with this much loaded."],
    [
      49.96,
      "50",
      "Slow down",
      "Hey bro, slow down. This may not perform as well as you think.",
    ],
    [
      74.94,
      "74.9",
      "Slow down",
      "Hey bro, slow down. This may not perform as well as you think.",
    ],
    [
      74.96,
      "75",
      "Strong warning",
      "Hey bro, slow down. This may not perform as well as you think.",
    ],
  ];
  for (const [raw, score, level, wording] of cases) {
    const screen = createWarningKeyboardReview(input(raw));
    const rendered = screen.render(120).join("\n");
    assert.match(rendered, new RegExp(`Score: ${score}(?:\\n|$)`));
    assert.match(rendered, new RegExp(`Level: .*${level}`));
    if (wording) assert.ok(rendered.includes(wording));
    assert.ok(rendered.includes("Tool: Alpha 1.0.0 (tool-a)"));
    assert.ok(rendered.includes("Skill: Beta 2.1.0 (skill-b)"));
  }

  const estimated = createWarningKeyboardReview(
    input(74.96, {
      estimate: true,
      personPresent: true,
      usageBasis: "estimated",
      contextBasis: "user-setting",
    }),
  );
  assert.ok(
    estimated
      .render(120)
      .join("\n")
      .includes(
        "Estimate: item sizes are estimated and context size uses your setting.",
      ),
  );
});

test("requires the extra explicit keyboard confirmation and routes the response through the shared reader", () => {
  const screen = createWarningKeyboardReview(input(74.96));
  const before = screen.render(120).join("\n");
  assert.ok(before.includes("Confirm proposed load"));
  enterActions(screen);
  screen.handleInput("\r");
  assert.equal(screen.response(), null);
  assert.ok(
    screen
      .render(120)
      .join("\n")
      .includes("Enter to confirm, Escape to cancel"),
  );
  screen.handleInput("\r");
  assert.equal(screen.response()?.status, "confirmed");
});

test("returns to selection and never treats a score acknowledgment as item approval", () => {
  const screen = createWarningKeyboardReview(input(74.96));
  enterActions(screen);
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  assert.equal(screen.response()?.status, "return-to-selection");
  assert.equal("mayLoad" in screen.response(), false);
  assert.equal("loaded" in screen.response(), false);
});

test("waits without a person and shows no confirmation action", () => {
  const screen = createWarningKeyboardReview(
    input(74.96, {
      estimate: false,
      personPresent: false,
    }),
  );
  const rendered = screen.render(120).join("\n");
  assert.match(rendered, /Waiting for a person to be present/);
  assert.doesNotMatch(rendered, /Confirm proposed load/);
  assert.equal(screen.response(), null);
});

test("refreshes a changed item proposal and cancels a dismissed extra confirmation step", () => {
  const first = input(74.96);
  const screen = createWarningKeyboardReview(first);
  enterActions(screen);
  screen.handleInput("\r");
  screen.update(
    input(74.96, first.options, [
      items[0],
      { id: "skill-c", kind: "skill", name: "Gamma", version: "3.0.0" },
    ]),
  );
  assert.equal(screen.response(), null);
  const replacement = screen.render(120).join("\n");
  assert.ok(replacement.includes("Skill: Gamma 3.0.0 (skill-c)"));
  assert.ok(!replacement.includes("Skill: Beta"));

  enterActions(screen);
  screen.handleInput("\r");
  screen.handleInput("\x1b");
  assert.equal(screen.response(), null);
  assert.doesNotMatch(
    screen.render(120).join("\n"),
    /Enter to confirm, Escape to cancel/,
  );
});
