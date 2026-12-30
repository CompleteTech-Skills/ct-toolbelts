import assert from "node:assert/strict";
import test from "node:test";
import { approvalChoiceRecapSection } from "../packages/picker/src/approval-choice-recap.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

test("recap describes mixed proposals by scope, leaves unanswered and stale choices clear, and has no actions", () => {
  const section = approvalChoiceRecapSection([
    {
      scope: "belt",
      scopeLabel: "Project tools",
      subjectName: "Writer",
      setting: "never-ask",
    },
    {
      scope: "provider",
      scopeLabel: "Verified publisher",
      subjectName: "Writer",
      setting: "one-time-plus-updates",
    },
    {
      scope: "skill",
      scopeLabel: "Individual skill",
      subjectName: "Writer",
      setting: null,
    },
    {
      scope: "skill",
      scopeLabel: "Individual skill",
      subjectName: "Old skill choice",
      setting: "never-ask",
    },
  ]);
  const rendered = renderNodes([section]);

  assert.match(rendered, /Project tools: Writer/);
  assert.match(rendered, /Never ask/);
  assert.match(rendered, /downloads and loads new items from this belt/);
  assert.match(rendered, /Verified publisher: Writer/);
  assert.match(rendered, /Updates to what you approve now load with a warning/);
  assert.match(rendered, /Individual skill: Writer/);
  assert.match(rendered, /No choice yet/);
  assert.match(rendered, /Old skill choice/);
  assert.match(rendered, /Never ask is unavailable for an individual skill/);
  assert.doesNotMatch(rendered, /<form\b|<button\b|<input\b|<select\b|<a\b/i);
  assert.equal(rendered.includes("Project tools"), true);
  assert.equal(rendered.includes("Verified publisher"), true);
});

test("only never-ask proposals outside individual skills say they download new items", () => {
  const rendered = renderNodes([
    approvalChoiceRecapSection([
      {
        scope: "skill",
        scopeLabel: "Skill",
        subjectName: "A",
        setting: "one-time",
      },
      {
        scope: "organization",
        scopeLabel: "Organization",
        subjectName: "B",
        setting: "never-ask",
      },
    ]),
  ]);
  assert.match(rendered, /Organization: B.*downloads and loads new items/s);
  assert.match(rendered, /<strong>Skill: A<\/strong><p>One time\./);
});
