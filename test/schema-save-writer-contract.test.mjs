import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import {
  answerSaveQuestion,
  buildSaveQuestion,
} from "../packages/core/src/save-question.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const rootValidator = ajv.compile(schema);
const portableValidator = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const fingerprint = (digit) => `sha256:${digit.repeat(64)}`;
const savedAt = "2026-12-30T10:00:00.000Z";

test("answerSaveQuestion writes documents compatible with both schema modes", async () => {
  const packageToolA = {
    kind: "tool",
    server: "package-tools",
    package: "npm:@example/package-tools@1.2.3",
    tools: [{ name: "check_page", fingerprint: fingerprint("a") }],
  };
  const packageToolB = {
    kind: "tool",
    server: "package-tools",
    package: "npm:@example/package-tools@1.2.3",
    tools: [{ name: "read_meta", fingerprint: fingerprint("b") }],
  };
  const localTool = {
    kind: "tool",
    server: "local-tools",
    tools: [{ name: "inspect_page", fingerprint: fingerprint("c") }],
  };
  const skill = {
    kind: "skill",
    name: "site-review",
    repo: "github.com/example/skills",
    path: "skills/site-review",
    commit: "d".repeat(40),
    found_on: ["skills.sh"],
  };
  const candidates = [
    { ref: { kind: "tool", id: "tool:check_page" }, item: packageToolA },
    { ref: { kind: "tool", id: "tool:read_meta" }, item: packageToolB },
    { ref: { kind: "tool", id: "tool:inspect_page" }, item: localTool },
    { ref: { kind: "skill", id: "skill:site-review" }, item: skill },
  ];
  const question = buildSaveQuestion({
    candidates,
    events: [
      {
        type: "use",
        item: { kind: "tool", id: "tool:check_page" },
        time: savedAt,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "tool", id: "tool:read_meta" },
        time: savedAt,
        round: 1,
      },
    ],
    takenNames: [],
  });

  assert.deepEqual(
    question.items.map(({ checked }) => checked),
    [true, true, false, false],
  );

  let capturedText;
  const result = await answerSaveQuestion(
    question,
    {
      choice: "save",
      name: "writer-contract",
      selected: candidates.map(({ ref }) => ref),
    },
    async (text, origin) => {
      capturedText = text;
      assert.equal(origin, "saved");
      return {
        status: "stored",
        entry: {
          id: "e".repeat(64),
          origin,
          storedAt: savedAt,
          name: "writer-contract",
          version: "1.0.0",
          text,
        },
      };
    },
  );

  assert.deepEqual(result, { status: "saved", id: "e".repeat(64) });
  assert.equal(typeof capturedText, "string");
  const document = JSON.parse(capturedText);
  assert.equal(rootValidator(document), true);
  assert.equal(portableValidator(document), false);
  assert.deepEqual(
    [
      ...new Set(
        portableValidator.errors.map(({ instancePath }) => instancePath),
      ),
    ],
    ["/items/1", "/items/1/kind"],
  );
  assert.deepEqual(document.items, [
    {
      kind: "tool",
      server: "package-tools",
      tools: [
        { name: "check_page", fingerprint: fingerprint("a") },
        { name: "read_meta", fingerprint: fingerprint("b") },
      ],
      package: "npm:@example/package-tools@1.2.3",
    },
    {
      kind: "tool",
      server: "local-tools",
      tools: [{ name: "inspect_page", fingerprint: fingerprint("c") }],
    },
    skill,
  ]);

  const missingNestedRequiredField = structuredClone(document);
  delete missingNestedRequiredField.items[0].tools[0].fingerprint;
  assert.equal(rootValidator(missingNestedRequiredField), false);
  assert.ok(
    rootValidator.errors.some(
      ({ instancePath, keyword, params }) =>
        instancePath === "/items/0/tools/0" &&
        keyword === "required" &&
        params.missingProperty === "fingerprint",
    ),
  );
});
