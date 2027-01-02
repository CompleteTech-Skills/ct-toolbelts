import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  INVALID_SELECTION_MESSAGE,
  MULTIPLE_NAMES_MESSAGE,
  NAME_TAKEN_MESSAGE,
  SAVE_QUESTION_ACTION,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

const sharedRef = { kind: "tool", id: "tool:shared-server" };

function makeCandidates() {
  return [
    {
      ref: { kind: "skill", id: "skill:used" },
      item: {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example/skills",
        path: "skills/site-check",
        commit: COMMIT_A,
      },
    },
    {
      ref: { kind: "skill", id: "skill:unused" },
      item: {
        kind: "skill",
        name: "unused-helper",
        repo: "github.com/example/skills",
        path: "skills/unused-helper",
        commit: COMMIT_B,
      },
    },
    {
      ref: sharedRef,
      item: {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example/site-tools@1.2.3",
        tools: [{ name: "check_links", fingerprint: FP_1 }],
      },
    },
    {
      ref: sharedRef,
      item: {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example/site-tools@1.2.3",
        tools: [{ name: "read_meta", fingerprint: FP_2 }],
      },
    },
  ];
}

function makeQuestion(takenNames = []) {
  return buildSaveQuestion({
    candidates: makeCandidates(),
    events: [
      {
        type: "load",
        item: { kind: "skill", id: "skill:used" },
        cause: "user",
        time: TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:used" },
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:unused" },
        cause: "automatic",
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: sharedRef,
        cause: "user",
        time: TIME,
        round: 1,
      },
    ],
    job: "Docs search",
    takenNames,
  });
}

function createFakeLibrary(existingNames = []) {
  const taken = new Set(existingNames.map((name) => name.toLowerCase()));
  const entries = [];
  let calls = 0;
  let nextFailure = null;
  return {
    get calls() {
      return calls;
    },
    entries,
    failNextWith(error, { sync = false } = {}) {
      nextFailure = { error, sync };
    },
    put(text, origin) {
      calls++;
      if (nextFailure !== null) {
        const failure = nextFailure;
        nextFailure = null;
        if (failure.sync) throw failure.error;
        return Promise.reject(failure.error);
      }
      return (async () => {
        const parsed = readBelt(text, "local");
        if (!parsed.ok) {
          return { status: "invalid", problems: parsed.problems };
        }
        const key = parsed.belt.name.toLowerCase();
        if (taken.has(key)) {
          return { status: "exists" };
        }
        taken.add(key);
        const entry = {
          id: String(entries.length + 1).padStart(64, "0"),
          origin,
          storedAt: TIME,
          name: parsed.belt.name,
          version: parsed.belt.version,
          text,
        };
        entries.push(entry);
        return { status: "stored", entry };
      })();
    },
  };
}

function nameInputTag(html) {
  const match = html.match(/<input[^>]*name="name"[^>]*>/);
  assert.ok(match, "expected name input in rendered form");
  return match[0];
}

function fieldsetTag(html) {
  const match = html.match(/<fieldset[^>]*>/);
  assert.ok(match, "expected items fieldset in rendered form");
  return match[0];
}

function attrValue(tag, attr) {
  const match = tag.match(new RegExp(`\\b${attr}="([^"]*)"`));
  return match ? match[1] : null;
}

function elementTextById(html, id) {
  const match = html.match(new RegExp(`<p id="${id}"[^>]*>([^<]*)</p>`));
  return match ? match[1] : null;
}

function statusText(html) {
  const match = html.match(/<p[^>]*role="status"[^>]*>([^<]*)<\/p>/);
  return match ? match[1] : null;
}

function isChecked(html, index) {
  return new RegExp(
    `<input[^>]*name="selected" value="${index}" checked\\b`,
  ).test(html);
}

test("initial render shows used item checked, unused unchecked, and no invalid controls", () => {
  const q = makeQuestion();
  const html = renderPage(saveQuestionView(q));
  const nameTag = nameInputTag(html);
  const itemsTag = fieldsetTag(html);

  assert.equal(attrValue(nameTag, "aria-invalid"), null);
  assert.equal(attrValue(nameTag, "aria-describedby"), null);
  assert.equal(attrValue(itemsTag, "aria-invalid"), null);
  assert.equal(attrValue(itemsTag, "aria-describedby"), null);
  assert.equal(isChecked(html, 0), true);
  assert.equal(isChecked(html, 1), false);
  assert.equal(isChecked(html, 2), false);
  assert.equal(isChecked(html, 3), false);
  assert.equal(statusText(html), null);
});

test("invalid belt name marks only the name control and preserves checked and linked rows", async () => {
  const q = makeQuestion();
  const lib = createFakeLibrary();
  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["bad name!"],
      selected: ["1", "2"],
    },
    (text, origin) => lib.put(text, origin),
  );

  assert.equal(submitted.result.status, "invalid");
  assert.equal(lib.calls, 0);
  const html = renderPage(submitted.view);
  const nameTag = nameInputTag(html);
  const itemsTag = fieldsetTag(html);

  assert.equal(attrValue(nameTag, "value"), "bad name!");
  assert.equal(attrValue(nameTag, "aria-invalid"), "true");
  const nameErrorId = attrValue(nameTag, "aria-describedby");
  assert.ok(nameErrorId);
  assert.match(elementTextById(html, nameErrorId) ?? "", /Invalid belt name\./);

  assert.equal(attrValue(itemsTag, "aria-invalid"), null);
  assert.equal(attrValue(itemsTag, "aria-describedby"), null);

  assert.equal(isChecked(html, 0), false);
  assert.equal(isChecked(html, 1), true);
  // Compatible shared reference expands both linked rows on retry.
  assert.equal(isChecked(html, 2), true);
  assert.equal(isChecked(html, 3), true);
  assert.match(html, /data-save-linked="0"/);
});

test("taken belt name marks only the name control and preserves typed name and selection", async () => {
  const q = makeQuestion(["taken-belt"]);
  const lib = createFakeLibrary(["taken-belt"]);
  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["taken-belt"],
      selected: ["1", "3"],
    },
    (text, origin) => lib.put(text, origin),
  );

  assert.equal(submitted.result.status, "name-taken");
  assert.equal(lib.calls, 1);
  assert.equal(lib.entries.length, 0);
  const html = renderPage(submitted.view);
  const nameTag = nameInputTag(html);
  const itemsTag = fieldsetTag(html);

  assert.equal(attrValue(nameTag, "value"), "taken-belt");
  assert.equal(attrValue(nameTag, "aria-invalid"), "true");
  const nameErrorId = attrValue(nameTag, "aria-describedby");
  assert.ok(nameErrorId);
  assert.equal(elementTextById(html, nameErrorId), NAME_TAKEN_MESSAGE);

  assert.equal(attrValue(itemsTag, "aria-invalid"), null);
  assert.equal(attrValue(itemsTag, "aria-describedby"), null);

  assert.equal(isChecked(html, 0), false);
  assert.equal(isChecked(html, 1), true);
  assert.equal(isChecked(html, 2), true);
  assert.equal(isChecked(html, 3), true);
});

test("missing item selection marks only the items fieldset and preserves typed name", async () => {
  const q = makeQuestion();
  const lib = createFakeLibrary();
  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["valid-name"],
      selected: [],
    },
    (text, origin) => lib.put(text, origin),
  );

  assert.equal(submitted.result.status, "invalid");
  assert.equal(lib.calls, 0);
  const html = renderPage(submitted.view);
  const nameTag = nameInputTag(html);
  const itemsTag = fieldsetTag(html);

  assert.equal(attrValue(nameTag, "value"), "valid-name");
  assert.equal(attrValue(nameTag, "aria-invalid"), null);
  assert.equal(attrValue(nameTag, "aria-describedby"), null);

  assert.equal(attrValue(itemsTag, "aria-invalid"), "true");
  const itemsErrorId = attrValue(itemsTag, "aria-describedby");
  assert.ok(itemsErrorId);
  assert.match(
    elementTextById(html, itemsErrorId) ?? "",
    /Select at least one item to save\./,
  );
  assert.equal(isChecked(html, 0), false);
  assert.equal(isChecked(html, 1), false);
  assert.equal(isChecked(html, 2), false);
  assert.equal(isChecked(html, 3), false);
});

test("invalid item selection marks only the items fieldset and keeps valid linked rows checked", async () => {
  const q = makeQuestion();
  const lib = createFakeLibrary();
  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["valid-name"],
      selected: ["2", "99"],
    },
    (text, origin) => lib.put(text, origin),
  );

  assert.equal(submitted.result.status, "invalid");
  assert.equal(lib.calls, 0);
  const html = renderPage(submitted.view);
  const nameTag = nameInputTag(html);
  const itemsTag = fieldsetTag(html);

  assert.equal(attrValue(nameTag, "value"), "valid-name");
  assert.equal(attrValue(nameTag, "aria-invalid"), null);
  assert.equal(attrValue(nameTag, "aria-describedby"), null);

  assert.equal(attrValue(itemsTag, "aria-invalid"), "true");
  const itemsErrorId = attrValue(itemsTag, "aria-describedby");
  assert.ok(itemsErrorId);
  assert.equal(elementTextById(html, itemsErrorId), INVALID_SELECTION_MESSAGE);

  assert.equal(isChecked(html, 0), false);
  assert.equal(isChecked(html, 1), false);
  assert.equal(isChecked(html, 2), true);
  assert.equal(isChecked(html, 3), true);
});

test("multiple submitted names mark only the name control and keep selected items", async () => {
  const q = makeQuestion();
  const lib = createFakeLibrary();
  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["one-belt", "two-belt"],
      selected: ["1", "2"],
    },
    (text, origin) => lib.put(text, origin),
  );

  assert.equal(submitted.result.status, "invalid");
  assert.equal(lib.calls, 0);
  const html = renderPage(submitted.view);
  const nameTag = nameInputTag(html);
  const itemsTag = fieldsetTag(html);

  assert.equal(attrValue(nameTag, "aria-invalid"), "true");
  const nameErrorId = attrValue(nameTag, "aria-describedby");
  assert.ok(nameErrorId);
  assert.equal(elementTextById(html, nameErrorId), MULTIPLE_NAMES_MESSAGE);

  assert.equal(attrValue(itemsTag, "aria-invalid"), null);
  assert.equal(attrValue(itemsTag, "aria-describedby"), null);
  assert.equal(isChecked(html, 1), true);
  assert.equal(isChecked(html, 2), true);
  assert.equal(isChecked(html, 3), true);
});

test("associates both controls when name and item selection both need attention", async () => {
  const q = makeQuestion();
  const lib = createFakeLibrary();
  const cases = [
    {
      label: "invalid name and empty selection",
      values: {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        name: ["invalid name"],
        selected: [],
      },
      expectedNameValue: "invalid name",
      expectedNameError: /Invalid belt name\./,
      expectedItemsError: /Select at least one item to save\./,
      expectedChecked: [],
    },
    {
      label: "invalid name and invalid selection index",
      values: {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        name: ["invalid name"],
        selected: ["1", "99"],
      },
      expectedNameValue: "invalid name",
      expectedNameError: /Invalid belt name\./,
      expectedItemsError: /invalid or unavailable/,
      expectedChecked: [1],
    },
    {
      label: "multiple names and invalid selection index",
      values: {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        name: ["first", "second"],
        selected: ["2", "bad"],
      },
      expectedNameValue: "",
      expectedNameError: /Only one belt name may be submitted\./,
      expectedItemsError: /invalid or unavailable/,
      expectedChecked: [2, 3],
    },
  ];

  for (const scenario of cases) {
    const submitted = await submitSaveQuestion(
      q,
      scenario.values,
      (text, origin) => lib.put(text, origin),
    );
    assert.equal(submitted.result.status, "invalid", scenario.label);
    const html = renderPage(submitted.view);
    const nameTag = nameInputTag(html);
    const itemsTag = fieldsetTag(html);

    assert.equal(
      attrValue(nameTag, "value"),
      scenario.expectedNameValue,
      scenario.label,
    );
    assert.equal(attrValue(nameTag, "aria-invalid"), "true", scenario.label);
    const nameErrorId = attrValue(nameTag, "aria-describedby");
    assert.ok(nameErrorId, scenario.label);
    assert.match(
      elementTextById(html, nameErrorId) ?? "",
      scenario.expectedNameError,
      scenario.label,
    );

    assert.equal(attrValue(itemsTag, "aria-invalid"), "true", scenario.label);
    const itemsErrorId = attrValue(itemsTag, "aria-describedby");
    assert.ok(itemsErrorId, scenario.label);
    assert.notEqual(itemsErrorId, nameErrorId, scenario.label);
    assert.match(
      elementTextById(html, itemsErrorId) ?? "",
      scenario.expectedItemsError,
      scenario.label,
    );

    for (const index of [0, 1, 2, 3]) {
      assert.equal(
        isChecked(html, index),
        scenario.expectedChecked.includes(index),
        `${scenario.label}: row ${index}`,
      );
    }
  }
  assert.equal(lib.calls, 0);
});

test("storage failure does not mark either control invalid and keeps form state", async () => {
  const q = makeQuestion();
  const lib = createFakeLibrary();

  for (const sync of [false, true]) {
    lib.failNextWith(new Error("EACCES: secret storage failure"), { sync });
    const submitted = await submitSaveQuestion(
      q,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        name: ["keep-this-name"],
        selected: ["1", "2"],
      },
      (text, origin) => lib.put(text, origin),
    );

    assert.equal(submitted.result.status, "invalid");
    const html = renderPage(submitted.view);
    const nameTag = nameInputTag(html);
    const itemsTag = fieldsetTag(html);

    assert.equal(attrValue(nameTag, "value"), "keep-this-name");
    assert.equal(attrValue(nameTag, "aria-invalid"), null);
    assert.equal(attrValue(nameTag, "aria-describedby"), null);
    assert.equal(attrValue(itemsTag, "aria-invalid"), null);
    assert.equal(attrValue(itemsTag, "aria-describedby"), null);

    assert.match(statusText(html) ?? "", /writing to the library failed/i);
    assert.doesNotMatch(html, /EACCES|secret storage failure/);
    assert.equal(isChecked(html, 0), false);
    assert.equal(isChecked(html, 1), true);
    assert.equal(isChecked(html, 2), true);
    assert.equal(isChecked(html, 3), true);
  }
  assert.equal(lib.calls, 2);
  assert.equal(lib.entries.length, 0);
});

test("structured items validation problem from library marks only the items fieldset", async () => {
  const candidates = Array.from({ length: 51 }, (_, index) => {
    const id = String(index + 1).padStart(2, "0");
    return {
      ref: { kind: "skill", id: `skill:${id}` },
      item: {
        kind: "skill",
        name: `skill-${id}`,
        repo: "github.com/example/skills",
        path: `skills/${id}`,
        commit: (index + 1).toString(16).padStart(40, "0"),
      },
    };
  });
  const q = buildSaveQuestion({
    candidates,
    events: [],
    job: "Too many",
    takenNames: [],
  });
  const lib = createFakeLibrary();
  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["too-many-items"],
      selected: candidates.map((_, index) => String(index)),
    },
    (text, origin) => lib.put(text, origin),
  );

  assert.equal(submitted.result.status, "invalid");
  assert.equal(lib.calls, 1);
  assert.equal(lib.entries.length, 0);
  const html = renderPage(submitted.view);
  const nameTag = nameInputTag(html);
  const itemsTag = fieldsetTag(html);

  assert.equal(attrValue(nameTag, "aria-invalid"), null);
  assert.equal(attrValue(nameTag, "aria-describedby"), null);
  assert.equal(attrValue(itemsTag, "aria-invalid"), "true");
  const itemsErrorId = attrValue(itemsTag, "aria-describedby");
  assert.ok(itemsErrorId);
  assert.match(
    elementTextById(html, itemsErrorId) ?? "",
    /Use between 1 and 50 entries\./,
  );
});

test("corrected save writes once and clears field error associations; non-save choices never write", async () => {
  const q = makeQuestion(["taken-belt"]);
  const lib = createFakeLibrary(["taken-belt"]);

  const badAttempt = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["bad name"],
      selected: [],
    },
    (text, origin) => lib.put(text, origin),
  );
  assert.equal(badAttempt.result.status, "invalid");
  assert.equal(lib.calls, 0);

  const corrected = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["corrected-belt"],
      selected: ["1", "2"],
    },
    (text, origin) => lib.put(text, origin),
  );
  assert.equal(corrected.result.status, "saved");
  assert.equal(lib.calls, 1);
  assert.equal(lib.entries.length, 1);
  const savedHtml = renderPage(corrected.view);
  assert.equal(attrValue(nameInputTag(savedHtml), "aria-invalid"), null);
  assert.equal(attrValue(fieldsetTag(savedHtml), "aria-invalid"), null);
  assert.equal(statusText(savedHtml), "Belt saved.");

  const parsed = readBelt(lib.entries[0].text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "corrected-belt");
  assert.deepEqual(
    parsed.belt.items.map((item) => item.kind),
    ["skill", "tool"],
  );
  assert.equal(parsed.belt.items[0].name, "unused-helper");
  assert.deepEqual(
    parsed.belt.items[1].tools.map((tool) => tool.name),
    ["check_links", "read_meta"],
  );

  for (const [choice, expected] of [
    ["not-now", "not-saved"],
    ["never-in-project", "opt-out"],
  ]) {
    const res = await submitSaveQuestion(
      q,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: [choice],
        name: ["invalid name"],
        selected: [],
      },
      (text, origin) => lib.put(text, origin),
    );
    assert.equal(res.result.status, expected);
    const html = renderPage(res.view);
    assert.equal(attrValue(nameInputTag(html), "aria-invalid"), null);
    assert.equal(attrValue(fieldsetTag(html), "aria-invalid"), null);
  }
  assert.equal(lib.calls, 1);
});
