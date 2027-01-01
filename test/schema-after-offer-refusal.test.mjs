import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { buildServerRefusalRemainder } from "../packages/core/src/server-refusal-remainder.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const docs = await readFile(
  new URL("../docs/belt-format.md", import.meta.url),
  "utf8",
);

const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const validateLocalSchema = ajv.compile(schema);
const validatePortableSchema = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const validationExample = docs.match(
  /```js belt-validation\r?\n([\s\S]*?)\r?\n```/,
)?.[1];
assert.ok(
  validationExample,
  "reference page contains the mandatory validation step",
);
const { validateBelt } = await import(
  `data:text/javascript,${encodeURIComponent(validationExample)}`
);
const validateLocal = (belt) => validateBelt(belt, validateLocalSchema);
const validatePortable = (belt) => validateBelt(belt, validatePortableSchema);

const commit = "0123456789abcdef0123456789abcdef01234567";
const fp = (hex) => `sha256:${hex.repeat(64)}`;

function skillItem(name, path = `skills/${name}`, foundOn = ["skills.sh"]) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path,
    commit,
    found_on: foundOn,
  };
}

function toolItem(server, tools, origin = {}) {
  return {
    kind: "tool",
    server,
    ...origin,
    tools,
  };
}

function makeBelt(items, overrides = {}) {
  return {
    format_version: 1,
    name: "offer-refusal-belt",
    version: "1.4.2",
    description: "Synthetic belt for schema validation after offer refusal.",
    license: "CC-BY-4.0",
    tasks: ["review imported tools", "keep pinned checks"],
    category: "testing-and-quality",
    items,
    ...overrides,
  };
}

function deepFreeze(value) {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

test("mixed remainder becomes portable after excluding a refused package and an addressless group", () => {
  const keptSkill = skillItem("site-check");
  const keptServer = toolItem(
    "kept-tools",
    [
      { name: "check_links", fingerprint: fp("a") },
      { name: "inspect_headers", fingerprint: fp("b") },
      { name: "read_summary", fingerprint: fp("c") },
    ],
    { package: "npm:@example-org/kept-tools@1.2.3" },
  );
  const refusedServer = toolItem(
    "refused-pkg",
    [
      { name: "check_links", fingerprint: fp("d") },
      { name: "delete_cache", fingerprint: fp("e") },
    ],
    { package: "npm:@example-org/refused-pkg@2.0.0" },
  );
  const missingLocal = toolItem("missing-local", [
    { name: "local_scan", fingerprint: fp("f") },
    { name: "local_note", fingerprint: fp("0") },
  ]);

  const original = deepFreeze(
    makeBelt([keptSkill, keptServer, refusedServer, missingLocal]),
  );
  const known = deepFreeze([
    {
      server: "kept-tools",
      package: "npm:@example-org/kept-tools@1.2.3",
    },
  ]);

  // Before refusal: valid as saved local data, invalid as portable because of missing-local.
  assert.equal(validateLocalSchema(original), true);
  assert.equal(validateLocal(original), true);
  assert.equal(validatePortableSchema(original), false);
  assert.equal(validatePortable(original), false);

  const toolItems = original.items.filter((item) => item.kind === "tool");
  const plan = planServerOffers(toolItems, known);
  assert.deepEqual(plan.present, ["kept-tools"]);
  assert.deepEqual(
    plan.offers.map((offer) => [offer.server, offer.kind]),
    [["refused-pkg", "runs-program"]],
  );
  assert.deepEqual(plan.blocked, [
    { server: "missing-local", reason: "no-address" },
  ]);

  const result = buildServerRefusalRemainder({
    belt: original,
    known,
    answers: { "refused-pkg": "refuse" },
  });

  assert.equal(result.proposedOnly, true);
  assert.equal(result.emptyRemainder, false);
  assert.deepEqual(result.plan, plan);
  assert.deepEqual(result.pendingOffers, []);
  assert.deepEqual(result.needsSetup, []);
  assert.deepEqual(result.preservedSkills, ["site-check"]);
  assert.deepEqual(result.presentServers, [
    {
      itemIndex: 1,
      server: "kept-tools",
      tools: ["check_links", "inspect_headers", "read_summary"],
    },
  ]);
  assert.deepEqual(
    result.excluded.map(({ itemIndex, server, reason, tools }) => ({
      itemIndex,
      server,
      reason,
      tools,
    })),
    [
      {
        itemIndex: 2,
        server: "refused-pkg",
        reason: "refused",
        tools: ["check_links", "delete_cache"],
      },
      {
        itemIndex: 3,
        server: "missing-local",
        reason: "no-address",
        tools: ["local_scan", "local_note"],
      },
    ],
  );

  // Check surviving metadata, pins, tasks, and version.
  const { remainder } = result;
  assert.equal(remainder.format_version, 1);
  assert.equal(remainder.name, "offer-refusal-belt");
  assert.equal(remainder.version, "1.4.2");
  assert.equal(
    remainder.description,
    "Synthetic belt for schema validation after offer refusal.",
  );
  assert.equal(remainder.license, "CC-BY-4.0");
  assert.deepEqual(remainder.tasks, [
    "review imported tools",
    "keep pinned checks",
  ]);
  assert.equal(remainder.category, "testing-and-quality");
  assert.deepEqual(remainder.items, [keptSkill, keptServer]);

  // After refusal: valid under both local and portable schemas and semantic URL validation.
  const document = JSON.parse(JSON.stringify(remainder));
  assert.equal(validateLocalSchema(document), true);
  assert.equal(validateLocal(document), true);
  assert.equal(validatePortableSchema(document), true);
  assert.equal(validatePortable(document), true);
});

test("remaining local addressless group stays locally valid and portable-invalid after refusal", () => {
  const localKept = toolItem("local-kept", [
    { name: "check_links", fingerprint: fp("1") },
    { name: "read_local_index", fingerprint: fp("2") },
  ]);
  const refusedServer = toolItem(
    "refused-pkg",
    [{ name: "check_links", fingerprint: fp("3") }],
    { package: "npm:@example-org/refused-pkg@3.1.0" },
  );

  const original = deepFreeze(
    makeBelt([localKept, refusedServer], {
      name: "local-remainder-belt",
      version: "2.1.0",
      tasks: ["run local checks"],
    }),
  );
  const known = deepFreeze([{ server: "local-kept" }]);

  assert.equal(validateLocalSchema(original), true);
  assert.equal(validateLocal(original), true);
  assert.equal(validatePortableSchema(original), false);
  assert.equal(validatePortable(original), false);

  const plan = planServerOffers(original.items, known);
  assert.deepEqual(plan.present, ["local-kept"]);
  assert.deepEqual(
    plan.offers.map((offer) => offer.server),
    ["refused-pkg"],
  );
  assert.deepEqual(plan.blocked, []);

  const result = buildServerRefusalRemainder({
    belt: original,
    known,
    answers: { "refused-pkg": "refuse" },
  });

  assert.equal(result.proposedOnly, true);
  assert.equal(result.emptyRemainder, false);
  assert.deepEqual(result.plan, plan);
  assert.deepEqual(
    result.excluded.map(({ server, reason }) => [server, reason]),
    [["refused-pkg", "refused"]],
  );
  assert.equal(result.remainder.version, "2.1.0");
  assert.deepEqual(result.remainder.tasks, ["run local checks"]);
  assert.deepEqual(result.remainder.items, [localKept]);

  const document = JSON.parse(JSON.stringify(result.remainder));
  assert.equal(validateLocalSchema(document), true);
  assert.equal(validateLocal(document), true);
  assert.equal(validatePortableSchema(document), false);
  assert.equal(validatePortable(document), false);
});

test("empty remainder after excluding refused and addressless servers fails both schemas", () => {
  const refusedServer = toolItem(
    "refused-pkg",
    [{ name: "publish_note", fingerprint: fp("4") }],
    { package: "npm:@example-org/refused-pkg@4.0.0" },
  );
  const missingLocal = toolItem("missing-local", [
    { name: "read_local", fingerprint: fp("5") },
  ]);

  const original = deepFreeze(
    makeBelt([refusedServer, missingLocal], {
      name: "empty-remainder-belt",
      version: "0.9.0",
      tasks: ["decline unavailable server"],
    }),
  );
  const known = deepFreeze([]);

  assert.equal(validateLocalSchema(original), true);
  assert.equal(validateLocal(original), true);
  assert.equal(validatePortableSchema(original), false);
  assert.equal(validatePortable(original), false);

  const plan = planServerOffers(original.items, known);
  assert.deepEqual(plan.present, []);
  assert.deepEqual(
    plan.offers.map((offer) => offer.server),
    ["refused-pkg"],
  );
  assert.deepEqual(plan.blocked, [
    { server: "missing-local", reason: "no-address" },
  ]);

  const result = buildServerRefusalRemainder({
    belt: original,
    known,
    answers: { "refused-pkg": "refuse" },
  });

  assert.equal(result.proposedOnly, true);
  assert.equal(result.emptyRemainder, true);
  assert.deepEqual(result.remainder.items, []);
  assert.equal(result.remainder.version, "0.9.0");
  assert.deepEqual(result.remainder.tasks, ["decline unavailable server"]);
  assert.deepEqual(
    result.excluded.map(({ server, reason }) => [server, reason]),
    [
      ["refused-pkg", "refused"],
      ["missing-local", "no-address"],
    ],
  );

  const document = JSON.parse(JSON.stringify(result.remainder));
  assert.equal(validateLocalSchema(document), false);
  assert.ok(
    validateLocalSchema.errors?.some((error) => error.keyword === "minItems"),
    `expected minItems error, got ${JSON.stringify(validateLocalSchema.errors)}`,
  );
  assert.equal(validateLocal(document), false);

  assert.equal(validatePortableSchema(document), false);
  assert.ok(
    validatePortableSchema.errors?.some(
      (error) => error.keyword === "minItems",
    ),
    `expected minItems error, got ${JSON.stringify(validatePortableSchema.errors)}`,
  );
  assert.equal(validatePortable(document), false);
});

test("documented semantic validation rejects invalid HTTPS URLs that pass the schema alone", () => {
  const invalidHostBelt = makeBelt([
    toolItem("bad-numeric-host", [{ name: "ping", fingerprint: fp("6") }], {
      url: "https://256.1.1.1/mcp",
    }),
  ]);

  assert.equal(validateLocalSchema(invalidHostBelt), true);
  assert.equal(validatePortableSchema(invalidHostBelt), true);
  assert.equal(validateLocal(invalidHostBelt), false);
  assert.equal(validatePortable(invalidHostBelt), false);
});
