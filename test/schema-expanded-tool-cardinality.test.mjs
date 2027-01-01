import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

const ITEMS_LIMIT = schema.properties.items.maxItems;
const TOOLS_LIMIT = schema.$defs.toolServer.properties.tools.maxItems;
const READER_MAX_BYTES = 256 * 1024;

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateLocal = ajv.compile(schema);
const validatePortable = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const encoder = new TextEncoder();

function fingerprint(serverIndex, toolIndex) {
  const s = serverIndex.toString(16).padStart(2, "0");
  const t = toolIndex.toString(16).padStart(2, "0");
  return `sha256:${`${s}${t}`.repeat(16)}`;
}

function makeTool(serverIndex, toolIndex) {
  return {
    name: `t${toolIndex}`,
    fingerprint: fingerprint(serverIndex, toolIndex),
  };
}

function makeServer(serverIndex, toolCount) {
  return {
    kind: "tool",
    server: `s${serverIndex}`,
    package: `npm:p${serverIndex}@1.0.0`,
    tools: Array.from({ length: toolCount }, (_, toolIndex) =>
      makeTool(serverIndex, toolIndex),
    ),
  };
}

function makeBelt(serverToolCounts) {
  return {
    format_version: 1,
    name: "card",
    version: "1.0.0",
    items: serverToolCounts.map((count, serverIndex) =>
      makeServer(serverIndex, count),
    ),
  };
}

function encodeCompact(belt) {
  const text = JSON.stringify(belt);
  const bytes = encoder.encode(text);
  assert.ok(
    bytes.byteLength <= READER_MAX_BYTES,
    `fixture ${bytes.byteLength} bytes exceeds reader limit ${READER_MAX_BYTES}`,
  );
  return { text, bytes };
}

function fileDeps(bytes) {
  return {
    async openFile() {
      return {
        isFile: true,
        chunks: (async function* () {
          yield bytes;
        })(),
      };
    },
    async fetch() {
      throw new Error("offline file preview must not fetch");
    },
  };
}

async function preview(belt) {
  const { text, bytes } = encodeCompact(belt);
  const result = await previewImport(
    { kind: "file", path: "/fixture/cardinality.json" },
    fileDeps(bytes),
  );
  return { text, result };
}

function assertNoPartialPreview(result) {
  assert.equal(result.status, "invalid");
  assert.equal(Object.hasOwn(result, "rows"), false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  assert.equal(Object.hasOwn(result, "text"), false);
  assert.equal(Object.hasOwn(result, "description"), false);
  assert.ok(Array.isArray(result.problems) && result.problems.length > 0);
}

function runAjv(validate, doc) {
  const ok = validate(doc);
  return {
    ok,
    errors: validate.errors ? structuredClone(validate.errors) : null,
  };
}

function assertMaxItemsError(errors, instancePath, limit, label) {
  assert.ok(Array.isArray(errors) && errors.length > 0, `${label}: no errors`);
  const maxItemsErrors = errors.filter((error) => error.keyword === "maxItems");
  assert.equal(
    maxItemsErrors.length,
    1,
    `${label}: expected exactly one maxItems error; got ${JSON.stringify(maxItemsErrors)}`,
  );
  const [target] = maxItemsErrors;
  assert.equal(target.instancePath, instancePath, `${label}: wrong path`);
  assert.equal(target.params.limit, limit, `${label}: wrong limit`);

  const parentItem = instancePath.replace(/\/tools$/, "");
  assert.ok(
    errors.every(
      (error) =>
        error === target ||
        (error.keyword === "allOf" && error.instancePath === "") ||
        (error.instancePath === parentItem &&
          ["oneOf", "required", "additionalProperties"].includes(
            error.keyword,
          )) ||
        (error.instancePath === `${parentItem}/kind` &&
          error.keyword === "const"),
    ),
    `${label}: unexpected extra errors ${JSON.stringify(errors)}`,
  );
}

test("strict schema and import preview agree as servers and shared tools grow independently", async (t) => {
  assert.equal(ITEMS_LIMIT, 50);
  assert.equal(TOOLS_LIMIT, 50);

  const cases = [
    {
      label: "single server with one tool",
      counts: [1],
    },
    {
      label:
        "grow server count with two shared tools each (100 flattened rows)",
      counts: Array.from({ length: ITEMS_LIMIT }, () => 2),
    },
    {
      label: "grow tools per server across two servers (52 flattened rows)",
      counts: [26, 26],
    },
    {
      label: "two servers each at inner tools limit (100 flattened rows)",
      counts: [TOOLS_LIMIT, TOOLS_LIMIT],
    },
    {
      label:
        "outer and inner limits together (2500 flattened rows within byte limit)",
      counts: Array.from({ length: ITEMS_LIMIT }, () => TOOLS_LIMIT),
    },
  ];

  for (const { label, counts } of cases) {
    await t.test(label, async () => {
      const belt = makeBelt(counts);
      const { text, result } = await preview(belt);

      const localAjv = runAjv(validateLocal, belt);
      const portableAjv = runAjv(validatePortable, belt);
      assert.equal(localAjv.ok, true, JSON.stringify(localAjv.errors));
      assert.equal(portableAjv.ok, true, JSON.stringify(portableAjv.errors));

      const localParsed = readBelt(text, "local");
      const portableParsed = readBelt(text, "portable");
      assert.equal(localParsed.ok, true);
      assert.equal(portableParsed.ok, true);

      assert.equal(result.status, "preview");
      const expectedTotal = counts.reduce((sum, n) => sum + n, 0);
      assert.equal(result.rows.length, expectedTotal);

      let offset = 0;
      for (let serverIndex = 0; serverIndex < counts.length; serverIndex++) {
        const count = counts[serverIndex];
        const slice = result.rows.slice(offset, offset + count);
        offset += count;

        assert.deepEqual(
          slice,
          Array.from({ length: count }, (_, toolIndex) => ({
            kind: "tool",
            server: `s${serverIndex}`,
            tool: `t${toolIndex}`,
            fingerprint: fingerprint(serverIndex, toolIndex),
            address: `npm:p${serverIndex}@1.0.0`,
          })),
        );
      }

      if (counts.length > 1) {
        const firstToolFingerprints = new Set(
          result.rows
            .filter((row) => row.tool === "t0")
            .map((row) => row.fingerprint),
        );
        assert.equal(firstToolFingerprints.size, counts.length);
      }
    });
  }
});

test("moving a 51st tool between first and last servers fails at that server tools array without partial preview", async (t) => {
  const serverCount = 4;
  const targets = [
    { label: "first server", serverIndex: 0 },
    { label: "last server", serverIndex: serverCount - 1 },
  ];

  for (const { label, serverIndex } of targets) {
    await t.test(`51st tool on ${label}`, async () => {
      const counts = Array.from({ length: serverCount }, (_, index) =>
        index === serverIndex ? TOOLS_LIMIT + 1 : TOOLS_LIMIT,
      );
      const belt = makeBelt(counts);
      assert.equal(belt.items.length, serverCount);
      assert.equal(belt.items[serverIndex].tools.length, TOOLS_LIMIT + 1);

      const { text, result } = await preview(belt);
      const expectedAjvPath = `/items/${serverIndex}/tools`;
      const expectedField = `items[${serverIndex}].tools`;

      const localAjv = runAjv(validateLocal, belt);
      const portableAjv = runAjv(validatePortable, belt);
      assert.equal(localAjv.ok, false);
      assert.equal(portableAjv.ok, false);
      assertMaxItemsError(
        localAjv.errors,
        expectedAjvPath,
        TOOLS_LIMIT,
        "local",
      );
      assertMaxItemsError(
        portableAjv.errors,
        expectedAjvPath,
        TOOLS_LIMIT,
        "portable",
      );

      for (const mode of ["local", "portable"]) {
        const parsed = readBelt(text, mode);
        assert.equal(parsed.ok, false);
        assert.ok(
          parsed.problems.some(
            (problem) =>
              problem.field === expectedField &&
              problem.message === "List length is outside the allowed limit.",
          ),
          `${mode}: expected limit error at ${expectedField}; got ${JSON.stringify(parsed.problems)}`,
        );
      }

      assertNoPartialPreview(result);
      assert.ok(
        result.problems.some(
          (problem) =>
            problem.field === expectedField &&
            problem.message === "List length is outside the allowed limit.",
        ),
        `preview: expected limit error at ${expectedField}; got ${JSON.stringify(result.problems)}`,
      );
    });
  }
});

test("exceeding the outer items limit fails at /items without partial preview even when every server has one shared tool", async () => {
  const counts = Array.from({ length: ITEMS_LIMIT + 1 }, () => 1);
  const belt = makeBelt(counts);
  assert.equal(belt.items.length, ITEMS_LIMIT + 1);
  assert.ok(belt.items.every((item) => item.tools.length === 1));

  const { text, result } = await preview(belt);

  const localAjv = runAjv(validateLocal, belt);
  const portableAjv = runAjv(validatePortable, belt);
  assert.equal(localAjv.ok, false);
  assert.equal(portableAjv.ok, false);
  assertMaxItemsError(localAjv.errors, "/items", ITEMS_LIMIT, "local");
  assertMaxItemsError(portableAjv.errors, "/items", ITEMS_LIMIT, "portable");

  for (const mode of ["local", "portable"]) {
    const parsed = readBelt(text, mode);
    assert.equal(parsed.ok, false);
    assert.ok(
      parsed.problems.some(
        (problem) =>
          problem.field === "items" &&
          problem.message === "List length is outside the allowed limit.",
      ),
      `${mode}: expected limit error at items; got ${JSON.stringify(parsed.problems)}`,
    );
  }

  assertNoPartialPreview(result);
  assert.ok(
    result.problems.some(
      (problem) =>
        problem.field === "items" &&
        problem.message === "List length is outside the allowed limit.",
    ),
    `preview: expected limit error at items; got ${JSON.stringify(result.problems)}`,
  );
});
