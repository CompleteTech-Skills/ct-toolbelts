import test from "node:test";
import assert from "node:assert/strict";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import { approvalCopyPrintableComparisonSection } from "../packages/picker/src/approval-copy-printable-comparison.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const broaderScopes = ["belt", "provider", "source", "organization"];

function elements(node, found = []) {
  if (typeof node === "string") return found;
  found.push(node);
  for (const child of node.children) elements(child, found);
  return found;
}

function plainText(html) {
  return html
    .replace(/<\/(?:th|td|tr|p|h2)>/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function rowBySetting(section, setting) {
  const table = elements(section).find((node) => node.tag === "table");
  const rows = table.children.flatMap((group) => group.children);
  return rows.find((row) => row.children[0]?.children[0] === setting);
}

test("compares every broader scope by setting and names unavailable skill choice", () => {
  for (const broaderScope of broaderScopes) {
    const section = approvalCopyPrintableComparisonSection({
      skillName: "Site check",
      broaderScope,
      broaderSubjectName: `Example ${broaderScope}`,
    });
    const rows = elements(section).filter((node) => node.tag === "tr");
    assert.deepEqual(
      rows.slice(1).map((row) => row.children[0].children[0]),
      ["one-time", "one-time-plus-updates", "never-ask"],
    );
    for (const setting of ["one-time", "one-time-plus-updates"]) {
      const row = rowBySetting(section, setting);
      assert.match(
        row.children[1].children[0],
        new RegExp(
          approvalChoices("skill").find((choice) => choice.setting === setting)
            .label,
        ),
      );
      assert.match(
        row.children[2].children[0],
        new RegExp(
          approvalChoices(broaderScope)
            .find((choice) => choice.setting === setting)
            .sentence.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        ),
      );
    }
    const never = rowBySetting(section, "never-ask");
    assert.match(
      never.children[1].children[0],
      /Not available for Skill “Site check”\./,
    );
    assert.match(
      never.children[2].children[0],
      /Never ask:.*downloads and loads new items/,
    );
  }
});

test("reversing columns keeps each setting explanation attached to its subject", () => {
  const section = approvalCopyPrintableComparisonSection({
    skillName: "Skill A",
    broaderScope: "belt",
    broaderSubjectName: "Belt B",
    columnOrder: ["broader", "skill"],
  });
  const rows = elements(section).filter((node) => node.tag === "tr");
  assert.match(rows[0].children[1].children[0], /belt “Belt B”/);
  assert.match(rows[0].children[2].children[0], /Skill “Skill A”/);
  const update = rowBySetting(section, "one-time-plus-updates");
  assert.match(
    update.children[1].children[0],
    /Updates to what you approve now load with a warning/,
  );
  assert.match(
    update.children[2].children[0],
    /Updates to this skill load with a warning/,
  );
});

test("plain text output explains updates and new downloads and contains no controls", () => {
  const longName = `A very long skill name ${"for careful comparison ".repeat(18)}`;
  const section = approvalCopyPrintableComparisonSection({
    skillName: longName,
    broaderScope: "organization",
    broaderSubjectName:
      "Organization with a deliberately long descriptive name",
  });
  const nodes = elements(section);
  assert.equal(
    nodes.some((node) =>
      ["input", "button", "form", "select"].includes(node.tag),
    ),
    false,
  );
  const text = plainText(renderNodes([section]));
  assert.ok(text.includes(longName.replace(/\s+/g, " ").trim()));
  assert.match(text, /An update changes a member you already approved/);
  assert.match(text, /A new member is a separate item that must be downloaded/);
  assert.match(text, /Not available for Skill/);
  assert.match(
    text,
    /does not select a choice, save a preference, or change permissions/,
  );
  assert.ok(
    text.indexOf("never-ask") < text.indexOf("Not available for Skill"),
  );
});

test("rejects invalid scopes, names, and duplicate column order", () => {
  for (const options of [
    { skillName: "Skill", broaderScope: "skill", broaderSubjectName: "Belt" },
    { skillName: "Skill", broaderScope: "belt", broaderSubjectName: " " },
    {
      skillName: "Skill",
      broaderScope: "belt",
      broaderSubjectName: "Belt",
      columnOrder: ["skill", "skill"],
    },
  ]) {
    assert.throws(
      () => approvalCopyPrintableComparisonSection(options),
      TypeError,
    );
  }
});
