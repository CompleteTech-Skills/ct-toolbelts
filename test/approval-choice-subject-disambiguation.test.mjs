import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import { buildApprovalChoiceExamples } from "../packages/picker/src/approval-choice-examples.ts";
import { approvalScopeFormView } from "../packages/picker/src/approval-scope-form.ts";
import {
  approvalChoiceDisambiguationSection,
  approvalChoiceDisambiguationView,
  approvalTargetKey,
  buildApprovalChoiceDisambiguation,
} from "../packages/picker/src/approval-choice-subject-disambiguation.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

function collectElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

test("rejects invalid target arrays, malformed targets, and duplicates", () => {
  for (const bad of [null, undefined, {}, "targets"]) {
    assert.throws(() => buildApprovalChoiceDisambiguation(bad), TypeError);
    assert.throws(() => approvalChoiceDisambiguationSection(bad), TypeError);
    assert.throws(() => approvalChoiceDisambiguationView(bad), TypeError);
  }

  for (const badTarget of [
    null,
    [],
    {
      reviewId: "",
      scope: "skill",
      subjectId: "skill:a",
      subjectName: "Alpha",
      current: null,
    },
    {
      reviewId: "rev-1",
      scope: "unknown",
      subjectId: "x:a",
      subjectName: "Alpha",
      current: null,
    },
    {
      reviewId: "rev-1",
      scope: "provider",
      subjectId: "   ",
      subjectName: "Alpha",
      current: null,
    },
    {
      reviewId: "rev-1",
      scope: "belt",
      subjectId: "belt:a",
      subjectName: "   ",
      current: null,
    },
    {
      reviewId: "rev-1",
      scope: "belt",
      subjectId: "belt:a",
      subjectName: "Alpha",
      current: "always-allow",
    },
  ]) {
    assert.throws(
      () => buildApprovalChoiceDisambiguation([badTarget]),
      TypeError,
    );
  }

  const duplicate = {
    reviewId: "rev-1",
    scope: "provider",
    subjectId: "provider:same",
    subjectName: "Same",
    current: null,
  };
  assert.throws(
    () => buildApprovalChoiceDisambiguation([duplicate, { ...duplicate }]),
    TypeError,
  );
});

test("distinguishes a skill, provider, and belt sharing a display name", () => {
  const targets = [
    {
      reviewId: "rev-shared",
      scope: "skill",
      subjectId: "skill:toolkit",
      subjectName: "Toolkit",
      current: "one-time",
    },
    {
      reviewId: "rev-shared",
      scope: "provider",
      subjectId: "provider:toolkit",
      subjectName: "Toolkit",
      current: "never-ask",
    },
    {
      reviewId: "rev-shared",
      scope: "belt",
      subjectId: "belt:toolkit",
      subjectName: "Toolkit",
      current: "one-time-plus-updates",
    },
  ];
  const snapshot = structuredClone(targets);

  const comparison = buildApprovalChoiceDisambiguation(targets);
  assert.deepEqual(targets, snapshot);
  assert.equal(comparison.readOnly, true);
  assert.equal(comparison.allowsBulkApproval, false);
  assert.equal(comparison.savesPreferences, false);
  assert.equal(comparison.changesPermissions, false);
  assert.equal(comparison.neverAskPreselected, false);
  assert.equal(comparison.entryCount, 3);
  assert.equal(comparison.hasSharedDisplayNames, true);
  assert.ok(Object.isFrozen(comparison));
  assert.ok(Object.isFrozen(comparison.entries));

  const [skill, provider, belt] = comparison.entries;
  assert.equal(skill.heading, "Skill: Toolkit (skill:toolkit)");
  assert.equal(provider.heading, "Provider: Toolkit (provider:toolkit)");
  assert.equal(belt.heading, "Belt: Toolkit (belt:toolkit)");

  for (const entry of comparison.entries) {
    assert.equal(entry.sharesDisplayName, true);
    assert.equal(entry.sameNameCount, 3);
    assert.equal(entry.collisionKind, "same-name-different-scope");
    assert.equal(entry.neverAskPreselected, false);
    assert.equal(entry.preselectedSetting, null);
  }

  // Single skill has exactly two choices and no Never ask option or download coverage.
  assert.equal(skill.choiceCount, 2);
  assert.equal(skill.neverAskAvailable, false);
  assert.deepEqual(
    skill.examples.rows.map((row) => row.setting),
    ["one-time", "one-time-plus-updates"],
  );
  assert.match(skill.examples.downloadNote, /not included/i);

  // Provider and belt each have three choices and explain Never ask new downloads.
  for (const broad of [provider, belt]) {
    assert.equal(broad.choiceCount, 3);
    assert.equal(broad.neverAskAvailable, true);
    assert.deepEqual(
      broad.examples.rows.map((row) => row.setting),
      ["one-time", "one-time-plus-updates", "never-ask"],
    );
    const expected = buildApprovalChoiceExamples({
      scope: broad.scope,
      subjectId: broad.subjectId,
      subjectName: broad.subjectName,
    });
    assert.deepEqual(broad.examples.downloadNote, expected.downloadNote);
    assert.match(broad.examples.downloadNote, /never ask/i);
    assert.match(broad.examples.downloadNote, /download/i);
    assert.match(broad.examples.downloadNote, new RegExp(broad.scope));
  }

  // Independent current choices stay visible without preselecting Never ask.
  assert.match(skill.currentNote, /Current choice: One time\./);
  assert.match(provider.currentNote, /Current choice: Never ask\./);
  assert.match(belt.currentNote, /Current choice: One time plus updates\./);

  const view = approvalChoiceDisambiguationView(targets);
  assert.deepEqual(accessibilityProblems(view), []);

  // Read-only: no forms, buttons, inputs, selects, or preselected controls.
  const root = { tag: "root", attrs: {}, children: view.body };
  assert.deepEqual(
    collectElements(root, (node) =>
      ["form", "input", "select", "option", "textarea", "button"].includes(
        node.tag,
      ),
    ),
    [],
  );
  assert.deepEqual(
    collectElements(
      root,
      (node) => node.attrs.checked === true || node.attrs.selected === true,
    ),
    [],
  );

  // Every explanatory sentence stays inside its matching target section and has a unique id.
  const entrySections = collectElements(
    root,
    (node) =>
      node.tag === "section" && typeof node.attrs["data-scope"] === "string",
  );
  assert.equal(entrySections.length, 3);

  const seenSentenceIds = new Set();
  for (const [index, section] of entrySections.entries()) {
    const entry = comparison.entries[index];
    assert.equal(section.attrs["data-scope"], entry.scope);
    assert.equal(section.attrs["data-subject-id"], entry.subjectId);
    const heading = collectElements(section, (node) => node.tag === "h3")[0];
    assert.equal(textOf(heading), entry.heading);

    const sectionText = textOf(section);
    for (const choice of approvalChoices(entry.scope)) {
      const sentenceId = entry.choiceSentenceIds[choice.setting];
      assert.equal(seenSentenceIds.has(sentenceId), false);
      seenSentenceIds.add(sentenceId);

      const sentenceNode = collectElements(
        section,
        (node) => node.attrs.id === sentenceId,
      );
      assert.equal(sentenceNode.length, 1);
      assert.equal(textOf(sentenceNode[0]), choice.sentence);
      assert.ok(sectionText.includes(choice.sentence));
    }

    if (entry.scope === "skill") {
      assert.doesNotMatch(sectionText, /Never ask/);
    }
  }
});

test("distinguishes two distinct providers with matching display names", () => {
  const targets = [
    {
      reviewId: "rev-providers",
      scope: "provider",
      subjectId: "provider:acme-north",
      subjectName: "Acme",
      current: "never-ask",
    },
    {
      reviewId: "rev-providers",
      scope: "provider",
      subjectId: "provider:acme-south",
      subjectName: "Acme",
      current: null,
    },
  ];

  const comparison = buildApprovalChoiceDisambiguation(targets);
  assert.equal(comparison.hasSharedDisplayNames, true);
  assert.equal(comparison.entryCount, 2);

  const [north, south] = comparison.entries;
  assert.notEqual(north.targetKey, south.targetKey);
  assert.notEqual(north.headingId, south.headingId);
  assert.equal(north.collisionKind, "same-name-same-scope");
  assert.equal(south.collisionKind, "same-name-same-scope");
  assert.equal(north.heading, "Provider: Acme (provider:acme-north)");
  assert.equal(south.heading, "Provider: Acme (provider:acme-south)");
  assert.match(north.currentNote, /Current choice: Never ask\./);
  assert.match(south.currentNote, /Current choice: None saved yet\./);
  assert.equal(north.neverAskPreselected, false);
  assert.equal(south.neverAskPreselected, false);

  const view = approvalChoiceDisambiguationView(targets);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderPage(view);
  assert.match(html, /provider:acme-north/);
  assert.match(html, /provider:acme-south/);
  assert.match(
    html,
    /Another provider in this review also uses the display name/,
  );
});

test("reordering targets during review preserves each target's sentences, choices, and IDs", () => {
  const skill = {
    reviewId: "rev-reorder",
    scope: "skill",
    subjectId: "skill:runner",
    subjectName: "Runner",
    current: "one-time",
  };
  const providerA = {
    reviewId: "rev-reorder",
    scope: "provider",
    subjectId: "provider:runner-a",
    subjectName: "Runner",
    current: "never-ask",
  };
  const belt = {
    reviewId: "rev-reorder",
    scope: "belt",
    subjectId: "belt:runner",
    subjectName: "Runner",
    current: "one-time-plus-updates",
  };
  const providerB = {
    reviewId: "rev-reorder",
    scope: "provider",
    subjectId: "provider:runner-b",
    subjectName: "Runner",
    current: null,
  };

  const before = buildApprovalChoiceDisambiguation([
    skill,
    providerA,
    belt,
    providerB,
  ]);
  const after = buildApprovalChoiceDisambiguation([
    providerB,
    belt,
    skill,
    providerA,
  ]);

  const beforeByKey = new Map(
    before.entries.map((entry) => [entry.targetKey, entry]),
  );
  const afterByKey = new Map(
    after.entries.map((entry) => [entry.targetKey, entry]),
  );

  assert.deepEqual(
    [...beforeByKey.keys()].sort(),
    [...afterByKey.keys()].sort(),
  );

  for (const [key, beforeEntry] of beforeByKey.entries()) {
    const afterEntry = afterByKey.get(key);
    assert.ok(afterEntry);
    assert.equal(afterEntry.heading, beforeEntry.heading);
    assert.equal(afterEntry.headingId, beforeEntry.headingId);
    assert.equal(afterEntry.current, beforeEntry.current);
    assert.equal(afterEntry.currentNote, beforeEntry.currentNote);
    assert.equal(afterEntry.choiceCount, beforeEntry.choiceCount);
    assert.equal(afterEntry.collisionKind, beforeEntry.collisionKind);
    assert.equal(
      afterEntry.collisionKind,
      afterEntry.scope === "provider"
        ? "same-name-mixed"
        : "same-name-different-scope",
    );
    assert.deepEqual(
      afterEntry.choiceSentenceIds,
      beforeEntry.choiceSentenceIds,
    );
    assert.deepEqual(afterEntry.examples, beforeEntry.examples);
  }

  // View accessibility and key-based DOM association survive reorder.
  const reorderedView = approvalChoiceDisambiguationView([
    providerB,
    belt,
    skill,
    providerA,
  ]);
  assert.deepEqual(accessibilityProblems(reorderedView), []);
  const sections = collectElements(
    { tag: "root", attrs: {}, children: reorderedView.body },
    (node) =>
      node.tag === "section" && typeof node.attrs["data-scope"] === "string",
  );
  assert.deepEqual(
    sections.map((section) => section.attrs["data-subject-id"]),
    [providerB.subjectId, belt.subjectId, skill.subjectId, providerA.subjectId],
  );
});

test("composes cleanly alongside existing single-target approvalScopeFormView", () => {
  const skillTarget = {
    reviewId: "rev-compose",
    scope: "skill",
    subjectId: "skill:site-check",
    subjectName: "Site check",
    current: "never-ask",
  };
  const providerTarget = {
    reviewId: "rev-compose",
    scope: "provider",
    subjectId: "provider:site-check",
    subjectName: "Site check",
    current: "never-ask",
  };

  const singleForm = approvalScopeFormView(skillTarget);
  const comparison = approvalChoiceDisambiguationSection(
    [skillTarget, providerTarget],
    {
      examplesByTargetKey: {
        [approvalTargetKey(providerTarget)]: {
          siblingItemName: "new checker skill",
        },
      },
    },
  );

  const combined = {
    title: singleForm.title,
    body: [...singleForm.body, comparison],
    announcement: singleForm.announcement,
  };
  assert.deepEqual(accessibilityProblems(combined), []);

  const html = renderNodes(combined.body);
  assert.match(html, /new checker skill/);
  assert.match(html, /unavailable for a single skill/i);

  // Never ask radio in the single-target form stays unchecked.
  const radios = collectElements(
    { tag: "root", attrs: {}, children: combined.body },
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
  assert.equal(radios.length, approvalChoices("skill").length);
  assert.equal(
    radios.some((radio) => radio.attrs.value === "never-ask"),
    false,
  );
});

test("handles empty target list and sanitizes untrusted display names", () => {
  const empty = buildApprovalChoiceDisambiguation([]);
  assert.equal(empty.entryCount, 0);
  assert.equal(empty.hasSharedDisplayNames, false);
  assert.deepEqual(empty.entries, []);
  const emptyView = approvalChoiceDisambiguationView([]);
  assert.deepEqual(accessibilityProblems(emptyView), []);
  assert.match(renderNodes(emptyView.body), /No approval targets to compare/);

  const unsafe = {
    reviewId: "rev-safe",
    scope: "organization",
    subjectId: "org:acme",
    subjectName: "Acme\u202e <script>alert(1)</script>",
    current: null,
  };
  const view = approvalChoiceDisambiguationView([unsafe]);
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /\u202e/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.deepEqual(accessibilityProblems(view), []);
});
