import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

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

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const TOOL_DEFS = [
  { name: "inspect_page", fingerprint: `sha256:${"a".repeat(64)}` },
  { name: "check_links", fingerprint: `sha256:${"b".repeat(64)}` },
  { name: "capture_dom", fingerprint: `sha256:${"c".repeat(64)}` },
];
const COMPANION_SKILL = {
  kind: "skill",
  name: "site-audit",
  repo: "github.com/example-org/audit-skills",
  path: "skills/site-audit",
  commit: VALID_COMMIT,
};

function makeBelt(originKind, version, originValue) {
  const server = {
    kind: "tool",
    server: "roundtrip-tools",
    tools: structuredClone(TOOL_DEFS),
  };
  if (originKind === "package") {
    server.package = originValue ?? "npm:@example-org/roundtrip-tools@1.2.3";
  } else if (originKind === "url") {
    server.url = originValue ?? "https://mcp.example.org/roundtrip-tools";
  }
  return {
    format_version: 1,
    name: "origin-roundtrip",
    version,
    description: "Synthetic belt for origin round-trip schema checks.",
    items: [COMPANION_SKILL, server],
  };
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

async function createTempLibrary(t) {
  const rawDir = await mkdtemp(join(tmpdir(), "ct-schema-origin-roundtrip-"));
  const root = await realpath(rawDir);
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const library = openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
  });
  return { root, library };
}

async function readEnvelopeAndBelt(root, id, expectedOrigin) {
  const raw = await readFile(join(root, `${id}.json`), "utf8");
  const envelope = JSON.parse(raw);
  assert.equal(envelope.format, 1);
  assert.equal(envelope.origin, expectedOrigin);
  assert.equal(typeof envelope.storedAt, "string");
  assert.equal(new Date(envelope.storedAt).toISOString(), envelope.storedAt);
  assert.equal(typeof envelope.text, "string");

  // Envelope metadata must not be confused with or accepted as a belt document.
  assert.equal(validateLocalSchema(envelope), false);
  assert.equal(validatePortableSchema(envelope), false);

  const belt = JSON.parse(envelope.text);
  return { envelope, belt };
}

function assertPortableOriginError(validator, belt, index) {
  assert.equal(validator(belt), false);
  assert.ok(
    validator.errors?.some(
      (error) =>
        error.keyword === "anyOf" && error.instancePath === `/items/${index}`,
    ),
    `expected portable anyOf error at /items/${index}; got ${JSON.stringify(validator.errors)}`,
  );
}

test("saved library documents alternate addressless, package, and HTTPS origins while preserving tools", async (t) => {
  const { root, library } = await createTempLibrary(t);
  const steps = [
    { kind: "addressless", version: "1.0.0" },
    {
      kind: "package",
      version: "1.1.0",
      value: "npm:@example-org/roundtrip-tools@1.2.3",
    },
    {
      kind: "url",
      version: "1.2.0",
      value: "https://mcp.example.org/roundtrip-tools",
    },
    { kind: "addressless", version: "1.3.0" },
    {
      kind: "package",
      version: "1.4.0",
      value: "oci:ghcr.io/example-org/roundtrip-tools@1.4.0",
    },
    {
      kind: "url",
      version: "1.5.0",
      value: "https://[2001:db8::1]:8443/mcp?mode=read",
    },
  ];

  let stableId;
  let previousText;
  let lastBelt;

  for (const [index, step] of steps.entries()) {
    const candidate = makeBelt(step.kind, step.version, step.value);
    const text = `${JSON.stringify(candidate, null, 2)}\n`;

    const result =
      index === 0
        ? await library.put(text, "saved")
        : index % 2 === 1
          ? await library.replaceIfUnchanged(
              stableId,
              previousText,
              text,
              "saved",
            )
          : await library.put(text, "saved", { replace: true });

    assert.equal(result.status, "stored");
    if (stableId === undefined) stableId = result.entry.id;
    else assert.equal(result.entry.id, stableId);

    const { envelope, belt } = await readEnvelopeAndBelt(
      root,
      stableId,
      "saved",
    );
    assert.equal(envelope.text, text);
    assert.equal(belt.version, step.version);
    assert.deepEqual(belt.items[1].tools, TOOL_DEFS);
    assert.deepEqual(belt.items[0], COMPANION_SKILL);

    const expectPortable = step.kind !== "addressless";
    assert.equal(validateBelt(belt, validateLocalSchema), true);
    assert.equal(validateBelt(belt, validatePortableSchema), expectPortable);
    assert.equal(readBelt(envelope.text, "local").ok, true);
    assert.equal(readBelt(envelope.text, "portable").ok, expectPortable);

    if (!expectPortable) {
      assertPortableOriginError(validatePortableSchema, belt, 1);
    }

    previousText = envelope.text;
    lastBelt = belt;
  }

  // Introduce one wrong nested type in a detached copy; confirm exact instance path.
  const detached = structuredClone(lastBelt);
  detached.items[1].tools[1].fingerprint = 12345;
  for (const [mode, validator] of [
    ["local", validateLocalSchema],
    ["portable", validatePortableSchema],
  ]) {
    assert.equal(
      validator(detached),
      false,
      `${mode} should reject wrong type`,
    );
    assert.ok(
      validator.errors?.some(
        (error) =>
          error.keyword === "type" &&
          error.instancePath === "/items/1/tools/1/fingerprint" &&
          error.params.type === "string",
      ),
      `${mode}: expected type error at /items/1/tools/1/fingerprint; got ${JSON.stringify(validator.errors)}`,
    );
    assert.equal(
      readBelt(JSON.stringify(detached), mode).ok,
      false,
      `${mode} reader should reject detached wrong type`,
    );
  }

  // Original stored file remains valid and unchanged.
  const reread = await readEnvelopeAndBelt(root, stableId, "saved");
  assert.equal(validateBelt(reread.belt, validateLocalSchema), true);
  assert.equal(validateBelt(reread.belt, validatePortableSchema), true);
  assert.deepEqual(reread.belt.items[1].tools, TOOL_DEFS);
});

test("imported library enforces portable origins across replacements and refuses addressless downgrades", async (t) => {
  const { root, library } = await createTempLibrary(t);

  const initialAddressless = `${JSON.stringify(makeBelt("addressless", "1.0.0"))}\n`;
  const refusedInitial = await library.put(initialAddressless, "imported");
  assert.equal(refusedInitial.status, "invalid");
  assert.deepEqual(await library.list(), { entries: [], unreadable: [] });

  const steps = [
    {
      kind: "package",
      version: "1.0.0",
      value: "npm:@example-org/roundtrip-tools@1.0.0",
    },
    {
      kind: "url",
      version: "1.1.0",
      value: "https://mcp.example.org/roundtrip-tools",
    },
    {
      kind: "package",
      version: "1.2.0",
      value: "oci:ghcr.io/example-org/roundtrip-tools@1.2.0",
    },
    {
      kind: "url",
      version: "1.3.0",
      value: "https://mcp.example.org/v2/roundtrip-tools",
    },
  ];

  let stableId;
  let previousText;

  for (const [index, step] of steps.entries()) {
    const text = `${JSON.stringify(makeBelt(step.kind, step.version, step.value), null, 2)}\n`;
    const result =
      index === 0
        ? await library.put(text, "imported")
        : await library.replaceIfUnchanged(
            stableId,
            previousText,
            text,
            "imported",
          );
    assert.equal(result.status, "stored");
    if (stableId === undefined) stableId = result.entry.id;
    else assert.equal(result.entry.id, stableId);

    const { envelope, belt } = await readEnvelopeAndBelt(
      root,
      stableId,
      "imported",
    );
    assert.equal(validateBelt(belt, validateLocalSchema), true);
    assert.equal(validateBelt(belt, validatePortableSchema), true);
    assert.equal(readBelt(envelope.text, "local").ok, true);
    assert.equal(readBelt(envelope.text, "portable").ok, true);
    assert.deepEqual(belt.items[1].tools, TOOL_DEFS);
    previousText = envelope.text;
  }

  // Attempting to replace an imported belt with an addressless server is refused with no side effects.
  const downgrade = `${JSON.stringify(makeBelt("addressless", "2.0.0"))}\n`;
  const refusedReplace = await library.replaceIfUnchanged(
    stableId,
    previousText,
    downgrade,
    "imported",
  );
  assert.equal(refusedReplace.status, "invalid");

  const afterRefusal = await readEnvelopeAndBelt(root, stableId, "imported");
  assert.equal(afterRefusal.envelope.text, previousText);
  assert.equal(afterRefusal.belt.version, "1.3.0");
  assert.equal(validateBelt(afterRefusal.belt, validatePortableSchema), true);
});

test("shared schema constraints agree across strict Ajv and reader in both modes", async (t) => {
  const cases = [
    {
      label: "conflicting package and url origins",
      build: () => {
        const belt = makeBelt("package", "1.0.0");
        belt.items[1].url = "https://mcp.example.org/roundtrip-tools";
        return belt;
      },
      schemaFails: true,
    },
    {
      label: "floating package version",
      build: () =>
        makeBelt("package", "1.0.0", "npm:@example-org/roundtrip-tools@latest"),
      schemaFails: true,
    },
    {
      label: "url with userinfo credentials",
      build: () =>
        makeBelt(
          "url",
          "1.0.0",
          "https://user:secret@mcp.example.org/roundtrip-tools",
        ),
      schemaFails: true,
    },
    {
      label: "invalid nested tool fingerprint",
      build: () => {
        const belt = makeBelt("package", "1.0.0");
        belt.items[1].tools[2].fingerprint = "sha256:short";
        return belt;
      },
      schemaFails: true,
    },
    {
      label: "numeric host rejected by mandatory WHATWG URL check",
      build: () => makeBelt("url", "1.0.0", "https://256.1.1.1/mcp"),
      schemaFails: false,
    },
  ];

  for (const item of cases) {
    await t.test(item.label, () => {
      const belt = item.build();
      const text = JSON.stringify(belt);
      if (item.schemaFails) {
        assert.equal(validateLocalSchema(belt), false);
        assert.equal(validatePortableSchema(belt), false);
      }
      assert.equal(validateBelt(belt, validateLocalSchema), false);
      assert.equal(validateBelt(belt, validatePortableSchema), false);
      assert.equal(readBelt(text, "local").ok, false);
      assert.equal(readBelt(text, "portable").ok, false);
    });
  }
});
