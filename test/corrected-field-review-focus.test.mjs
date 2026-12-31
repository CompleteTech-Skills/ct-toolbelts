import test from "node:test";
import assert from "node:assert/strict";
import {
  CORRECTED_FIELD_REVIEW_FOCUS_ACTION,
  correctedFieldReviewFocusView,
  createCorrectedFieldReviewFocus,
  readCorrectedFieldReviewFocusAction,
  updateCorrectedFieldReviewFocus,
} from "../packages/picker/src/corrected-field-review-focus.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const goodFingerprint = `sha256:${"a".repeat(64)}`;
const badFingerprint = "short";
const goodCommit = "0123456789abcdef0123456789abcdef01234567";
const badCommit = "0123456789abcdef";

function belt(items, name = "focus-review", eol = "\n") {
  return [
    "format_version: 1",
    `name: ${name}`,
    'version: "1.0.0"',
    'description: "A belt for focus review tests."',
    "items:",
    ...items,
    "",
  ].join(eol);
}

function server(name, toolName, fingerprint = goodFingerprint) {
  return [
    "  - kind: tool",
    `    server: ${name}`,
    `    package: npm:@example-org/${name}@1.0.0`,
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: ${fingerprint}`,
  ];
}

function skill(name, commit = goodCommit) {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${commit}`,
  ];
}

function parseForms(view) {
  const html = renderNodes(view.body);
  const forms = [];
  const formPattern = /<form[^>]*>([\s\S]*?)<\/form>/g;
  for (const formMatch of html.matchAll(formPattern)) {
    const inner = formMatch[1];
    const values = {};
    const inputPattern =
      /<input[^>]*type="hidden"[^>]*name="([^"]+)"[^>]*value="([^"]*)"[^>]*>/g;
    for (const inputMatch of inner.matchAll(inputPattern)) {
      const key = inputMatch[1];
      const value = inputMatch[2]
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&");
      values[key] = [...(values[key] ?? []), value];
    }
    const labelMatch = inner.match(/<button[^>]*>([\s\S]*?)<\/button>/);
    forms.push({
      label: labelMatch ? labelMatch[1] : "",
      values,
    });
  }
  return forms;
}

test("follows one of two erroneous tool fields through reordered server and blank lines", () => {
  const initialText = belt([
    ...server("alpha", "bad tool", badFingerprint),
    ...server("beta", "ok_tool", goodFingerprint),
  ]);
  const initial = createCorrectedFieldReviewFocus(initialText, "portable");
  assert.equal(initial.review.result.ok, false);
  assert.equal("belt" in initial.review.result, false);
  assert.equal(initial.review.result.problems.length, 2);

  const initialForms = parseForms(correctedFieldReviewFocusView(initial));
  const fingerprintForm = initialForms.find((form) =>
    form.label.includes("items[0].tools[0].fingerprint"),
  );
  assert.ok(fingerprintForm);
  assert.equal(
    fingerprintForm.values.action[0],
    CORRECTED_FIELD_REVIEW_FOCUS_ACTION,
  );

  const focusedResult = readCorrectedFieldReviewFocusAction(
    fingerprintForm.values,
    initial,
  );
  assert.equal(focusedResult.status, "shown");
  const focused = focusedResult.state;
  assert.equal(focused.focus?.field, "items[0].tools[0].fingerprint");
  const originalLine = focused.focus.line;

  const reorderedText = belt([
    "",
    "",
    ...server("beta", "ok_tool", goodFingerprint),
    "",
    ...server("alpha", "bad tool", badFingerprint),
  ]);
  const afterReorder = updateCorrectedFieldReviewFocus(focused, reorderedText);
  assert.equal(afterReorder.review.result.ok, false);
  assert.equal("belt" in afterReorder.review.result, false);
  assert.equal(afterReorder.notice.kind, "kept");
  assert.equal(afterReorder.focus?.field, "items[1].tools[0].fingerprint");
  assert.ok(afterReorder.focus.line > originalLine);
  assert.match(afterReorder.notice.message, /moved/i);
  assert.match(
    correctedFieldReviewFocusView(afterReorder).announcement ?? "",
    /items\[1\]\.tools\[0\]\.fingerprint/,
  );

  // Old revision action values must be rejected as stale with no side effects.
  const stale = readCorrectedFieldReviewFocusAction(
    fingerprintForm.values,
    afterReorder,
  );
  assert.equal(stale.status, "stale");
  assert.equal(stale.state, afterReorder);

  // Current revision action values can return to the list and switch to the other erroneous tool field.
  const currentForms = parseForms(correctedFieldReviewFocusView(afterReorder));
  const backForm = currentForms.find((form) =>
    form.label.includes("Return to all problems"),
  );
  assert.ok(backForm);
  assert.equal(backForm.values.reviewId[0], afterReorder.review.reviewId);
  const backToList = readCorrectedFieldReviewFocusAction(
    backForm.values,
    afterReorder,
  );
  assert.equal(backToList.status, "shown");
  const listForms = parseForms(correctedFieldReviewFocusView(backToList.state));
  const otherToolFieldForm = listForms.find((form) =>
    form.label.includes("items[1].tools[0].name"),
  );
  assert.ok(otherToolFieldForm);
  assert.equal(
    otherToolFieldForm.values.reviewId[0],
    afterReorder.review.reviewId,
  );
  const switched = readCorrectedFieldReviewFocusAction(
    otherToolFieldForm.values,
    backToList.state,
  );
  assert.equal(switched.status, "shown");
  assert.equal(switched.state.focus?.field, "items[1].tools[0].name");
});

test("handles temporary syntax error as lost (not fixed) and finishes on valid parse", () => {
  const initialText = belt([...server("alpha", "bad tool", badFingerprint)]);
  const initial = createCorrectedFieldReviewFocus(initialText, "portable");
  const forms = parseForms(correctedFieldReviewFocusView(initial));
  const nameForm = forms.find((form) =>
    form.label.includes("items[0].tools[0].name"),
  );
  assert.ok(nameForm);
  const focused = readCorrectedFieldReviewFocusAction(
    nameForm.values,
    initial,
  ).state;

  const syntaxErrorText = [
    "format_version: 1",
    "name: focus-review",
    'version: "1.0.0"',
    'description: "unterminated quote',
    "items:",
    ...server("alpha", "bad tool", badFingerprint),
  ].join("\n");
  const duringSyntaxError = updateCorrectedFieldReviewFocus(
    focused,
    syntaxErrorText,
  );
  assert.equal(duringSyntaxError.review.result.ok, false);
  assert.equal("belt" in duringSyntaxError.review.result, false);
  assert.equal(duringSyntaxError.focus, null);
  assert.equal(duringSyntaxError.notice.kind, "lost");
  assert.equal(duringSyntaxError.notice.reason, "parse-error");
  assert.match(duringSyntaxError.notice.message, /syntax or parse error/i);

  const syntaxView = correctedFieldReviewFocusView(duringSyntaxError);
  assert.match(JSON.stringify(syntaxView), /Read-only review/);
  assert.match(JSON.stringify(syntaxView), /cannot be used/);

  // Fix syntax error, focus fingerprint, then fix fingerprint (name still invalid).
  const recovered = updateCorrectedFieldReviewFocus(
    duringSyntaxError,
    initialText,
  );
  assert.equal(recovered.review.result.ok, false);
  assert.equal(recovered.notice.kind, "none");

  const recoveredForms = parseForms(correctedFieldReviewFocusView(recovered));
  const fingerprintForm = recoveredForms.find((form) =>
    form.label.includes("items[0].tools[0].fingerprint"),
  );
  assert.ok(fingerprintForm);
  const refocused = readCorrectedFieldReviewFocusAction(
    fingerprintForm.values,
    recovered,
  ).state;

  const partialFixText = belt([
    ...server("alpha", "bad tool", goodFingerprint),
  ]);
  const partialFix = updateCorrectedFieldReviewFocus(refocused, partialFixText);
  assert.equal(partialFix.review.result.ok, false);
  assert.equal("belt" in partialFix.review.result, false);
  assert.equal(partialFix.focus, null);
  assert.equal(partialFix.notice.kind, "resolved");
  assert.match(partialFix.notice.message, /fixed/i);

  // Final successful parse after fixing the last error.
  const partialForms = parseForms(correctedFieldReviewFocusView(partialFix));
  const finalNameForm = partialForms.find((form) =>
    form.label.includes("items[0].tools[0].name"),
  );
  assert.ok(finalNameForm);
  const focusedLast = readCorrectedFieldReviewFocusAction(
    finalNameForm.values,
    partialFix,
  ).state;

  const validText = belt([...server("alpha", "good_tool", goodFingerprint)]);
  const finalState = updateCorrectedFieldReviewFocus(focusedLast, validText);
  assert.equal(finalState.review.result.ok, true);
  assert.equal(finalState.review.result.belt.name, "focus-review");
  assert.equal(finalState.focus, null);
  assert.equal(finalState.notice.kind, "resolved");
  assert.match(finalState.notice.message, /valid/i);
  assert.equal(
    correctedFieldReviewFocusView(finalState).title,
    "Belt is valid",
  );
});

test("keeps focus when a valid YAML document has a scalar validation error", () => {
  const initialText = belt([...server("alpha", "bad tool", badFingerprint)]);
  const initial = createCorrectedFieldReviewFocus(initialText, "portable");
  const forms = parseForms(correctedFieldReviewFocusView(initial));
  const fingerprintForm = forms.find((form) =>
    form.label.includes("items[0].tools[0].fingerprint"),
  );
  assert.ok(fingerprintForm);
  const focused = readCorrectedFieldReviewFocusAction(
    fingerprintForm.values,
    initial,
  ).state;

  const updated = updateCorrectedFieldReviewFocus(
    focused,
    initialText.replace('version: "1.0.0"', "version: 1.0"),
  );
  assert.equal(updated.notice.kind, "kept");
  assert.equal(updated.focus?.field, "items[0].tools[0].fingerprint");
});

test("treats reader-rejected YAML features as parse failures", () => {
  const initialText = belt([...skill("one", badCommit)]);
  const initial = createCorrectedFieldReviewFocus(initialText, "portable");
  const forms = parseForms(correctedFieldReviewFocusView(initial));
  const commitForm = forms.find((form) =>
    form.label.includes("items[0].commit"),
  );
  assert.ok(commitForm);
  const focused = readCorrectedFieldReviewFocusAction(
    commitForm.values,
    initial,
  ).state;

  const updated = updateCorrectedFieldReviewFocus(
    focused,
    initialText.replace(`commit: ${badCommit}`, "commit: &pin short"),
  );
  assert.equal(updated.review.result.ok, false);
  assert.equal(updated.focus, null);
  assert.equal(updated.notice.kind, "lost");
  assert.equal(updated.notice.reason, "parse-error");
  assert.doesNotMatch(updated.notice.message, /fixed/i);
});

test("does not call a focused error fixed when reader parsing stops elsewhere", () => {
  const initialText = belt([...skill("one", badCommit)]);
  const initial = createCorrectedFieldReviewFocus(initialText, "portable");
  const commitForm = parseForms(correctedFieldReviewFocusView(initial)).find(
    (form) => form.label.includes("items[0].commit"),
  );
  assert.ok(commitForm);
  const focused = readCorrectedFieldReviewFocusAction(
    commitForm.values,
    initial,
  ).state;

  const deepField = [
    "extra:",
    ...Array.from(
      { length: 13 },
      (_, index) => `${"  ".repeat(index + 1)}key${index}:`,
    ),
    `${"  ".repeat(14)}value`,
  ].join("\n");
  const cases = [
    initialText.replace(
      'description: "A belt for focus review tests."',
      'description: &d "A belt for focus review tests."',
    ),
    `${initialText}${deepField}\n`,
  ];

  for (const updatedText of cases) {
    const updated = updateCorrectedFieldReviewFocus(focused, updatedText);
    assert.equal(updated.review.result.ok, false);
    assert.equal(updated.focus, null);
    assert.equal(updated.notice.kind, "lost");
    assert.equal(updated.notice.reason, "parse-error");
    assert.doesNotMatch(updated.notice.message, /fixed/i);
  }
});

test("reports a child focus unavailable when an invalid item kind hides it", () => {
  const initialText = belt([...skill("one", badCommit)]);
  const initial = createCorrectedFieldReviewFocus(initialText, "portable");
  const forms = parseForms(correctedFieldReviewFocusView(initial));
  const commitForm = forms.find((form) =>
    form.label.includes("items[0].commit"),
  );
  assert.ok(commitForm);
  const focused = readCorrectedFieldReviewFocusAction(
    commitForm.values,
    initial,
  ).state;

  const updated = updateCorrectedFieldReviewFocus(
    focused,
    initialText.replace("kind: skill", "kind: skil"),
  );
  assert.equal(updated.review.result.ok, false);
  assert.equal(
    updated.review.result.problems.some(
      (problem) => problem.field === "items[0].kind",
    ),
    true,
  );
  assert.equal(updated.focus, null);
  assert.equal(updated.notice.kind, "lost");
  assert.equal(updated.notice.reason, "unavailable");
  assert.match(updated.notice.message, /cannot be checked/i);
  assert.doesNotMatch(updated.notice.message, /fixed/i);
});

test("reports focus unavailable when any invalid ancestor hides its diagnostic", () => {
  const cases = [
    {
      field: "items[0].commit",
      initialText: belt([...skill("one", badCommit)]),
      update: (text) => "- just\n- a list\n",
    },
    {
      field: "items[0].commit",
      initialText: belt([...skill("one", badCommit)]),
      update: (text) => text.replace(/items:[\s\S]*/, "items: 5\n"),
    },
    {
      field: "items[0].commit",
      initialText: belt([...skill("one", badCommit)]),
      update: (text) => text.replace("  - kind: skill\n", ""),
    },
    {
      field: "items[0].tools[0].fingerprint",
      initialText: belt([...server("alpha", "tool_name", badFingerprint)]),
      update: (text) => text.replace(/    tools:[\s\S]*/, "    tools: []\n"),
    },
  ];

  for (const scenario of cases) {
    const initial = createCorrectedFieldReviewFocus(
      scenario.initialText,
      "portable",
    );
    const focusForm = parseForms(correctedFieldReviewFocusView(initial)).find(
      (form) => form.label.includes(scenario.field),
    );
    assert.ok(focusForm, `missing action for ${scenario.field}`);
    const focused = readCorrectedFieldReviewFocusAction(
      focusForm.values,
      initial,
    ).state;
    const updated = updateCorrectedFieldReviewFocus(
      focused,
      scenario.update(scenario.initialText),
    );

    assert.equal(updated.review.result.ok, false);
    assert.equal(updated.focus, null);
    assert.equal(updated.notice.kind, "lost");
    assert.equal(
      updated.notice.reason,
      "unavailable",
      `${scenario.field}: ${updated.notice.message}`,
    );
    assert.doesNotMatch(updated.notice.message, /fixed/i);
  }
});

test("does not label a root mapping validation error as a syntax error", () => {
  const initialText = belt([...server("alpha", "bad tool", badFingerprint)]);
  const initial = createCorrectedFieldReviewFocus(initialText, "portable");
  const forms = parseForms(correctedFieldReviewFocusView(initial));
  const fingerprintForm = forms.find((form) =>
    form.label.includes("items[0].tools[0].fingerprint"),
  );
  assert.ok(fingerprintForm);
  const focused = readCorrectedFieldReviewFocusAction(
    fingerprintForm.values,
    initial,
  ).state;

  const updated = updateCorrectedFieldReviewFocus(
    focused,
    "- just\n- a list\n",
  );
  assert.equal(updated.review.result.ok, false);
  assert.notEqual(
    updated.notice.kind === "lost" ? updated.notice.reason : undefined,
    "parse-error",
  );
});

test("drops focus conservatively when correspondence is ambiguous", () => {
  const repeatedText = belt([
    ...skill("dup", badCommit),
    ...skill("dup", badCommit),
  ]);
  const repeated = createCorrectedFieldReviewFocus(repeatedText, "portable");
  const repeatedForms = parseForms(correctedFieldReviewFocusView(repeated));
  const commitForm = repeatedForms.find((form) =>
    form.label.includes("items[0].commit"),
  );
  assert.ok(commitForm);
  const focusedDup = readCorrectedFieldReviewFocusAction(
    commitForm.values,
    repeated,
  ).state;

  const afterDup = updateCorrectedFieldReviewFocus(focusedDup, repeatedText);
  assert.equal(afterDup.focus, null);
  assert.equal(afterDup.notice.kind, "lost");
  assert.equal(afterDup.notice.reason, "ambiguous");

  // Unique error that becomes duplicated in the next edit loses focus.
  const singleText = belt([...skill("one", badCommit)]);
  const single = createCorrectedFieldReviewFocus(singleText, "portable");
  const singleForms = parseForms(correctedFieldReviewFocusView(single));
  const singleForm = singleForms.find((form) =>
    form.label.includes("items[0].commit"),
  );
  assert.ok(singleForm);
  const focusedSingle = readCorrectedFieldReviewFocusAction(
    singleForm.values,
    single,
  ).state;

  const duplicatedLaterText = belt([
    ...skill("one", badCommit),
    ...skill("one", badCommit),
  ]);
  const becameAmbiguous = updateCorrectedFieldReviewFocus(
    focusedSingle,
    duplicatedLaterText,
  );
  assert.equal(becameAmbiguous.focus, null);
  assert.equal(becameAmbiguous.notice.kind, "lost");
  assert.equal(becameAmbiguous.notice.reason, "ambiguous");
});

test("refuses malformed or out-of-range actions without modifying state and accepts CRLF", () => {
  const text = belt(
    [...server("alpha", "bad tool", badFingerprint)],
    "crlf",
    "\r\n",
  );
  const state = createCorrectedFieldReviewFocus(text, "portable");
  assert.equal(state.review.result.ok, false);

  const badAction = readCorrectedFieldReviewFocusAction(
    {
      action: ["other-action"],
      reviewId: [state.review.reviewId],
      line: ["1"],
      problem: ["0"],
    },
    state,
  );
  assert.equal(badAction.status, "unanswered");
  assert.equal(badAction.state, state);

  const missingLine = readCorrectedFieldReviewFocusAction(
    {
      action: [CORRECTED_FIELD_REVIEW_FOCUS_ACTION],
      reviewId: [state.review.reviewId],
      line: ["999"],
      problem: ["0"],
    },
    state,
  );
  assert.equal(missingLine.status, "unanswered");
  assert.equal(missingLine.state, state);

  const badProblem = readCorrectedFieldReviewFocusAction(
    {
      action: [CORRECTED_FIELD_REVIEW_FOCUS_ACTION],
      reviewId: [state.review.reviewId],
      line: [String(state.review.lines[0].line)],
      problem: ["99"],
    },
    state,
  );
  assert.equal(badProblem.status, "unanswered");
  assert.equal(badProblem.state, state);

  const listForms = parseForms(correctedFieldReviewFocusView(state));
  const firstForm = listForms[0];
  assert.ok(firstForm);
  const shown = readCorrectedFieldReviewFocusAction(firstForm.values, state);
  assert.equal(shown.status, "shown");
  const backForms = parseForms(correctedFieldReviewFocusView(shown.state));
  const backForm = backForms.find((form) =>
    form.label.includes("Return to all problems"),
  );
  assert.ok(backForm);
  const returned = readCorrectedFieldReviewFocusAction(
    backForm.values,
    shown.state,
  );
  assert.equal(returned.status, "shown");
  assert.equal(returned.state.focus, null);
  assert.equal(returned.state.review.selectedLine, null);
});
