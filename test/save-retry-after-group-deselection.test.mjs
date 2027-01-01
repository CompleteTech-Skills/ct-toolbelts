import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import {
  applySaveSelectionKeyboardGroup,
  SAVE_SELECTION_GROUP_FIELD,
  saveSelectionKeyboardGroupsView,
} from "../packages/picker/src/save-selection-keyboard-groups.ts";

const time = "2026-12-30T10:00:00.000Z";

function makeQuestion() {
  const skill = {
    kind: "skill",
    name: "site-audit",
    repo: "github.com/example/skills",
    path: "skills/site-audit",
    commit: "a".repeat(40),
    found_on: ["skills.sh"],
  };
  const candidates = [
    {
      ref: { kind: "skill", id: "skill:audit" },
      item: skill,
    },
    ...[
      ["alpha", "search", "1"],
      ["alpha", "inspect", "2"],
      ["beta", "search", "3"],
      ["beta", "inspect", "4"],
    ].map(([server, name, digit]) => ({
      ref: { kind: "tool", id: `${server}:${name}` },
      item: {
        kind: "tool",
        server,
        package: `npm:@example/${server}-tools@1.0.0`,
        tools: [{ name, fingerprint: `sha256:${digit.repeat(64)}` }],
      },
    })),
  ];
  const used = new Set(["skill:audit", "alpha:search", "beta:inspect"]);
  return buildSaveQuestion({
    candidates,
    events: candidates.flatMap(({ ref }) => {
      const load = {
        type: "load",
        item: ref,
        cause: "user",
        time,
        round: 1,
      };
      return used.has(ref.id)
        ? [load, { type: "use", item: ref, time, round: 1 }]
        : [load];
    }),
    job: "Audit a site",
    takenNames: [],
  });
}

function readControls(html) {
  return [...html.matchAll(/<label><input\b([^>]*)>([\s\S]*?)<\/label>/g)]
    .map(([, attrs, label]) => {
      if (
        !attrs.includes('type="checkbox"') ||
        !attrs.includes('name="selected"')
      ) {
        return null;
      }
      const value = attrs.match(/\bvalue="([^"]+)"/)?.[1];
      assert.ok(value !== undefined, `Checkbox is missing its value: ${attrs}`);
      return {
        value,
        checked: /\bchecked\b/.test(attrs),
        label: label.replace(/<[^>]+>/g, "").trim(),
      };
    })
    .filter(Boolean);
}

function visibleAttribution(html) {
  const section = html.match(
    /<section aria-label="Save attribution preview">([\s\S]*?)<p>Discovery sites are informational labels/,
  )?.[1];
  assert.ok(section, "Expected the save attribution preview");
  return [...section.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/g)]
    .filter(([, attrs]) => !/\bhidden\b/.test(attrs))
    .map(([, , body]) => body.replace(/<[^>]+>/g, "").trim());
}

function saveValues(name, selected, choice = "save") {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: [choice],
    name: [name],
    selected,
  };
}

function selectEditedRows(q) {
  const initialHtml = renderPage(saveSelectionKeyboardGroupsView(q));
  const initial = readControls(initialHtml);
  assert.deepEqual(
    initial.map(({ value, checked }) => [value, checked]),
    [
      ["0", true],
      ["1", true],
      ["2", false],
      ["3", false],
      ["4", true],
    ],
  );
  assert.match(initialHtml, /Clear alpha tools/);
  assert.match(initialHtml, /Clear beta tools/);
  assert.match(initial[1].label, /alpha\/search/);
  assert.match(initial[3].label, /beta\/search/);

  const groupEdit = applySaveSelectionKeyboardGroup(q, {
    [SAVE_SELECTION_GROUP_FIELD]: ["server:alpha:clear"],
  });
  assert.ok(groupEdit);
  assert.equal(groupEdit.selectedCount, 0);
  assert.equal(groupEdit.totalCount, 2);
  assert.match(
    groupEdit.announcement,
    /0 of 2 selected.*2 of 5 items selected overall/,
  );

  // The user checks beta/search individually after clearing the alpha group.
  const selectedRefs = new Set(
    groupEdit.state.selected.map((ref) => `${ref.kind}\0${ref.id}`),
  );
  selectedRefs.add(`${q.items[3].ref.kind}\0${q.items[3].ref.id}`);
  const selected = q.items.flatMap((item, index) =>
    selectedRefs.has(`${item.ref.kind}\0${item.ref.id}`) ? [String(index)] : [],
  );
  assert.deepEqual(selected, ["0", "3", "4"]);
  return selected;
}

function conflictWriter(calls) {
  return async (text, origin) => {
    calls.push({ text, origin });
    return { status: "exists" };
  };
}

for (const outcome of ["retry", "not now"]) {
  test(`edited group selection survives a name conflict and ${outcome}`, async () => {
    const q = makeQuestion();
    const selected = selectEditedRows(q);
    const calls = [];
    const failed = await submitSaveQuestion(
      q,
      saveValues("audit-site", selected),
      conflictWriter(calls),
    );
    assert.equal(failed.result.status, "name-taken");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].origin, "saved");

    const conflictHtml = renderPage(failed.view);
    const controls = readControls(conflictHtml);
    assert.deepEqual(
      controls.filter(({ checked }) => checked).map(({ value }) => value),
      selected,
    );
    assert.match(conflictHtml, /That belt name is already taken\./);
    assert.match(conflictHtml, /Used in this session/);
    assert.match(conflictHtml, /Unused in this session/);
    assert.deepEqual(visibleAttribution(conflictHtml), [
      "site-audit — github.com/example/skills / skills/site-audit",
      "beta (search)",
      "beta (inspect)",
    ]);

    if (outcome === "retry") {
      let savedText;
      const saved = await submitSaveQuestion(
        q,
        saveValues(
          "audit-site-revised",
          controls.filter(({ checked }) => checked).map(({ value }) => value),
        ),
        async (text, origin) => {
          calls.push({ text, origin });
          savedText = text;
          return {
            status: "stored",
            entry: { id: "b".repeat(64), origin, text },
          };
        },
      );
      assert.equal(saved.result.status, "saved");
      assert.equal(calls.length, 2);
      const parsed = readBelt(savedText, "local");
      assert.equal(parsed.ok, true);
      assert.equal(parsed.belt.name, "audit-site-revised");
      assert.deepEqual(parsed.belt.items, [
        q.items[0].item,
        {
          kind: "tool",
          server: "beta",
          package: "npm:@example/beta-tools@1.0.0",
          tools: [q.items[3].item.tools[0], q.items[4].item.tools[0]],
        },
      ]);
    } else {
      const dismissed = await submitSaveQuestion(
        q,
        saveValues(
          "audit-site",
          controls.filter(({ checked }) => checked).map(({ value }) => value),
          "not-now",
        ),
        async (text, origin) => {
          calls.push({ text, origin });
          throw new Error("Not now must not write");
        },
      );
      assert.equal(dismissed.result.status, "not-saved");
      assert.equal(calls.length, 1);
    }
  });
}
