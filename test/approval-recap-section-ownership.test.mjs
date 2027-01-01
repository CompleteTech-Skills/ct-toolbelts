import assert from "node:assert/strict";
import test from "node:test";
import { approvalChoiceRecapSection } from "../packages/picker/src/approval-choice-recap.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function elements(node, predicate, found = []) {
  if (typeof node === "string") return found;
  if (predicate(node)) found.push(node);
  for (const child of node.children) elements(child, predicate, found);
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

test("composed recap sections own distinct headings and explain each proposal", () => {
  const entries = [
    {
      scope: "skill",
      scopeLabel: "Individual skill · first folder",
      subjectName: "Writer",
      setting: "one-time",
    },
    {
      scope: "belt",
      scopeLabel: "Project belt",
      subjectName: "Writer",
      setting: "never-ask",
    },
    {
      scope: "skill",
      scopeLabel: "Individual skill · second folder",
      subjectName: "Writer",
      setting: null,
    },
    {
      scope: "skill",
      scopeLabel: "Individual skill · old setting",
      subjectName: "Writer",
      setting: "never-ask",
    },
    {
      scope: "provider",
      scopeLabel: "Trusted provider",
      subjectName: "Writer",
      setting: "one-time-plus-updates",
    },
  ];
  const snapshot = structuredClone(entries);
  const first = approvalChoiceRecapSection(entries.slice(0, 3), {
    idPrefix: "current-review",
    heading: "Choices for this review",
  });
  const second = approvalChoiceRecapSection(entries.slice(3), {
    idPrefix: "proposed-review",
    heading: "Other proposed choices",
  });
  const rendered = renderNodes([first, second]);
  const root = { tag: "root", attrs: {}, children: [first, second] };
  const sections = elements(root, (node) => node.tag === "section");

  assert.equal(sections.length, 2);
  for (const section of sections) {
    const headingId = section.attrs["aria-labelledby"];
    const ownedHeadings = elements(
      section,
      (node) => node.tag === "h2" && node.attrs.id === headingId,
    );
    assert.equal(ownedHeadings.length, 1);
  }
  assert.deepEqual(
    sections.map((section) => section.attrs["aria-labelledby"]),
    [
      "approval-choice-recap-current-review-heading",
      "approval-choice-recap-proposed-review-heading",
    ],
  );
  assert.match(rendered, /Choices for this review/);
  assert.match(rendered, /Other proposed choices/);
  assert.match(rendered, /Individual skill · first folder: Writer/);
  assert.match(
    rendered,
    /One time\. Tool Belts asks again when this skill changes\./,
  );
  assert.match(rendered, /Project belt: Writer/);
  assert.match(
    rendered,
    /Never ask\. Tool Belts does not ask again, and it also downloads and loads new items from this belt\./,
  );
  assert.match(rendered, /No choice yet\. This entry is unanswered\./);
  assert.match(rendered, /Never ask is unavailable for an individual skill/);
  assert.match(
    rendered,
    /One time plus updates\. Updates to what you approve now load with a warning, and Tool Belts asks before anything new\./,
  );
  assert.deepEqual(entries, snapshot);
  assert.doesNotMatch(rendered, /<form\b|<button\b|<input\b|<select\b|<a\b/i);
});

test("keeps the existing one argument heading and validates section options", () => {
  const section = approvalChoiceRecapSection([]);
  assert.equal(
    section.attrs["aria-labelledby"],
    "approval-choice-recap-heading",
  );
  const heading = elements(section, (node) => node.tag === "h2")[0];
  assert.equal(heading.attrs.id, "approval-choice-recap-heading");
  assert.equal(textOf(heading), "Review proposed choices");

  for (const badOptions of [null, [], "prefix", 42]) {
    assert.throws(() => approvalChoiceRecapSection([], badOptions), TypeError);
  }
  for (const idPrefix of ["", "has space", "bad/slash", "<bad>", "-dash", 4]) {
    assert.throws(
      () => approvalChoiceRecapSection([], { idPrefix }),
      TypeError,
    );
  }
  for (const headingText of ["", "  ", "\u202e\u200f", "\u202e \u202e"]) {
    assert.throws(
      () => approvalChoiceRecapSection([], { heading: headingText }),
      TypeError,
    );
  }
});
