import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parseBeltSource, readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerSaveQuestion,
  buildSaveQuestion,
} from "../packages/core/src/save-question.ts";
import {
  answerBeltUpdate,
  beltUpdateDestination,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";
import { buildBeltList } from "../packages/core/src/belt-list.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateLocalSchema = ajv.compile(schema);
const validatePortableSchema = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

function validateBelt(belt, validateSchema) {
  if (!validateSchema(belt)) return false;
  for (const item of belt.items) {
    if (item.kind === "tool" && item.url !== undefined) {
      try {
        new URL(item.url);
      } catch {
        return false;
      }
    }
  }
  return true;
}

const fp = (digit) => `sha256:${digit.repeat(64)}`;
const savedAt = "2026-12-30T10:00:00.000Z";

// Legal values matching ^[a-zA-Z0-9][a-zA-Z0-9._-]*$ that unquoted YAML 1.2 coerces.
const AMBIGUOUS_NAMES = [
  { raw: "true", unquotedType: "boolean", unquotedValue: true },
  { raw: "True", unquotedType: "boolean", unquotedValue: true },
  { raw: "TRUE", unquotedType: "boolean", unquotedValue: true },
  { raw: "false", unquotedType: "boolean", unquotedValue: false },
  { raw: "False", unquotedType: "boolean", unquotedValue: false },
  { raw: "FALSE", unquotedType: "boolean", unquotedValue: false },
  { raw: "null", unquotedType: "object", unquotedValue: null },
  { raw: "Null", unquotedType: "object", unquotedValue: null },
  { raw: "NULL", unquotedType: "object", unquotedValue: null },
  { raw: "0", unquotedType: "number", unquotedValue: 0 },
  { raw: "007", unquotedType: "number", unquotedValue: 7 },
  { raw: "123", unquotedType: "number", unquotedValue: 123 },
  { raw: "1.23", unquotedType: "number", unquotedValue: 1.23 },
  { raw: "1e5", unquotedType: "number", unquotedValue: 100000 },
  { raw: "0x1f", unquotedType: "number", unquotedValue: 31 },
  { raw: "0o77", unquotedType: "number", unquotedValue: 63 },
];

// Legal description / task strings that unquoted YAML 1.2 coerces.
const AMBIGUOUS_FREE_TEXT = [
  "true",
  "True",
  "TRUE",
  "false",
  "False",
  "FALSE",
  "null",
  "Null",
  "NULL",
  "~",
  "0",
  "007",
  "42",
  "-1",
  "+1",
  "1.5",
  "1e3",
  "0x10",
  "0o10",
  ".inf",
  ".nan",
];

// All-digit commits including leading zeroes (40-digit SHA-1 and 64-digit SHA-256).
const ALL_DIGIT_COMMITS = [
  "0000000000000000000000000000000000000000",
  "0012345678901234567890123456789012345678",
  "0000000000000000000000000000000000000000000000000000000000000042",
];

const makeSkill = (name, path, commit) => ({
  kind: "skill",
  name,
  repo: "github.com/example-org/sample-skills",
  path,
  commit,
});

const makePackageTool = (server, toolName, digit = "a") => ({
  kind: "tool",
  server,
  package: "npm:@example-org/site-tools@1.2.3",
  tools: [{ name: toolName, fingerprint: fp(digit) }],
});

const makeLocalTool = (server, toolName, digit = "c") => ({
  kind: "tool",
  server,
  tools: [{ name: toolName, fingerprint: fp(digit) }],
});

function assertPortableValid(belt, label) {
  assert.equal(
    validateBelt(belt, validateLocalSchema),
    true,
    `local: ${label}`,
  );
  assert.equal(
    validateBelt(belt, validatePortableSchema),
    true,
    `portable: ${label}`,
  );
}

function assertLocalOnly(belt, label) {
  assert.equal(
    validateBelt(belt, validateLocalSchema),
    true,
    `local: ${label}`,
  );
  assert.equal(
    validateBelt(belt, validatePortableSchema),
    false,
    `portable must reject addressless server: ${label}`,
  );
  assert.ok(
    validatePortableSchema.errors?.some((error) =>
      error.instancePath.startsWith("/items/"),
    ),
    `portable errors should target an item: ${label}`,
  );
}

test("answerSaveQuestion round-trips YAML-ambiguous names and all-digit commits", async () => {
  for (const { raw: name } of AMBIGUOUS_NAMES) {
    const skillItems = ALL_DIGIT_COMMITS.map((commit, index) =>
      makeSkill(name, `skills/s-${index}`, commit),
    );
    const packageTool = makePackageTool(name, name, "a");
    const candidates = [
      ...skillItems.map((item, index) => ({
        ref: { kind: "skill", id: `skill:${index}` },
        item,
      })),
      { ref: { kind: "tool", id: "tool:pkg" }, item: packageTool },
    ];
    const question = buildSaveQuestion({
      candidates,
      events: [],
      takenNames: [],
    });

    let capturedText;
    const result = await answerSaveQuestion(
      question,
      {
        choice: "save",
        name,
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
            name,
            version: "1.0.0",
            text,
          },
        };
      },
    );

    assert.equal(result.status, "saved", `name=${name}`);
    assert.equal(typeof capturedText, "string");

    const localRead = readBelt(capturedText, "local");
    const portableRead = readBelt(capturedText, "portable");
    assert.equal(localRead.ok, true, `readBelt local failed for ${name}`);
    assert.equal(portableRead.ok, true, `readBelt portable failed for ${name}`);

    assert.equal(typeof localRead.belt.name, "string");
    assert.strictEqual(localRead.belt.name, name);
    assert.deepStrictEqual(portableRead.belt, localRead.belt);

    for (let i = 0; i < ALL_DIGIT_COMMITS.length; i++) {
      const skill = localRead.belt.items[i];
      assert.equal(skill.kind, "skill");
      assert.equal(typeof skill.name, "string");
      assert.strictEqual(skill.name, name);
      assert.equal(typeof skill.commit, "string");
      assert.strictEqual(skill.commit, ALL_DIGIT_COMMITS[i]);
    }

    const tool = localRead.belt.items[ALL_DIGIT_COMMITS.length];
    assert.equal(tool.kind, "tool");
    assert.equal(typeof tool.server, "string");
    assert.strictEqual(tool.server, name);
    assert.equal(typeof tool.tools[0].name, "string");
    assert.strictEqual(tool.tools[0].name, name);

    assertPortableValid(localRead.belt, `answerSaveQuestion ${name}`);
  }
});

test("answerSaveQuestion allows an addressless server in local mode only", async () => {
  const localTool = makeLocalTool("007", "null", "c");
  const skill = makeSkill("false", "skills/local-only", ALL_DIGIT_COMMITS[0]);
  const candidates = [
    { ref: { kind: "tool", id: "tool:local" }, item: localTool },
    { ref: { kind: "skill", id: "skill:one" }, item: skill },
  ];
  const question = buildSaveQuestion({
    candidates,
    events: [],
    takenNames: [],
  });

  let capturedText;
  const result = await answerSaveQuestion(
    question,
    {
      choice: "save",
      name: "true",
      selected: candidates.map(({ ref }) => ref),
    },
    async (text, origin) => {
      capturedText = text;
      return {
        status: "stored",
        entry: {
          id: "f".repeat(64),
          origin,
          storedAt: savedAt,
          name: "true",
          version: "1.0.0",
          text,
        },
      };
    },
  );

  assert.equal(result.status, "saved");
  const localRead = readBelt(capturedText, "local");
  const portableRead = readBelt(capturedText, "portable");
  assert.equal(localRead.ok, true);
  assert.equal(portableRead.ok, false);
  assert.strictEqual(localRead.belt.name, "true");
  assert.strictEqual(localRead.belt.items[0].server, "007");
  assert.strictEqual(localRead.belt.items[0].tools[0].name, "null");
  assert.strictEqual(localRead.belt.items[1].name, "false");
  assert.strictEqual(localRead.belt.items[1].commit, ALL_DIGIT_COMMITS[0]);
  assertLocalOnly(localRead.belt, "answerSaveQuestion addressless");
});

test("beltUpdateDestination and answerBeltUpdate preserve ambiguous scalar strings", async () => {
  const originalBelt = {
    format_version: 1,
    name: "null",
    version: "1.0.0",
    description: "007",
    license: "true",
    tasks: AMBIGUOUS_FREE_TEXT.slice(0, 20),
    category: "false",
    items: [makeSkill("007", "skills/zero", ALL_DIGIT_COMMITS[1])],
  };
  const addedLocalTool = makeLocalTool("true", "007", "b");
  const entry = {
    id: "1".repeat(64),
    origin: "saved",
    storedAt: savedAt,
    name: originalBelt.name,
    version: originalBelt.version,
    text: JSON.stringify(originalBelt, null, 2),
  };

  const offer = offerBeltUpdate(entry, originalBelt, [addedLocalTool]);
  assert.ok(offer);

  // Update in place (local belt with addressless server).
  const preview = beltUpdateDestination(offer, originalBelt);
  const localRead = readBelt(preview.text, "local");
  const portableRead = readBelt(preview.text, "portable");
  assert.equal(localRead.ok, true);
  assert.equal(portableRead.ok, false);
  assert.strictEqual(localRead.belt.name, "null");
  assert.strictEqual(localRead.belt.description, "007");
  assert.strictEqual(localRead.belt.license, "true");
  assert.strictEqual(localRead.belt.category, "false");
  assert.deepStrictEqual(
    localRead.belt.tasks,
    AMBIGUOUS_FREE_TEXT.slice(0, 20),
  );
  for (const task of localRead.belt.tasks) {
    assert.equal(typeof task, "string");
  }
  assert.strictEqual(localRead.belt.items[0].commit, ALL_DIGIT_COMMITS[1]);
  assert.strictEqual(localRead.belt.items[1].server, "true");
  assert.strictEqual(localRead.belt.items[1].tools[0].name, "007");
  assertLocalOnly(localRead.belt, "beltUpdateDestination addressless");

  // Save as new with portable items and the remaining ambiguous task ".nan".
  const portableBelt = {
    ...originalBelt,
    description: ".nan",
    tasks: [AMBIGUOUS_FREE_TEXT[20]],
  };
  const portableEntry = {
    ...entry,
    text: JSON.stringify(portableBelt, null, 2),
  };
  const portableOffer = offerBeltUpdate(portableEntry, portableBelt, [
    makePackageTool("0x1f", "0o77", "d"),
  ]);
  assert.ok(portableOffer);

  let storedText;
  const saved = await answerBeltUpdate({
    offer: portableOffer,
    belt: portableBelt,
    answer: { choice: "save-as-new", name: "007" },
    library: {
      async get() {
        return undefined;
      },
      async put(text, origin) {
        storedText = text;
        return {
          status: "stored",
          entry: {
            id: "2".repeat(64),
            origin,
            storedAt: savedAt,
            name: "007",
            version: "1.0.0",
            text,
          },
        };
      },
      async replaceIfUnchanged() {
        throw new Error("unexpected replaceIfUnchanged");
      },
    },
  });

  assert.equal(saved.status, "saved");
  const roundTripped = readBelt(storedText, "portable");
  assert.equal(roundTripped.ok, true);
  assert.strictEqual(roundTripped.belt.name, "007");
  assert.strictEqual(roundTripped.belt.description, ".nan");
  assert.deepStrictEqual(roundTripped.belt.tasks, [".nan"]);
  assert.equal(typeof roundTripped.belt.tasks[0], "string");
  assert.strictEqual(roundTripped.belt.items[0].commit, ALL_DIGIT_COMMITS[1]);
  assert.strictEqual(roundTripped.belt.items[1].server, "0x1f");
  assert.strictEqual(roundTripped.belt.items[1].tools[0].name, "0o77");
  assertPortableValid(roundTripped.belt, "answerBeltUpdate save-as-new");
});

test("buildBeltList exports quoted YAML with ambiguous scalars intact and rejects addressless servers", () => {
  const quotedFiles = AMBIGUOUS_NAMES.map(({ raw: name }, index) => {
    const commit = ALL_DIGIT_COMMITS[index % ALL_DIGIT_COMMITS.length];
    const task = AMBIGUOUS_FREE_TEXT[index % AMBIGUOUS_FREE_TEXT.length];
    const yaml = [
      "format_version: 1",
      `name: ${JSON.stringify(name)}`,
      'version: "1.0.0"',
      `description: ${JSON.stringify(task)}`,
      "license: CC-BY-4.0",
      "tasks:",
      `  - ${JSON.stringify(task)}`,
      "items:",
      "  - kind: skill",
      `    name: ${JSON.stringify(name)}`,
      "    repo: github.com/example-org/sample-skills",
      `    path: skills/s-${index}`,
      `    commit: ${JSON.stringify(commit)}`,
      "  - kind: tool",
      `    server: ${JSON.stringify(name)}`,
      "    package: npm:@example-org/site-tools@1.2.3",
      "    tools:",
      `      - name: ${JSON.stringify(name)}`,
      `        fingerprint: ${fp("a")}`,
    ].join("\n");
    return {
      name: `${name}.yaml`,
      text: `${yaml}\n`,
      expectedName: name,
      expectedTask: task,
      expectedCommit: commit,
    };
  });

  // buildBeltList checks case-insensitive filename uniqueness, so export each belt separately.
  for (const file of quotedFiles) {
    const listResult = buildBeltList([{ name: file.name, text: file.text }]);
    assert.equal(
      listResult.ok,
      true,
      `${file.name}: ${JSON.stringify(listResult.problems)}`,
    );

    const exported = JSON.parse(listResult.text);
    assert.equal(exported.belts.length, 1);

    const entry = exported.belts[0];
    const belt = entry.belt;
    assertPortableValid(belt, `buildBeltList ${entry.file}`);
    assert.equal(typeof belt.name, "string");
    assert.strictEqual(belt.name, file.expectedName);
    assert.equal(typeof belt.description, "string");
    assert.strictEqual(belt.description, file.expectedTask);
    assert.equal(typeof belt.tasks[0], "string");
    assert.strictEqual(belt.tasks[0], file.expectedTask);
    assert.equal(typeof belt.items[0].name, "string");
    assert.strictEqual(belt.items[0].name, file.expectedName);
    assert.equal(typeof belt.items[0].commit, "string");
    assert.strictEqual(belt.items[0].commit, file.expectedCommit);
    assert.equal(typeof belt.items[1].server, "string");
    assert.strictEqual(belt.items[1].server, file.expectedName);
    assert.equal(typeof belt.items[1].tools[0].name, "string");
    assert.strictEqual(belt.items[1].tools[0].name, file.expectedName);

    const decoded = readBelt(JSON.stringify(belt), "portable");
    assert.equal(decoded.ok, true);
    assert.deepStrictEqual(decoded.belt, belt);
  }

  // Case-distinct ambiguous names export together cleanly as a single list.
  const caseDistinct = quotedFiles.filter(
    (file, index, list) =>
      list.findIndex(
        (other) =>
          other.expectedName.toLowerCase() === file.expectedName.toLowerCase(),
      ) === index,
  );
  const combined = buildBeltList(
    caseDistinct.map(({ name, text }) => ({ name, text })),
  );
  assert.equal(combined.ok, true, JSON.stringify(combined.problems));
  assert.equal(JSON.parse(combined.text).belts.length, caseDistinct.length);

  // Public list export rejects addressless servers.
  const addresslessYaml = [
    "format_version: 1",
    'name: "007"',
    'version: "1.0.0"',
    "license: CC-BY-4.0",
    "items:",
    "  - kind: tool",
    '    server: "null"',
    "    tools:",
    '      - name: "true"',
    `        fingerprint: ${fp("a")}`,
  ].join("\n");
  const rejected = buildBeltList([{ name: "007.yaml", text: addresslessYaml }]);
  assert.equal(rejected.ok, false);
});

test("typed non-string controls are rejected by both Ajv 2020 and readBelt", () => {
  const base = {
    format_version: 1,
    name: "control-belt",
    version: "1.0.0",
    description: "ok",
    tasks: ["ok"],
    items: [
      makeSkill("site-check", "skills/site-check", ALL_DIGIT_COMMITS[0]),
      makePackageTool("site-tools", "check_links", "a"),
    ],
  };

  const controls = [
    ["name", true],
    ["name", false],
    ["name", null],
    ["name", 7],
    ["name", 1.23],
    ["description", true],
    ["description", null],
    ["description", 42],
    ["tasks", [true]],
    ["tasks", [null]],
    ["tasks", [0]],
    ["commit", 12345],
    ["commit", null],
    ["commit", false],
    ["skill.name", true],
    ["skill.name", 7],
    ["server", null],
    ["server", 31],
    ["tool.name", false],
    ["tool.name", 63],
  ];

  for (const [target, badValue] of controls) {
    const belt = structuredClone(base);
    if (target === "skill.name") belt.items[0].name = badValue;
    else if (target === "commit") belt.items[0].commit = badValue;
    else if (target === "server") belt.items[1].server = badValue;
    else if (target === "tool.name") belt.items[1].tools[0].name = badValue;
    else belt[target] = badValue;

    assert.equal(
      validateBelt(belt, validateLocalSchema),
      false,
      `local Ajv must reject ${target}=${String(badValue)}`,
    );
    assert.equal(
      validateBelt(belt, validatePortableSchema),
      false,
      `portable Ajv must reject ${target}=${String(badValue)}`,
    );
    assert.ok(
      validateLocalSchema.errors?.some((error) => error.keyword === "type"),
      `local Ajv must report type error for ${target}=${String(badValue)}`,
    );

    const readLocal = readBelt(JSON.stringify(belt), "local");
    const readPortable = readBelt(JSON.stringify(belt), "portable");
    assert.equal(readLocal.ok, false, `readBelt local must reject ${target}`);
    assert.equal(
      readPortable.ok,
      false,
      `readBelt portable must reject ${target}`,
    );
  }
});

test("distinguishes unquoted YAML writer coercion failures from genuine schema rejections", () => {
  // Writer quoting failure: legal strings written without quotes coerce before schema validation.
  for (const { raw, unquotedType, unquotedValue } of AMBIGUOUS_NAMES) {
    const unquotedYaml = [
      "format_version: 1",
      `name: ${raw}`,
      "version: 1.0.0",
      "items:",
      "  - kind: skill",
      "    name: site-check",
      "    repo: github.com/example-org/sample-skills",
      "    path: skills/site-check",
      `    commit: ${ALL_DIGIT_COMMITS[0]}`,
    ].join("\n");

    const parsed = parseBeltSource(unquotedYaml).value;
    assert.equal(
      typeof parsed.name,
      unquotedType,
      `unquoted name ${raw} coerced to ${unquotedType}`,
    );
    assert.deepStrictEqual(parsed.name, unquotedValue);
    assert.notStrictEqual(parsed.name, raw);

    // Leading zeroes in all-digit commits are also lost when left unquoted.
    assert.equal(typeof parsed.items[0].commit, "number");
    assert.notStrictEqual(parsed.items[0].commit, ALL_DIGIT_COMMITS[0]);

    assert.equal(validateBelt(parsed, validateLocalSchema), false);
    assert.ok(
      validateLocalSchema.errors?.some(
        (error) => error.instancePath === "/name" && error.keyword === "type",
      ),
      `coerced name ${raw} fails schema with type error`,
    );
    assert.ok(
      validateLocalSchema.errors?.some(
        (error) =>
          error.instancePath === "/items/0/commit" && error.keyword === "type",
      ),
      `coerced commit fails schema with type error`,
    );
    assert.equal(readBelt(unquotedYaml, "portable").ok, false);
  }

  // Genuine schema rejection: properly quoted string keeps string type and fails pattern, not type.
  const quotedInvalidYaml = [
    "format_version: 1",
    'name: "-invalid"',
    'version: "1.0.0"',
    "items:",
    "  - kind: skill",
    '    name: "site-check"',
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/site-check",
    '    commit: "0123456789abcdef"',
  ].join("\n");

  const parsedInvalid = parseBeltSource(quotedInvalidYaml).value;
  assert.equal(typeof parsedInvalid.name, "string");
  assert.strictEqual(parsedInvalid.name, "-invalid");
  assert.equal(typeof parsedInvalid.items[0].commit, "string");
  assert.strictEqual(parsedInvalid.items[0].commit, "0123456789abcdef");

  assert.equal(validateBelt(parsedInvalid, validateLocalSchema), false);
  assert.ok(
    validateLocalSchema.errors?.some(
      (error) => error.instancePath === "/name" && error.keyword === "pattern",
    ),
  );
  assert.ok(
    validateLocalSchema.errors?.some(
      (error) =>
        error.instancePath === "/items/0/commit" && error.keyword === "pattern",
    ),
  );
  assert.equal(
    validateLocalSchema.errors?.some((error) => error.keyword === "type"),
    false,
  );
});
