import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateLocal = ajv.compile(schema);
const validatePortable = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const SERVER_NAME = "shared-tools";
const ORIGINS = ["npm", "oci", "https", "absent"];
const FP_CHARS = ["a", "b", "c", "d", "e", "f"];

function fingerprintFor(index) {
  const ch = FP_CHARS[index % FP_CHARS.length];
  return `sha256:${ch.repeat(64)}`;
}

function originFields(origin) {
  if (origin === "npm") {
    return { package: `npm:@example-org/${SERVER_NAME}@1.2.3` };
  }
  if (origin === "oci") {
    return { package: `oci:ghcr.io/example-org/${SERVER_NAME}@1.2.3` };
  }
  if (origin === "https") {
    return { url: `https://mcp.example.org/${SERVER_NAME}` };
  }
  return {};
}

function makeTool(name, fingerprint) {
  return { name, fingerprint };
}

function makeServer(origin, tools, name = SERVER_NAME) {
  return {
    kind: "tool",
    server: name,
    ...originFields(origin),
    tools,
  };
}

function makeSkill(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/skills",
    path: `skills/${name}`,
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
}

function makeBelt(items) {
  return {
    format_version: 1,
    name: "repeated-server-origin-matrix",
    version: "1.0.0",
    items,
  };
}

function reverseKeysDeep(value) {
  if (Array.isArray(value)) {
    return value.map((entry) => reverseKeysDeep(entry));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([key, entry]) => [key, reverseKeysDeep(entry)]),
    );
  }
  return value;
}

function* orderedSequences(length) {
  if (length === 0) {
    yield [];
    return;
  }
  for (const prefix of orderedSequences(length - 1)) {
    for (const origin of ORIGINS) {
      yield [...prefix, origin];
    }
  }
}

function predictPortability(sequence) {
  const absentIndexes = [];
  for (let i = 0; i < sequence.length; i += 1) {
    if (sequence[i] === "absent") {
      absentIndexes.push(i);
    }
  }
  return {
    portableValid: absentIndexes.length === 0,
    absentPaths: absentIndexes.map((index) => `/items/${index}`),
  };
}

function anyOfPaths(errors) {
  return (errors ?? [])
    .filter((error) => error.keyword === "anyOf")
    .map((error) => error.instancePath)
    .sort();
}

function uniqueItemPaths(errors) {
  return [
    ...new Set(
      (errors ?? [])
        .filter((error) => error.keyword === "uniqueItems")
        .map((error) => error.instancePath),
    ),
  ].sort();
}

function assertPortableOriginErrors(errors, expectedAbsentPaths, context) {
  assert.deepEqual(
    anyOfPaths(errors),
    [...expectedAbsentPaths].sort(),
    `${context}: anyOf paths must match every addressless occurrence`,
  );

  for (const path of expectedAbsentPaths) {
    const atPath = (errors ?? []).filter(
      (error) => error.instancePath === path,
    );
    assert.ok(
      atPath.some(
        (error) =>
          error.keyword === "required" &&
          error.params.missingProperty === "package",
      ),
      `${context}: expected missing package branch diagnostic at ${path}; got ${JSON.stringify(errors)}`,
    );
    assert.ok(
      atPath.some(
        (error) =>
          error.keyword === "required" &&
          error.params.missingProperty === "url",
      ),
      `${context}: expected missing url branch diagnostic at ${path}; got ${JSON.stringify(errors)}`,
    );
  }
}

test("ordered combinations of length 2 and 3 compose local and portable validation predictably", async (t) => {
  const sequences = [...orderedSequences(2), ...orderedSequences(3)];
  assert.equal(sequences.length, 16 + 64);

  for (const sequence of sequences) {
    await t.test(sequence.join(" -> "), () => {
      const items = sequence.map((origin, index) =>
        makeServer(origin, [makeTool("check_links", fingerprintFor(index))]),
      );
      const belt = makeBelt(items);
      const expected = predictPortability(sequence);

      assert.equal(
        validateLocal(belt),
        true,
        `local should accept distinct repeated servers: ${JSON.stringify(validateLocal.errors)}`,
      );
      assert.equal(validateLocal.errors, null);

      assert.equal(
        validatePortable(belt),
        expected.portableValid,
        `portable mismatch for [${sequence.join(", ")}]: ${JSON.stringify(validatePortable.errors)}`,
      );

      if (expected.portableValid) {
        assert.equal(validatePortable.errors, null);
      } else {
        assertPortableOriginErrors(
          validatePortable.errors,
          expected.absentPaths,
          sequence.join(" -> "),
        );
      }
    });
  }
});

test("interleaved skills preserve exact portable error locations for repeated addressless servers", () => {
  const belt = makeBelt([
    makeSkill("before"),
    makeServer("npm", [makeTool("check_links", fingerprintFor(0))]),
    makeServer("absent", [makeTool("check_links", fingerprintFor(1))]),
    makeSkill("between"),
    makeServer("oci", [makeTool("check_links", fingerprintFor(2))]),
    makeServer("absent", [makeTool("check_links", fingerprintFor(3))]),
    makeSkill("after"),
    makeServer("https", [makeTool("check_links", fingerprintFor(4))]),
    makeServer("absent", [makeTool("check_links", fingerprintFor(5))]),
  ]);

  assert.equal(
    validateLocal(belt),
    true,
    `local failed: ${JSON.stringify(validateLocal.errors)}`,
  );
  assert.equal(validatePortable(belt), false);
  assertPortableOriginErrors(
    validatePortable.errors,
    ["/items/2", "/items/5", "/items/8"],
    "interleaved skills",
  );
});

test("exact duplicates and reordered-key duplicates fail uniqueItems while keeping portable errors", async (t) => {
  for (const origin of ORIGINS) {
    await t.test(`${origin}: exact duplicate`, () => {
      const first = makeServer(origin, [
        makeTool("check_links", fingerprintFor(0)),
        makeTool("check_images", fingerprintFor(1)),
      ]);
      const second = structuredClone(first);
      const belt = makeBelt([first, second]);

      assert.equal(validateLocal(belt), false);
      assert.deepEqual(uniqueItemPaths(validateLocal.errors), ["/items"]);

      assert.equal(validatePortable(belt), false);
      assert.deepEqual(uniqueItemPaths(validatePortable.errors), ["/items"]);
      assertPortableOriginErrors(
        validatePortable.errors,
        origin === "absent" ? ["/items/0", "/items/1"] : [],
        `${origin} exact duplicate`,
      );
    });

    await t.test(`${origin}: reordered-key duplicate`, () => {
      const first = makeServer(origin, [
        makeTool("check_links", fingerprintFor(0)),
        makeTool("check_images", fingerprintFor(1)),
      ]);
      const second = reverseKeysDeep(first);
      const belt = makeBelt([first, second]);

      assert.equal(validateLocal(belt), false);
      assert.deepEqual(uniqueItemPaths(validateLocal.errors), ["/items"]);

      assert.equal(validatePortable(belt), false);
      assert.deepEqual(uniqueItemPaths(validatePortable.errors), ["/items"]);
      assertPortableOriginErrors(
        validatePortable.errors,
        origin === "absent" ? ["/items/0", "/items/1"] : [],
        `${origin} reordered-key duplicate`,
      );
    });
  }
});

test("distinct entries differing only in tool lists pass local and follow origin rules in portable", async (t) => {
  const differences = [
    [
      "different fingerprint",
      () => [
        makeTool("check_links", fingerprintFor(0)),
        makeTool("check_images", fingerprintFor(1)),
      ],
      () => [
        makeTool("check_links", fingerprintFor(2)),
        makeTool("check_images", fingerprintFor(1)),
      ],
    ],
    [
      "different tool name",
      () => [
        makeTool("check_links", fingerprintFor(0)),
        makeTool("check_images", fingerprintFor(1)),
      ],
      () => [
        makeTool("check_forms", fingerprintFor(0)),
        makeTool("check_images", fingerprintFor(1)),
      ],
    ],
    [
      "reordered tool list",
      () => [
        makeTool("check_links", fingerprintFor(0)),
        makeTool("check_images", fingerprintFor(1)),
      ],
      () => [
        makeTool("check_images", fingerprintFor(1)),
        makeTool("check_links", fingerprintFor(0)),
      ],
    ],
  ];

  for (const origin of ORIGINS) {
    for (const [label, firstTools, secondTools] of differences) {
      await t.test(`${origin}: ${label}`, () => {
        const belt = makeBelt([
          makeServer(origin, firstTools()),
          makeServer(origin, secondTools()),
        ]);
        const expected = predictPortability([origin, origin]);

        assert.equal(
          validateLocal(belt),
          true,
          `local should accept ${origin} with ${label}: ${JSON.stringify(validateLocal.errors)}`,
        );
        assert.equal(
          validatePortable(belt),
          expected.portableValid,
          `portable mismatch for ${origin} with ${label}: ${JSON.stringify(validatePortable.errors)}`,
        );
        assertPortableOriginErrors(
          validatePortable.errors,
          expected.absentPaths,
          `${origin} with ${label}`,
        );
      });
    }
  }
});

test("schema validity remains separate from later server conflict resolution in readBelt", async (t) => {
  await t.test(
    "distinct portable repeated servers pass schema but fail readBelt",
    () => {
      const belt = makeBelt([
        makeServer("npm", [makeTool("check_links", fingerprintFor(0))]),
        makeServer("oci", [makeTool("check_links", fingerprintFor(1))]),
        makeServer("https", [makeTool("check_links", fingerprintFor(2))]),
      ]);

      assert.equal(validateLocal(belt), true);
      assert.equal(validatePortable(belt), true);

      for (const mode of ["local", "portable"]) {
        const result = readBelt(JSON.stringify(belt), mode);
        assert.equal(result.ok, false);
        const repeated = result.problems
          .filter((problem) => problem.message === "Server name is repeated.")
          .map((problem) => problem.field)
          .sort();
        assert.deepEqual(repeated, ["items[1].server", "items[2].server"]);
        assert.deepEqual(
          result.problems.filter(
            (problem) => problem.message === "Duplicate entry.",
          ),
          [],
        );
      }
    },
  );

  await t.test(
    "single entry with both package and url fails schema in both modes",
    () => {
      const belt = makeBelt([
        {
          kind: "tool",
          server: SERVER_NAME,
          ...originFields("npm"),
          ...originFields("https"),
          tools: [makeTool("check_links", fingerprintFor(0))],
        },
      ]);

      assert.equal(validateLocal(belt), false);
      assert.ok(
        validateLocal.errors?.some(
          (error) =>
            error.keyword === "not" && error.instancePath === "/items/0",
        ),
      );
      assert.equal(validatePortable(belt), false);
      assert.ok(
        validatePortable.errors?.some(
          (error) =>
            error.keyword === "not" && error.instancePath === "/items/0",
        ),
      );
    },
  );
});
