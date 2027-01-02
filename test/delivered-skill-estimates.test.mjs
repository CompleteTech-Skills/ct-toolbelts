import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

test("estimates the visible skill delivery, retains it on unload, and resets", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "delivered-skill-estimate-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const folderPath = join(temporary, "cached-skill");
  await mkdir(join(folderPath, "references"), { recursive: true });
  const instructions = [
    "---",
    "name: field-notes",
    'description: "Plan a careful field study 🧭"',
    "---",
    "First, record the site and time.",
    "Then compare the observations across visits.",
    "Keep the raw notes unchanged.",
    "",
  ].join("\n");
  const reference = "Reference: use the Ω scale for the north transect.\n";
  await writeFile(join(folderPath, "SKILL.md"), instructions);
  await writeFile(join(folderPath, "references", "scale.txt"), reference);
  await writeFile(
    join(folderPath, "references", "unread.txt"),
    "unread fixture text\n",
  );

  const folder = {
    path: await realpath(folderPath),
    files: ["SKILL.md", "references/scale.txt", "references/unread.txt"],
    identity: {
      repository: "example/field-skills",
      folder: "field-notes",
      commit: "synthetic-cache-entry",
    },
  };
  const skill = await describeSkill("field-notes", folder);
  const reader = createSkillReader((name) => name === "field-notes");
  reader.add(skill);

  const events = [
    { kind: "skill", name: skill.name, event: "loaded", text: skill.shown },
  ];
  const fromSummary = contextUsage({ events });
  assert.equal(fromSummary.items[0].tokens, estimateItemSize(skill.shown));

  const deliveredInstructions = await reader.read(skill.name);
  events.push({
    kind: "skill",
    name: skill.name,
    event: "instructions-read",
    text: deliveredInstructions,
    textMode: "additional",
  });
  const afterInstructions = contextUsage({ events });
  assert.equal(
    afterInstructions.items[0].tokens,
    estimateItemSize(skill.shown + deliveredInstructions),
  );
  assert.equal(events.length, 2, "the unread reference has no usage event");

  const deliveredReference = await reader.read(
    skill.name,
    "references/scale.txt",
  );
  events.push({
    kind: "skill",
    name: skill.name,
    event: "instructions-read",
    text: deliveredReference,
    textMode: "additional",
  });
  const afterReference = contextUsage({ events });
  assert.equal(
    afterReference.items[0].tokens,
    estimateItemSize(skill.shown + deliveredInstructions + deliveredReference),
  );

  const repeatedReference = await reader.read(
    skill.name,
    "references/scale.txt",
  );
  assert.equal(repeatedReference, deliveredReference);
  events.push({
    kind: "skill",
    name: skill.name,
    event: "instructions-read",
    text: repeatedReference,
    textMode: "additional",
  });
  assert.equal(
    contextUsage({ events }).items[0].tokens,
    afterReference.items[0].tokens,
  );

  events.push({ kind: "skill", name: skill.name, event: "unloaded" });
  const afterUnload = contextUsage({ events });
  assert.equal(afterUnload.items[0].loaded, false);
  assert.equal(afterUnload.items[0].inContext, true);
  assert.equal(afterUnload.items[0].tokens, afterReference.items[0].tokens);

  assert.deepEqual(contextUsage({ events: [] }), {
    basis: "estimated",
    items: [],
  });
  const reported = [
    {
      kind: "skill",
      name: skill.name,
      tokens: 123,
      loaded: false,
      resident: false,
    },
  ];
  assert.deepEqual(contextUsage({ reported, events }).items, [
    {
      ...reported[0],
      charactersUntilNextToken: null,
      trailingCharactersToRemoveForOneToken: null,
    },
  ]);
  assert.equal(contextUsage({ reported, events }).basis, "reported");
});
