import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  previewSaveChoiceFile,
  previewSaveChoiceFileFromValues,
} from "../packages/picker/src/save-choice-file-preview.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

const ITEMS_MAX = schema.properties.items.maxItems;
const TOOLS_MAX = schema.$defs.toolServer.properties.tools.maxItems;

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const localValidator = ajv.compile(schema);
const portableValidator = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const COMMIT = "a".repeat(40);
const fingerprint = (n) => `sha256:${n.toString(16).padStart(64, "0")}`;

function makeSkillCandidate(index) {
  const name = `skill-${String(index).padStart(3, "0")}`;
  return {
    ref: { kind: "skill", id: `skill:${name}` },
    item: {
      kind: "skill",
      name,
      repo: "github.com/example-org/skills",
      path: `skills/${name}`,
      commit: COMMIT,
    },
  };
}

function makeToolCandidate(server, index, origin, fpSeed) {
  const toolName = `${server.replaceAll("-", "_")}_tool_${String(index).padStart(3, "0")}`;
  return {
    ref: { kind: "tool", id: `tool:${server}/${toolName}` },
    item: {
      kind: "tool",
      server,
      ...origin,
      tools: [{ name: toolName, fingerprint: fingerprint(fpSeed) }],
    },
  };
}

function expectedGroupedTools(candidates) {
  return candidates.map(({ item }) => item.tools[0]);
}

function assertValidPreview(
  preview,
  expectedSelected,
  expectedItems,
  { expectPortable, localOnlyIndices = [] },
) {
  assert.equal(preview.status, "ready");
  assert.equal(preview.version, "1.0.0");
  assert.deepEqual(preview.problems, []);
  assert.deepEqual(preview.selected, expectedSelected);
  assert.equal(typeof preview.text, "string");

  const document = JSON.parse(preview.text);
  assert.equal(
    localValidator(document),
    true,
    `local schema errors: ${JSON.stringify(localValidator.errors)}`,
  );
  assert.equal(
    localValidator.errors ?? null,
    null,
    "expected no local Ajv errors",
  );

  const portableValid = portableValidator(document);
  assert.equal(portableValid, expectPortable);
  if (expectPortable) {
    assert.equal(
      portableValidator.errors ?? null,
      null,
      "expected no portable Ajv errors",
    );
  } else {
    const errors = portableValidator.errors ?? [];
    for (const index of localOnlyIndices) {
      assert.ok(
        errors.some(
          (error) =>
            error.keyword === "anyOf" &&
            error.instancePath === `/items/${index}`,
        ),
        `expected portable origin error at /items/${index}, got ${JSON.stringify(errors)}`,
      );
    }
  }

  assert.deepEqual(document.items, expectedItems);
  return document;
}

function assertLimitFailure(
  preview,
  { expectedTarget, expectedField, expectedLimit, expectedInstancePath },
) {
  assert.equal(preview.status, "invalid");
  assert.equal(preview.version, null);
  assert.ok(
    preview.problems.some(
      (problem) =>
        problem.target === expectedTarget &&
        problem.field === expectedField &&
        problem.message === "List length is outside the allowed limit." &&
        problem.fix === `Use between 1 and ${expectedLimit} entries.`,
    ),
    `expected ${expectedField} limit problem, got ${JSON.stringify(preview.problems)}`,
  );

  // Known limitation in save-choice-file-preview.ts: when readBelt rejects a
  // grouped document after serialization, preview.text is still returned.
  // Verify that if text is exposed, strict Ajv rejects it on the same limit.
  if (preview.text !== null) {
    const document = JSON.parse(preview.text);
    assert.equal(localValidator(document), false);
    assert.ok(
      (localValidator.errors ?? []).some(
        (error) =>
          error.keyword === "maxItems" &&
          error.instancePath === expectedInstancePath &&
          error.params.limit === expectedLimit,
      ),
      `expected local maxItems=${expectedLimit} at ${expectedInstancePath}, got ${JSON.stringify(localValidator.errors)}`,
    );
    assert.equal(portableValidator(document), false);
    assert.ok(
      (portableValidator.errors ?? []).some(
        (error) =>
          error.keyword === "maxItems" &&
          error.instancePath === expectedInstancePath &&
          error.params.limit === expectedLimit,
      ),
      `expected portable maxItems=${expectedLimit} at ${expectedInstancePath}, got ${JSON.stringify(portableValidator.errors)}`,
    );
  }
}

test("grouped portable server crosses the tools limit and recovers on removal", async () => {
  const origin = { package: "npm:@example-org/grouped-pkg@1.2.3" };
  const tools = Array.from({ length: TOOLS_MAX + 1 }, (_, i) =>
    makeToolCandidate("grouped-pkg", i, origin, 1000 + i),
  );
  const question = buildSaveQuestion({
    candidates: tools,
    events: [],
    job: "grouped tools limit",
    takenNames: [],
  });

  const below = tools.slice(0, TOOLS_MAX - 1);
  const atLimit = tools.slice(0, TOOLS_MAX);
  const overLimit = tools;

  const belowPreview = await previewSaveChoiceFile(question, {
    name: "tools-below",
    selected: below.map(({ ref }) => ref),
  });
  assertValidPreview(
    belowPreview,
    below.map(({ ref }) => ref),
    [
      {
        kind: "tool",
        server: "grouped-pkg",
        tools: expectedGroupedTools(below),
        ...origin,
      },
    ],
    { expectPortable: true },
  );

  const atPreview = await previewSaveChoiceFile(question, {
    name: "tools-at",
    selected: atLimit.map(({ ref }) => ref),
  });
  assertValidPreview(
    atPreview,
    atLimit.map(({ ref }) => ref),
    [
      {
        kind: "tool",
        server: "grouped-pkg",
        tools: expectedGroupedTools(atLimit),
        ...origin,
      },
    ],
    { expectPortable: true },
  );

  const overPreview = await previewSaveChoiceFile(question, {
    name: "tools-over",
    selected: overLimit.map(({ ref }) => ref),
  });
  assertLimitFailure(overPreview, {
    expectedTarget: "item",
    expectedField: "items[0].tools",
    expectedLimit: TOOLS_MAX,
    expectedInstancePath: "/items/0/tools",
  });
  assert.equal(overPreview.problems.length, TOOLS_MAX + 1);
  assert.deepEqual(
    overPreview.problems.map((problem) => problem.ref),
    overLimit.map(({ ref }) => ref),
  );

  const recoveredPreview = await previewSaveChoiceFile(question, {
    name: "tools-recovered",
    selected: overLimit.slice(0, -1).map(({ ref }) => ref),
  });
  assertValidPreview(
    recoveredPreview,
    atLimit.map(({ ref }) => ref),
    [
      {
        kind: "tool",
        server: "grouped-pkg",
        tools: expectedGroupedTools(atLimit),
        ...origin,
      },
    ],
    { expectPortable: true },
  );
});

test("grouped local-only server crosses the tools limit alongside skills", async () => {
  const skills = [makeSkillCandidate(0), makeSkillCandidate(1)];
  const localTools = Array.from({ length: TOOLS_MAX + 1 }, (_, i) =>
    makeToolCandidate("local-only", i, {}, 2000 + i),
  );
  const question = buildSaveQuestion({
    candidates: [...skills, ...localTools],
    events: [],
    job: "local tools limit",
    takenNames: [],
  });

  const belowSelection = [...skills, ...localTools.slice(0, TOOLS_MAX - 1)];
  const atSelection = [...skills, ...localTools.slice(0, TOOLS_MAX)];
  const overSelection = [...skills, ...localTools];

  const belowPreview = await previewSaveChoiceFile(question, {
    name: "local-tools-below",
    selected: belowSelection.map(({ ref }) => ref),
  });
  assertValidPreview(
    belowPreview,
    belowSelection.map(({ ref }) => ref),
    [
      ...skills.map(({ item }) => item),
      {
        kind: "tool",
        server: "local-only",
        tools: expectedGroupedTools(localTools.slice(0, TOOLS_MAX - 1)),
      },
    ],
    { expectPortable: false, localOnlyIndices: [skills.length] },
  );

  const atPreview = await previewSaveChoiceFile(question, {
    name: "local-tools-at",
    selected: atSelection.map(({ ref }) => ref),
  });
  assertValidPreview(
    atPreview,
    atSelection.map(({ ref }) => ref),
    [
      ...skills.map(({ item }) => item),
      {
        kind: "tool",
        server: "local-only",
        tools: expectedGroupedTools(localTools.slice(0, TOOLS_MAX)),
      },
    ],
    { expectPortable: false, localOnlyIndices: [skills.length] },
  );

  const overPreview = await previewSaveChoiceFile(question, {
    name: "local-tools-over",
    selected: overSelection.map(({ ref }) => ref),
  });
  assertLimitFailure(overPreview, {
    expectedTarget: "item",
    expectedField: `items[${skills.length}].tools`,
    expectedLimit: TOOLS_MAX,
    expectedInstancePath: `/items/${skills.length}/tools`,
  });

  const recoveredPreview = await previewSaveChoiceFile(question, {
    name: "local-tools-recovered",
    selected: atSelection.map(({ ref }) => ref),
  });
  assertValidPreview(
    recoveredPreview,
    atSelection.map(({ ref }) => ref),
    [
      ...skills.map(({ item }) => item),
      {
        kind: "tool",
        server: "local-only",
        tools: expectedGroupedTools(localTools.slice(0, TOOLS_MAX)),
      },
    ],
    { expectPortable: false, localOnlyIndices: [skills.length] },
  );
});

test("many tools collapse into one server until one extra choice creates another server over items limit", async () => {
  const pkgOrigin = { package: "npm:@example-org/primary@2.0.0" };
  const urlOrigin = { url: "https://mcp.example.org/extra" };
  const skills = Array.from({ length: ITEMS_MAX - 1 }, (_, i) =>
    makeSkillCandidate(i),
  );
  const groupedTools = Array.from({ length: TOOLS_MAX }, (_, i) =>
    makeToolCandidate("primary", i, pkgOrigin, 3000 + i),
  );
  const extraServerTool = makeToolCandidate("extra", 0, urlOrigin, 4000);

  const question = buildSaveQuestion({
    candidates: [...skills, ...groupedTools, extraServerTool],
    events: [],
    job: "grouped items limit",
    takenNames: [],
  });

  const groupedServerItem = {
    kind: "tool",
    server: "primary",
    tools: expectedGroupedTools(groupedTools),
    ...pkgOrigin,
  };

  // Raw choice count is ITEMS_MAX - 2 + TOOLS_MAX (well above ITEMS_MAX),
  // but grouping produces ITEMS_MAX - 1 items.
  const belowSkills = skills.slice(0, ITEMS_MAX - 2);
  const belowSelection = [...belowSkills, ...groupedTools];
  assert.ok(belowSelection.length > ITEMS_MAX);
  const belowPreview = await previewSaveChoiceFile(question, {
    name: "items-below",
    selected: belowSelection.map(({ ref }) => ref),
  });
  const belowDoc = assertValidPreview(
    belowPreview,
    belowSelection.map(({ ref }) => ref),
    [...belowSkills.map(({ item }) => item), groupedServerItem],
    { expectPortable: true },
  );
  assert.equal(belowDoc.items.length, ITEMS_MAX - 1);

  // Exactly ITEMS_MAX items after collapsing TOOLS_MAX tools into one server.
  const atSelection = [...skills, ...groupedTools];
  const atPreview = await previewSaveChoiceFile(question, {
    name: "items-at",
    selected: atSelection.map(({ ref }) => ref),
  });
  const atDoc = assertValidPreview(
    atPreview,
    atSelection.map(({ ref }) => ref),
    [...skills.map(({ item }) => item), groupedServerItem],
    { expectPortable: true },
  );
  assert.equal(atDoc.items.length, ITEMS_MAX);

  // A single extra choice on a new server pushes grouped items to ITEMS_MAX + 1.
  const overSelection = [...atSelection, extraServerTool];
  const overPreview = await previewSaveChoiceFile(question, {
    name: "items-over",
    selected: overSelection.map(({ ref }) => ref),
  });
  assertLimitFailure(overPreview, {
    expectedTarget: "selection",
    expectedField: "items",
    expectedLimit: ITEMS_MAX,
    expectedInstancePath: "/items",
  });

  // Form-values preview agrees with state preview at and over the limit.
  const atValuesPreview = await previewSaveChoiceFileFromValues(question, {
    name: ["items-at-values"],
    selected: atSelection.map((_, i) => String(i)),
  });
  assert.equal(atValuesPreview.status, "ready");
  assert.equal(JSON.parse(atValuesPreview.text).items.length, ITEMS_MAX);
  assert.equal(localValidator(JSON.parse(atValuesPreview.text)), true);

  const overValuesPreview = await previewSaveChoiceFileFromValues(question, {
    name: ["items-over-values"],
    selected: overSelection.map((_, i) => String(i)),
  });
  assertLimitFailure(overValuesPreview, {
    expectedTarget: "selection",
    expectedField: "items",
    expectedLimit: ITEMS_MAX,
    expectedInstancePath: "/items",
  });

  // Removing the offending extra server choice restores a valid preview.
  const recoveredPreview = await previewSaveChoiceFile(question, {
    name: "items-recovered",
    selected: atSelection.map(({ ref }) => ref),
  });
  assertValidPreview(
    recoveredPreview,
    atSelection.map(({ ref }) => ref),
    [...skills.map(({ item }) => item), groupedServerItem],
    { expectPortable: true },
  );
});

test("varying skill count independently crosses the items limit with mixed portable and local-only servers", async () => {
  const urlOrigin = { url: "https://mcp.example.org/docs" };
  const skills = Array.from({ length: ITEMS_MAX - 1 }, (_, i) =>
    makeSkillCandidate(i),
  );
  const urlTools = Array.from({ length: 5 }, (_, i) =>
    makeToolCandidate("docs-mcp", i, urlOrigin, 5000 + i),
  );
  const localTools = Array.from({ length: 3 }, (_, i) =>
    makeToolCandidate("local-bridge", i, {}, 6000 + i),
  );

  const question = buildSaveQuestion({
    candidates: [...skills, ...urlTools, ...localTools],
    events: [],
    job: "skills with mixed servers",
    takenNames: [],
  });

  const serverItems = [
    {
      kind: "tool",
      server: "docs-mcp",
      tools: expectedGroupedTools(urlTools),
      ...urlOrigin,
    },
    {
      kind: "tool",
      server: "local-bridge",
      tools: expectedGroupedTools(localTools),
    },
  ];

  // ITEMS_MAX - 3 skills + 2 grouped servers = ITEMS_MAX - 1 items.
  const belowSkills = skills.slice(0, ITEMS_MAX - 3);
  const belowSelection = [...belowSkills, ...urlTools, ...localTools];
  const belowPreview = await previewSaveChoiceFile(question, {
    name: "mixed-below",
    selected: belowSelection.map(({ ref }) => ref),
  });
  assertValidPreview(
    belowPreview,
    belowSelection.map(({ ref }) => ref),
    [...belowSkills.map(({ item }) => item), ...serverItems],
    { expectPortable: false, localOnlyIndices: [belowSkills.length + 1] },
  );

  // ITEMS_MAX - 2 skills + 2 grouped servers = ITEMS_MAX items.
  const atSkills = skills.slice(0, ITEMS_MAX - 2);
  const atSelection = [...atSkills, ...urlTools, ...localTools];
  const atPreview = await previewSaveChoiceFile(question, {
    name: "mixed-at",
    selected: atSelection.map(({ ref }) => ref),
  });
  const atDoc = assertValidPreview(
    atPreview,
    atSelection.map(({ ref }) => ref),
    [...atSkills.map(({ item }) => item), ...serverItems],
    { expectPortable: false, localOnlyIndices: [atSkills.length + 1] },
  );
  assert.equal(atDoc.items.length, ITEMS_MAX);

  // ITEMS_MAX - 1 skills + 2 grouped servers = ITEMS_MAX + 1 items.
  const overSelection = [...skills, ...urlTools, ...localTools];
  const overPreview = await previewSaveChoiceFile(question, {
    name: "mixed-over",
    selected: overSelection.map(({ ref }) => ref),
  });
  assertLimitFailure(overPreview, {
    expectedTarget: "selection",
    expectedField: "items",
    expectedLimit: ITEMS_MAX,
    expectedInstancePath: "/items",
  });

  // Removing the extra skill restores a valid local preview at ITEMS_MAX.
  const recoveredPreview = await previewSaveChoiceFile(question, {
    name: "mixed-recovered",
    selected: atSelection.map(({ ref }) => ref),
  });
  assertValidPreview(
    recoveredPreview,
    atSelection.map(({ ref }) => ref),
    [...atSkills.map(({ item }) => item), ...serverItems],
    { expectPortable: false, localOnlyIndices: [atSkills.length + 1] },
  );
});
