import test from "node:test";
import assert from "node:assert/strict";
import { createApprovalChoiceTerminalHelp } from "../packages/adapters/pi/src/approval-choice-terminal-examples.ts";
import { buildApprovalChoiceExamples } from "../packages/picker/src/approval-choice-examples.ts";

const KEY = {
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
  home: "\x1b[H",
  end: "\x1b[F",
  tab: "\t",
  shiftTab: "\x1b[Z",
  enter: "\r",
  esc: "\x1b",
};

function skillTarget(overrides = {}) {
  return {
    scope: "skill",
    subjectId: "skill:site-check",
    subjectName: "Site check",
    approvedVersion: "1.0.0",
    nextVersion: "1.1.0",
    ...overrides,
  };
}

function beltTarget(overrides = {}) {
  return {
    scope: "belt",
    subjectId: "belt:web-qa",
    subjectName: "Web QA belt",
    approvedVersion: "2.0.0",
    nextVersion: "2.1.0",
    siblingItemId: "skill:link-audit",
    siblingItemName: "link-audit",
    ...overrides,
  };
}

test("single skill offers only two choices and no new-item scenario", () => {
  const target = skillTarget();
  const shared = buildApprovalChoiceExamples(target);
  const events = [];
  const help = createApprovalChoiceTerminalHelp(target, (event) => {
    events.push(event);
  });

  const state = help.state();
  assert.equal(state.readOnly, true);
  assert.equal(state.submitted, false);
  assert.equal(state.preselectedSetting, null);
  assert.equal(state.scope, "skill");
  assert.equal(state.choicesCount, 2);
  assert.equal(state.scenariosCount, 2);
  assert.equal(state.focusedChoiceSetting, "one-time");
  assert.equal(state.focusedScenario, "same-version");
  assert.equal(state.returned, false);
  assert.deepEqual(help.examples(), shared);

  const rendered = help.render(120).join("\n");
  assert.match(rendered, /Approval choices help \(read-only\): Site check/);
  assert.match(rendered, /Choices \(2\) \[focus\]/);
  assert.match(rendered, /One time:/);
  assert.match(rendered, /One time plus updates:/);
  assert.doesNotMatch(rendered, /> Never ask:/);
  assert.doesNotMatch(rendered, /New item from this skill/);
  assert.ok(rendered.includes(shared.downloadNote));
  assert.ok(rendered.includes(shared.failedCheck.summary));
  assert.deepEqual(events, []);

  // Clamped at the second choice; never reaches never-ask.
  help.handleInput(KEY.down);
  help.handleInput(KEY.down);
  help.handleInput(KEY.down);
  assert.equal(help.state().focusedChoiceSetting, "one-time-plus-updates");

  // Clamped at update scenario for a single skill.
  help.handleInput(KEY.right);
  help.handleInput(KEY.right);
  assert.equal(help.state().focusedScenario, "update");
  assert.deepEqual(events, []);
});

test("belt offers three choices with repeat, update, and new-item examples and explicit never-ask download consequence", () => {
  const target = beltTarget();
  const shared = buildApprovalChoiceExamples(target);
  const events = [];
  const help = createApprovalChoiceTerminalHelp(target, (event) => {
    events.push(event);
  });

  // Never ask is never preselected on open.
  assert.equal(help.state().preselectedSetting, null);
  assert.equal(help.state().focusedChoiceSetting, "one-time");
  assert.equal(help.state().choicesCount, 3);
  assert.equal(help.state().scenariosCount, 3);

  const initialText = help.render(120).join(" ");
  assert.match(initialText, /Choices \(3\) \[focus\]/);
  assert.match(
    initialText,
    /Never ask:.*downloads and loads new items from this belt/i,
  );
  assert.ok(initialText.includes(shared.downloadNote));

  // Move to Never ask using Down twice.
  help.handleInput(KEY.down);
  assert.equal(help.state().focusedChoiceSetting, "one-time-plus-updates");
  help.handleInput(KEY.down);
  assert.equal(help.state().focusedChoiceSetting, "never-ask");

  // Switch to scenarios section and visit repeat, update, and new item.
  help.handleInput(KEY.tab);
  assert.equal(help.state().focusedSection, "scenarios");
  assert.equal(help.state().focusedScenario, "same-version");

  help.handleInput(KEY.down);
  assert.equal(help.state().focusedScenario, "update");

  help.handleInput(KEY.down);
  assert.equal(help.state().focusedScenario, "new-sibling");

  const neverAskNewItem = help.render(120).join(" ");
  assert.match(neverAskNewItem, /Examples for Never ask \(3\) \[focus\]/);
  assert.match(
    neverAskNewItem,
    /Download: downloads link-audit without asking again\./,
  );
  assert.match(
    neverAskNewItem,
    /Load: loads link-audit without asking again\./,
  );
  assert.match(neverAskNewItem, /Why:/);

  // Also works with Left/Right, Home/End, Shift+Tab, and vim keys.
  help.handleInput(KEY.home);
  assert.equal(help.state().focusedScenario, "same-version");
  help.handleInput(KEY.end);
  assert.equal(help.state().focusedScenario, "new-sibling");
  help.handleInput(KEY.left);
  assert.equal(help.state().focusedScenario, "update");
  help.handleInput(KEY.shiftTab);
  assert.equal(help.state().focusedSection, "choices");
  help.handleInput("k");
  assert.equal(help.state().focusedChoiceSetting, "one-time-plus-updates");
  help.handleInput("j");
  assert.equal(help.state().focusedChoiceSetting, "never-ask");

  // Space, digits, and letters do not select or submit an answer.
  help.handleInput(" ");
  help.handleInput("1");
  help.handleInput("2");
  help.handleInput("3");
  help.handleInput("y");
  help.handleInput("n");
  assert.equal(help.state().submitted, false);
  assert.equal(help.state().preselectedSetting, null);
  assert.equal(help.returned(), false);
  assert.deepEqual(events, []);
});

test("broad scopes (provider, source, organization) all reuse shared examples with explicit download wording", () => {
  for (const scope of ["provider", "source", "organization"]) {
    const target = {
      scope,
      subjectId: `${scope}:example`,
      subjectName: `Example ${scope}`,
    };
    const shared = buildApprovalChoiceExamples(target);
    const help = createApprovalChoiceTerminalHelp(target);
    assert.equal(help.state().choicesCount, 3);
    assert.equal(help.state().scenariosCount, 3);
    assert.equal(help.state().focusedChoiceSetting, "one-time");
    assert.deepEqual(help.examples(), shared);

    const rendered = help.render(120).join(" ");
    assert.match(
      rendered,
      new RegExp(`downloads and loads new items from this ${scope}`, "i"),
    );
    assert.ok(rendered.includes(shared.downloadNote));
  }
});

test("changing target while reading rebuilds examples, resets focus away from never-ask, and ignores invalid updates", () => {
  const initial = beltTarget();
  const help = createApprovalChoiceTerminalHelp(initial);

  // Move to Never ask + new-sibling scenario on the belt.
  help.handleInput(KEY.down);
  help.handleInput(KEY.down);
  help.handleInput(KEY.tab);
  help.handleInput(KEY.down);
  help.handleInput(KEY.down);
  assert.equal(help.state().focusedChoiceSetting, "never-ask");
  assert.equal(help.state().focusedScenario, "new-sibling");

  // Invalid target update throws and leaves the previous target intact.
  assert.throws(
    () =>
      help.setTarget({ scope: "unknown", subjectId: "x", subjectName: "X" }),
    TypeError,
  );
  assert.equal(help.state().scope, "belt");
  assert.equal(help.state().subjectId, "belt:web-qa");
  assert.equal(help.state().focusedChoiceSetting, "never-ask");
  assert.equal(help.state().focusedScenario, "new-sibling");

  // Mutating caller object does not alter snapshot.
  const next = skillTarget({
    subjectId: "skill:lint-check",
    subjectName: "Lint check",
  });
  help.setTarget(next);
  next.subjectName = "Mutated caller name";

  assert.equal(help.state().scope, "skill");
  assert.equal(help.state().subjectId, "skill:lint-check");
  assert.equal(help.state().subjectName, "Lint check");
  assert.equal(help.state().choicesCount, 2);
  assert.equal(help.state().scenariosCount, 2);
  assert.equal(help.state().focusedSection, "choices");
  assert.equal(help.state().focusedChoiceSetting, "one-time");
  assert.equal(help.state().focusedScenario, "same-version");
  assert.equal(help.state().preselectedSetting, null);
  assert.equal(help.state().submitted, false);
  assert.equal(help.returned(), false);

  const rendered = help.render(120).join("\n");
  assert.match(rendered, /Lint check/);
  assert.doesNotMatch(rendered, /Mutated caller name/);
  assert.doesNotMatch(rendered, /Web QA belt/);
});

test("wraps long descriptions and strips control/ANSI characters cleanly across narrow widths", () => {
  const longName =
    "Extraordinarily Long Belt Name With Detailed Context For Verification\x1b[31m\u202e";
  const longSibling =
    "very-long-sibling-skill-name-without-spaces-abcdefghijklmnopqrstuvwxyz-0123456789";
  const help = createApprovalChoiceTerminalHelp(
    beltTarget({
      subjectName: longName,
      siblingItemName: longSibling,
    }),
  );

  for (const width of [20, 32, 48]) {
    const lines = help.render(width);
    assert.ok(lines.length > 10);
    for (const line of lines) {
      assert.ok(
        line.length <= width,
        `expected line length <= ${width}, got ${line.length}: ${JSON.stringify(line)}`,
      );
      assert.doesNotMatch(line, /\x1b|\u202e/);
    }
  }

  // Degenerate width clamps safely to 1 without throwing.
  const narrow = help.render(0);
  assert.ok(narrow.length > 0);
  assert.ok(narrow.every((line) => line.length <= 1));
});

test("returning to the originating question emits return once and never submits an answer", () => {
  for (const key of [KEY.esc, "q", "Q", KEY.enter, "\n"]) {
    const events = [];
    const help = createApprovalChoiceTerminalHelp(beltTarget(), (event) => {
      events.push(event);
    });

    // Even when focused on never-ask, returning must not submit never-ask.
    help.handleInput(KEY.down);
    help.handleInput(KEY.down);
    assert.equal(help.state().focusedChoiceSetting, "never-ask");

    help.handleInput(key);
    help.handleInput(key);

    assert.equal(help.returned(), true);
    assert.equal(help.state().submitted, false);
    assert.equal(help.state().preselectedSetting, null);
    assert.deepEqual(events, [
      {
        type: "return",
        target: {
          scope: "belt",
          subjectId: "belt:web-qa",
          subjectName: "Web QA belt",
        },
      },
    ]);
    assert.equal("setting" in events[0], false);
    assert.equal("answer" in events[0], false);

    // Changing target resets returned state so help can be opened again.
    help.setTarget(skillTarget());
    assert.equal(help.returned(), false);
  }
});

test("rejects invalid initial targets using the shared example builder contract", () => {
  for (const bad of [
    null,
    undefined,
    [],
    "belt",
    skillTarget({ subjectId: "   " }),
    skillTarget({ itemId: "skill:other" }),
    beltTarget({ approvedVersion: "1.0.0", nextVersion: "1.0.0" }),
  ]) {
    assert.throws(() => createApprovalChoiceTerminalHelp(bad), TypeError);
  }
});
