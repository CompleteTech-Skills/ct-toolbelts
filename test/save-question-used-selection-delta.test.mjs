import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerSaveQuestion,
  buildSaveQuestion,
} from "../packages/core/src/save-question.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareSaveQuestionUsedSelection,
  saveQuestionUsedSelectionDeltaView,
} from "../packages/picker/src/save-question-used-selection-delta.ts";

const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;
const COMMIT_1 = "1111111111111111111111111111111111111111";
const COMMIT_2 = "2222222222222222222222222222222222222222";

function makeSkill(name, repo, path, commit = COMMIT_1) {
  return { kind: "skill", name, repo, path, commit };
}

function makeTool(server, toolName, fingerprint = FP_A, extra = {}) {
  return {
    kind: "tool",
    server,
    package: `npm:@example/${server}@1.0.0`,
    tools: [{ name: toolName, fingerprint }],
    ...extra,
  };
}

function createRecordingLibrary() {
  const writes = [];
  return {
    writes,
    async put(text, origin) {
      writes.push({ text, origin });
      return {
        status: "stored",
        entry: { id: `saved-${writes.length}` },
      };
    },
  };
}

function reverseQuestion(question) {
  return {
    ...question,
    items: [...question.items].reverse(),
  };
}

function buildFixtureQuestion() {
  const candidates = [
    {
      ref: { kind: "skill", id: "skill-lint" },
      item: makeSkill("lint", "github.com/example/skills", "skills/lint"),
    },
    {
      ref: { kind: "skill", id: "skill-unused" },
      item: makeSkill("notes", "github.com/example/skills", "skills/notes"),
    },
    {
      ref: { kind: "tool", id: "tool-search-a" },
      item: makeTool("alpha", "search", FP_A),
    },
    {
      ref: { kind: "tool", id: "tool-search-b" },
      item: makeTool("beta", "search", FP_B),
    },
  ];
  const events = [
    { type: "use", item: { kind: "skill", id: "skill-lint" } },
    { type: "use", item: { kind: "tool", id: "tool-search-a" } },
  ];
  return buildSaveQuestion({
    candidates,
    events,
    job: "check repository",
    takenNames: [],
  });
}

test("returns empty delta and null summary view when selection matches initial used items", () => {
  const question = buildFixtureQuestion();
  const initialSelected = question.items
    .filter((item) => item.checked)
    .map((item) => ({ ...item.ref }));

  const delta = compareSaveQuestionUsedSelection(question, initialSelected);
  assert.equal(delta.hasChanges, false);
  assert.equal(delta.isEmptySelection, false);
  assert.equal(delta.initialCheckedCount, 2);
  assert.equal(delta.currentSelectedCount, 2);
  assert.deepEqual(delta.leftOutUsed, []);
  assert.deepEqual(delta.addedUnused, []);
  assert.equal(delta.summaryText, "");

  assert.equal(
    saveQuestionUsedSelectionDeltaView(question, initialSelected),
    null,
  );
  assert.equal(saveQuestionUsedSelectionDeltaView(question), null);
});

test("tracks toggling both directions and disappears when initial selection is restored", () => {
  const question = buildFixtureQuestion();
  const toggled = [
    { kind: "skill", id: "skill-unused" },
    { kind: "tool", id: "tool-search-a" },
    { kind: "tool", id: "tool-search-b" },
  ];

  const delta = compareSaveQuestionUsedSelection(question, toggled);
  assert.equal(delta.hasChanges, true);
  assert.equal(delta.isEmptySelection, false);
  assert.equal(delta.initialCheckedCount, 2);
  assert.equal(delta.currentSelectedCount, 3);
  assert.deepEqual(
    delta.leftOutUsed.map((item) => item.ref),
    [{ kind: "skill", id: "skill-lint" }],
  );
  assert.deepEqual(
    delta.addedUnused.map((item) => item.ref),
    [
      { kind: "tool", id: "tool-search-b" },
      { kind: "skill", id: "skill-unused" },
    ],
  );
  assert.match(delta.summaryText, /left out 1 used item/i);
  assert.match(delta.summaryText, /added 2 unused items/i);

  const view = saveQuestionUsedSelectionDeltaView(question, toggled);
  assert.ok(view);
  assert.equal(view.tag, "section");
  assert.equal(view.attrs.role, "status");
  assert.equal(view.attrs["aria-live"], "polite");
  assert.equal(view.attrs["aria-atomic"], "true");
  const html = renderNodes([view]);
  assert.match(html, /role="status"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /lint/);
  assert.match(html, /github\.com\/example\/skills\/skills\/lint/);
  assert.match(html, /beta\/search/);
  assert.doesNotMatch(html, /<button|<form|<input/i);

  const restored = [
    { kind: "tool", id: "tool-search-a" },
    { kind: "skill", id: "skill-lint" },
  ];
  const restoredDelta = compareSaveQuestionUsedSelection(question, restored);
  assert.equal(restoredDelta.hasChanges, false);
  assert.equal(saveQuestionUsedSelectionDeltaView(question, restored), null);
});

test("reports an explicit empty selection distinctly", () => {
  const question = buildFixtureQuestion();
  const delta = compareSaveQuestionUsedSelection(question, []);

  assert.equal(delta.hasChanges, true);
  assert.equal(delta.isEmptySelection, true);
  assert.equal(delta.initialCheckedCount, 2);
  assert.equal(delta.currentSelectedCount, 0);
  assert.equal(delta.leftOutUsed.length, 2);
  assert.deepEqual(delta.addedUnused, []);
  assert.match(delta.summaryText, /No items selected/i);
  assert.match(delta.summaryText, /left out 2 used items/i);

  const view = saveQuestionUsedSelectionDeltaView(question, []);
  assert.ok(view);
  const html = renderNodes([view]);
  assert.match(html, /No items selected/i);
});

test("compares strictly by typed ItemRef so same id with different kind never collides", () => {
  const question = buildSaveQuestion({
    candidates: [
      {
        ref: { kind: "skill", id: "shared-id" },
        item: makeSkill("helper", "github.com/example/a", "skills/helper"),
      },
      {
        ref: { kind: "tool", id: "shared-id" },
        item: makeTool("alpha", "helper", FP_A),
      },
    ],
    events: [{ type: "use", item: { kind: "skill", id: "shared-id" } }],
    job: "shared id test",
    takenNames: [],
  });

  const delta = compareSaveQuestionUsedSelection(question, [
    { kind: "tool", id: "shared-id" },
    { kind: "skill", id: "unknown-id" },
  ]);

  assert.equal(delta.hasChanges, true);
  assert.equal(delta.currentSelectedCount, 1);
  assert.deepEqual(
    delta.leftOutUsed.map((item) => item.ref),
    [{ kind: "skill", id: "shared-id" }],
  );
  assert.deepEqual(
    delta.addedUnused.map((item) => item.ref),
    [{ kind: "tool", id: "shared-id" }],
  );
});

test("produces identical delta when candidate order is reversed", () => {
  const question = buildFixtureQuestion();
  const reversed = reverseQuestion(question);
  const selected = [
    { kind: "skill", id: "skill-unused" },
    { kind: "tool", id: "tool-search-b" },
  ];

  const forwardDelta = compareSaveQuestionUsedSelection(question, selected);
  const reversedDelta = compareSaveQuestionUsedSelection(reversed, selected);

  assert.deepEqual(reversedDelta, forwardDelta);
});

test("distinguishes duplicate skill labels with folder context", () => {
  const question = {
    suggestedName: "dup-skills",
    choices: ["save", "not-now", "never-in-project"],
    items: [
      {
        ref: { kind: "skill", id: "dup-a" },
        label: "check",
        checked: true,
        item: makeSkill(
          "check",
          "github.com/example/repo",
          "skills/a",
          COMMIT_1,
        ),
      },
      {
        ref: { kind: "skill", id: "dup-b" },
        label: "check",
        checked: false,
        item: makeSkill(
          "check",
          "github.com/example/repo",
          "skills/b",
          COMMIT_2,
        ),
      },
    ],
  };

  const delta = compareSaveQuestionUsedSelection(question, [
    { kind: "skill", id: "dup-b" },
  ]);

  assert.equal(delta.leftOutUsed.length, 1);
  assert.equal(delta.addedUnused.length, 1);
  assert.match(
    delta.leftOutUsed[0].context,
    /github\.com\/example\/repo\/skills\/a/,
  );
  assert.match(
    delta.addedUnused[0].context,
    /github\.com\/example\/repo\/skills\/b/,
  );
  assert.notEqual(
    delta.leftOutUsed[0].displayLabel,
    delta.addedUnused[0].displayLabel,
  );
});

test("keeps each named tool separate even when the final belt groups them", async () => {
  const question = buildSaveQuestion({
    candidates: [
      {
        ref: { kind: "tool", id: "alpha-search" },
        item: makeTool("alpha", "search", FP_A),
      },
      {
        ref: { kind: "tool", id: "alpha-fetch" },
        item: makeTool("alpha", "fetch", FP_B),
      },
      {
        ref: { kind: "tool", id: "beta-search" },
        item: makeTool("beta", "search", FP_C),
      },
    ],
    events: [
      { type: "use", item: { kind: "tool", id: "alpha-search" } },
      { type: "use", item: { kind: "tool", id: "alpha-fetch" } },
    ],
    job: "grouped tools",
    takenNames: [],
  });

  const acceptedSelection = [
    { kind: "tool", id: "alpha-search" },
    { kind: "tool", id: "beta-search" },
  ];

  const delta = compareSaveQuestionUsedSelection(question, acceptedSelection);
  assert.deepEqual(
    delta.leftOutUsed.map((item) => item.displayLabel),
    ["alpha/fetch"],
  );
  assert.deepEqual(
    delta.addedUnused.map((item) => item.displayLabel),
    ["beta/search"],
  );

  // Summary never writes, even when passed a recording library is used separately.
  const library = createRecordingLibrary();
  assert.equal(library.writes.length, 0);

  const answer = await answerSaveQuestion(
    question,
    {
      choice: "save",
      name: question.suggestedName,
      selected: acceptedSelection,
    },
    library.put,
  );
  assert.equal(answer.status, "saved");
  assert.equal(library.writes.length, 1);

  const saved = JSON.parse(library.writes[0].text);
  assert.deepEqual(
    saved.items.map((item) => ({
      server: item.server,
      tools: item.tools.map((tool) => tool.name),
    })),
    [
      { server: "alpha", tools: ["search"] },
      { server: "beta", tools: ["search"] },
    ],
  );
});

test("adding a repeated local tool reports the one tool that would be saved", async () => {
  const ref = { kind: "tool", id: "a" };
  const candidate = {
    ref,
    item: makeTool("alpha", "read", FP_A, { package: undefined }),
  };
  const question = buildSaveQuestion({
    candidates: [candidate, candidate],
    events: [],
    takenNames: [],
  });
  const delta = compareSaveQuestionUsedSelection(question, [ref]);
  assert.equal(
    delta.summaryText,
    "Changes from used items: added 1 unused item (alpha/read).",
  );
  assert.equal(delta.currentSelectedCount, 1);
  assert.equal(delta.addedUnused.length, 1);
  const view = saveQuestionUsedSelectionDeltaView(question, [ref]);
  assert.match(renderNodes([view]), /<ul><li>alpha\/read<\/li><\/ul>/);

  const library = createRecordingLibrary();
  const answer = await answerSaveQuestion(
    question,
    { choice: "save", name: question.suggestedName, selected: [ref] },
    library.put,
  );
  assert.equal(answer.status, "saved");
  assert.deepEqual(JSON.parse(library.writes[0].text).items, [
    { kind: "tool", server: "alpha", tools: candidate.item.tools },
  ]);
});

test("an empty local row adds nothing to the named tools saved in either order", async () => {
  const ref = { kind: "tool", id: "alpha" };
  const empty = { kind: "tool", server: "alpha", tools: [] };
  const read = { ...empty, tools: [{ name: "read", fingerprint: FP_A }] };
  const candidates = [
    { ref, item: empty },
    { ref, item: read },
  ];
  for (const order of [candidates, candidates.toReversed()]) {
    const question = buildSaveQuestion({
      candidates: order,
      events: [],
      takenNames: [],
    });
    const library = createRecordingLibrary();
    const answer = await answerSaveQuestion(
      question,
      { choice: "save", name: question.suggestedName, selected: [ref] },
      library.put,
    );
    assert.equal(answer.status, "saved");
    const saved = readBelt(library.writes[0].text, "local");
    assert.equal(saved.ok, true);
    assert.deepEqual(saved.belt.items, [read]);

    const delta = compareSaveQuestionUsedSelection(question, [ref]);
    assert.equal(delta.currentSelectedCount, 1);
    assert.equal(
      delta.summaryText,
      "Changes from used items: added 1 unused item (alpha/read).",
    );
    assert.deepEqual(
      delta.addedUnused.map((item) => item.displayLabel),
      saved.belt.items.flatMap((item) =>
        item.tools.map((tool) => `${item.server}/${tool.name}`),
      ),
    );
  }
});

test("only named tools with the same typed reference and origin replace a server label", () => {
  const ref = { kind: "tool", id: "alpha" };
  const other = { kind: "belt", id: "alpha" };
  const read = makeTool("alpha", "read");
  const empty = { ...read, tools: [] };
  const question = buildSaveQuestion({
    candidates: [
      { ref, item: empty },
      { ref, item: read },
      { ref, item: { ...empty, package: undefined } },
      { ref: other, item: empty },
    ],
    events: [ref, other].map((item) => ({ type: "use", item })),
    takenNames: [],
  });
  for (const order of [question, reverseQuestion(question)]) {
    const delta = compareSaveQuestionUsedSelection(order, []);
    assert.equal(delta.initialCheckedCount, 3);
    assert.deepEqual(
      delta.leftOutUsed.map((item) => [item.ref, item.displayLabel]),
      [
        [ref, "alpha (local)"],
        [other, `alpha (${read.package})`],
        [ref, "alpha/read"],
      ],
    );
  }
});

test("omitting overlapping tool rows counts each name once within its reference", () => {
  const ref = { kind: "tool", id: "a" };
  const read = makeTool("alpha", "read");
  const write = makeTool("alpha", "write", FP_B);
  const question = buildSaveQuestion({
    candidates: [
      { ref, item: read },
      { ref, item: read },
      {
        ref,
        item: {
          ...write,
          tools: [...read.tools, ...write.tools, ...write.tools],
        },
      },
    ],
    events: [{ type: "use", item: ref }],
    takenNames: [],
  });
  const delta = compareSaveQuestionUsedSelection(question, []);
  assert.deepEqual(
    delta.leftOutUsed.map((item) => item.displayLabel),
    ["alpha/read", "alpha/write"],
  );
  assert.equal(delta.initialCheckedCount, 2);
  assert.equal(delta.currentSelectedCount, 0);
  assert.match(delta.summaryText, /left out 2 used items/);
  assert.deepEqual(
    compareSaveQuestionUsedSelection(reverseQuestion(question), []),
    delta,
  );
  assert.equal(
    compareSaveQuestionUsedSelection(question).currentSelectedCount,
    2,
  );
  assert.equal(saveQuestionUsedSelectionDeltaView(question, [ref]), null);
});

test("omitting two revisions of a used tool reports one omission in either candidate order", async () => {
  const read = { kind: "tool", id: "a" };
  const write = { kind: "tool", id: "b" };
  const local = { package: undefined };
  const candidates = [
    { ref: read, item: makeTool("alpha", "read", FP_A, local) },
    { ref: read, item: makeTool("alpha", "read", FP_B, local) },
    { ref: write, item: makeTool("alpha", "write", FP_C, local) },
  ];
  for (const order of [candidates, candidates.toReversed()]) {
    const question = buildSaveQuestion({
      candidates: order,
      events: [
        { type: "use", item: read },
        { type: "use", item: write },
      ],
      takenNames: [],
    });
    const delta = compareSaveQuestionUsedSelection(question, [write]);
    assert.equal(delta.initialCheckedCount, 2);
    assert.equal(delta.currentSelectedCount, 1);
    assert.deepEqual(
      delta.leftOutUsed.map((item) => item.displayLabel),
      ["alpha/read"],
    );
    assert.equal(
      delta.summaryText,
      "Changes from used items: left out 1 used item (alpha/read).",
    );

    const library = createRecordingLibrary();
    const save = (selected) =>
      answerSaveQuestion(
        question,
        { choice: "save", name: question.suggestedName, selected },
        library.put,
      );
    assert.equal((await save([read, write])).status, "invalid");
    assert.equal(library.writes.length, 0);
    assert.equal((await save([write])).status, "saved");
    assert.deepEqual(JSON.parse(library.writes[0].text).items, [
      {
        kind: "tool",
        server: "alpha",
        tools: [{ name: "write", fingerprint: FP_C }],
      },
    ]);
  }
});

test("adding tool revisions counts each name once per server origin", () => {
  const ref = { kind: "tool", id: "a" };
  const item = makeTool("alpha", "read");
  item.tools.push({ name: "read", fingerprint: FP_B });
  const question = buildSaveQuestion({
    candidates: [
      { ref, item },
      { ref, item: makeTool("alpha", "read", FP_C, { package: undefined }) },
    ],
    events: [],
    takenNames: [],
  });
  const delta = compareSaveQuestionUsedSelection(question, [ref]);
  assert.equal(delta.currentSelectedCount, 2);
  assert.deepEqual(
    delta.addedUnused.map((tool) => tool.displayLabel),
    ["alpha/read (local)", "alpha/read (npm:@example/alpha@1.0.0)"],
  );
});

for (const [field, origin] of [
  ["package", "npm:alpha@1.0.0"],
  ["url", "https://example.org/alpha"],
]) {
  test(`distinguishes a local tool ID from a matching ${field} in both candidate orders`, () => {
    const used = { kind: "tool", id: origin };
    const remote = { kind: "tool", id: "remote" };
    const local = makeTool("alpha", "read", FP_A, { package: undefined });
    const candidates = [
      { ref: used, item: local },
      { ref: { kind: "tool", id: "local-b" }, item: local },
      { ref: remote, item: { ...local, [field]: origin } },
    ];
    const left = `alpha/read (local) (tool ID ${origin})`;
    const added = `alpha/read (${origin})`;
    for (const order of [candidates, candidates.toReversed()]) {
      const question = buildSaveQuestion({
        candidates: order,
        events: [{ type: "use", item: used }],
        takenNames: [],
      });
      const delta = compareSaveQuestionUsedSelection(question, [remote]);
      assert.notEqual(
        delta.leftOutUsed[0].displayLabel,
        delta.addedUnused[0].displayLabel,
      );
      assert.equal(
        delta.summaryText,
        `Changes from used items: left out 1 used item (${left}); added 1 unused item (${added}).`,
      );
      const view = saveQuestionUsedSelectionDeltaView(question, [remote]);
      const html = renderNodes([view]);
      assert.ok(html.includes(`<p>${delta.summaryText}</p>`));
      assert.deepEqual(
        [...html.matchAll(/<li>(.*?)<\/li>/g)].map((match) => match[1]),
        [left, added],
      );
    }
  });
}

test("distinguishes references with the same ID and origin by kind", () => {
  const tool = { kind: "tool", id: "shared" };
  const belt = { kind: "belt", id: "shared" };
  const item = makeTool("alpha", "read");
  const question = buildSaveQuestion({
    candidates: [
      { ref: tool, item },
      { ref: belt, item },
    ],
    events: [{ type: "use", item: tool }],
    takenNames: [],
  });
  const delta = compareSaveQuestionUsedSelection(question, [belt]);
  assert.equal(
    delta.leftOutUsed[0].displayLabel,
    `alpha/read (${item.package}) (tool ID shared)`,
  );
  assert.equal(
    delta.addedUnused[0].displayLabel,
    `alpha/read (${item.package}) (belt ID shared)`,
  );
});

test("short and folder-qualified labels for one skill yield the same delta and view in either order", () => {
  const ref = { kind: "skill", id: "s" };
  const item = makeSkill(
    "example-skill",
    "github.com/example-org/skills",
    "skills/example-skill",
  );
  const build = (candidates) =>
    buildSaveQuestion({
      candidates,
      events: [{ type: "use", item: ref }],
      takenNames: [],
    });
  const candidate = { ref, item };
  const question = build([candidate]);
  const qualified = build([candidate, candidate]).items[0];
  assert.notEqual(question.items[0].label, qualified.label);
  question.items.push(qualified);

  const reversed = reverseQuestion(question);
  const delta = compareSaveQuestionUsedSelection(question, []);
  assert.equal(delta.initialCheckedCount, 1);
  assert.deepEqual(
    delta.leftOutUsed.map((skill) => skill.displayLabel),
    [`${item.name} (${item.repo}/${item.path})`],
  );
  assert.deepEqual(compareSaveQuestionUsedSelection(reversed, []), delta);
  const view = saveQuestionUsedSelectionDeltaView(question, []);
  assert.ok(view);
  assert.equal(
    renderNodes([saveQuestionUsedSelectionDeltaView(reversed, [])]),
    renderNodes([view]),
  );
});

test("a checked copy marks the repeated reference as used in either order", () => {
  const ref = { kind: "tool", id: "read" };
  const candidate = { ref, item: makeTool("alpha", "read") };
  const question = buildSaveQuestion({
    candidates: [candidate, candidate],
    events: [],
    takenNames: [],
  });
  question.items[1].checked = true;
  for (const order of [question, reverseQuestion(question)]) {
    const delta = compareSaveQuestionUsedSelection(order, []);
    assert.equal(delta.initialCheckedCount, 1);
    assert.deepEqual(
      delta.leftOutUsed.map((item) => item.displayLabel),
      ["alpha/read"],
    );
    assert.equal(saveQuestionUsedSelectionDeltaView(order), null);
  }
});

test("two commits of the same skill in one folder count as one selection", () => {
  const ref = { kind: "skill", id: "lint" };
  const question = buildSaveQuestion({
    candidates: [COMMIT_1, COMMIT_2].map((commit) => ({
      ref,
      item: makeSkill(
        "lint",
        "github.com/example/skills",
        "skills/lint",
        commit,
      ),
    })),
    events: [{ type: "use", item: ref }],
    takenNames: [],
  });
  const delta = compareSaveQuestionUsedSelection(question, []);
  assert.equal(delta.initialCheckedCount, 1);
  assert.deepEqual(
    delta.leftOutUsed.map((skill) => skill.displayLabel),
    ["lint — github.com/example/skills/skills/lint"],
  );
  assert.deepEqual(
    compareSaveQuestionUsedSelection(reverseQuestion(question), []),
    delta,
  );
});

test("repeated skills collapse while identical tools with different references stay separate", () => {
  const skill = {
    ref: { kind: "skill", id: "a" },
    item: makeSkill("lint", "github.com/example/skills", "skills/lint"),
  };
  const item = makeTool("alpha", "read", FP_A, { package: undefined });
  const first = { ref: { kind: "tool", id: "a" }, item };
  const second = { ref: { kind: "tool", id: "b" }, item };
  const question = buildSaveQuestion({
    candidates: [skill, skill, first, first, second],
    events: [{ type: "use", item: skill.ref }],
    takenNames: [],
  });
  const delta = compareSaveQuestionUsedSelection(question, [
    first.ref,
    second.ref,
  ]);
  assert.equal(delta.initialCheckedCount, 1);
  assert.equal(delta.leftOutUsed.length, 1);
  assert.equal(
    delta.leftOutUsed[0].displayLabel,
    "lint — github.com/example/skills/skills/lint",
  );
  assert.deepEqual(
    delta.addedUnused.map((tool) => tool.displayLabel),
    ["alpha/read (local) (tool ID a)", "alpha/read (local) (tool ID b)"],
  );
});

test("keeps individual tools separate when a single tool candidate lists multiple tools", () => {
  const question = {
    suggestedName: "multi-tool-entry",
    choices: ["save", "not-now", "never-in-project"],
    items: [
      {
        ref: { kind: "tool", id: "alpha-group" },
        label: "alpha/read",
        checked: true,
        item: {
          kind: "tool",
          server: "alpha",
          package: "npm:@example/alpha@1.0.0",
          tools: [
            { name: "read", fingerprint: FP_A },
            { name: "write", fingerprint: FP_B },
          ],
        },
      },
    ],
  };

  const delta = compareSaveQuestionUsedSelection(question, []);
  assert.equal(delta.hasChanges, true);
  assert.deepEqual(
    delta.leftOutUsed.map((item) => item.displayLabel),
    ["alpha/read", "alpha/write"],
  );
});

test("does not mutate the SaveQuestion or selected references", () => {
  const question = buildFixtureQuestion();
  const selected = [{ kind: "tool", id: "tool-search-b" }];
  const questionBefore = structuredClone(question);
  const selectedBefore = structuredClone(selected);

  const delta = compareSaveQuestionUsedSelection(question, selected);
  assert.equal(Object.isFrozen(delta), true);
  assert.equal(Object.isFrozen(delta.leftOutUsed), true);
  assert.equal(Object.isFrozen(delta.addedUnused), true);
  assert.deepEqual(question, questionBefore);
  assert.deepEqual(selected, selectedBefore);
});
