import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);

const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};

const MODES = ["local", "portable"];
const SHARED_NAME = "shared-name";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const PACKAGE_ORIGIN = "npm:@example-org/shared-tools@1.2.3";
const URL_ORIGIN = "https://mcp.example.org/shared-tools";

function makeSkill(path) {
  return {
    kind: "skill",
    name: SHARED_NAME,
    repo: "github.com/example-org/shared-skills",
    path,
    commit: COMMIT_A,
  };
}

function makeTool(fingerprint, name = SHARED_NAME) {
  return {
    name,
    fingerprint,
  };
}

function makeServer(originKind, tools) {
  return {
    kind: "tool",
    server: SHARED_NAME,
    ...(originKind === "package"
      ? { package: PACKAGE_ORIGIN }
      : originKind === "url"
        ? { url: URL_ORIGIN }
        : {}),
    tools,
  };
}

function makeFullBelt() {
  return {
    format_version: 1,
    name: SHARED_NAME,
    version: "1.0.0",
    description:
      "Independent valid belt with repeated names across belt, skills, servers, and nested tools.",
    license: "CC-BY-4.0",
    tasks: ["verify required properties"],
    category: "testing-and-quality",
    items: [
      makeSkill("skills/first"),
      makeServer("package", [makeTool(FINGERPRINT_A), makeTool(FINGERPRINT_B)]),
      makeSkill("skills/second"),
      makeServer("url", [makeTool(FINGERPRINT_A)]),
    ],
  };
}

function makeMinimalBelt() {
  return {
    format_version: 1,
    name: SHARED_NAME,
    version: "2.3.4",
    items: [
      makeServer("package", [makeTool(FINGERPRINT_A)]),
      makeSkill("skills/only"),
      makeServer("url", [makeTool(FINGERPRINT_B), makeTool(FINGERPRINT_A)]),
    ],
  };
}

function validate(mode, document) {
  const check = validators[mode];
  const valid = check(document);
  return { valid, errors: check.errors ?? [] };
}

function getAt(document, pathSegments) {
  let target = document;
  for (const segment of pathSegments) {
    target = target[segment];
  }
  return target;
}

function toInstancePath(pathSegments) {
  if (pathSegments.length === 0) return "";
  return `/${pathSegments.join("/")}`;
}

function assertRequiredError(mode, document, pathSegments, property) {
  const instancePath = toInstancePath(pathSegments);
  const result = validate(mode, document);
  assert.equal(
    result.valid,
    false,
    `${mode}: expected failure after removing ${instancePath || "/"}/${property}`,
  );
  assert.ok(
    result.errors.some(
      (error) =>
        error.keyword === "required" &&
        error.instancePath === instancePath &&
        error.params.missingProperty === property,
    ),
    `${mode}: expected required error for "${property}" at "${instancePath}"; got ${JSON.stringify(result.errors)}`,
  );
}

function countOccurrences(document, entries) {
  return entries.filter(({ path, property }) =>
    Object.hasOwn(getAt(document, path), property),
  ).length;
}

test("strict validator rejects unknown keywords", () => {
  const copy = structuredClone(schema);
  delete copy.$id;
  copy.$defs.tool.properties.name.minLengh = 1;
  assert.throws(() => ajv.compile(copy), /unknown keyword: "minLengh"/);
});

test("repeated names across belt, skills, servers, and nested tools are valid in both modes", async (t) => {
  for (const [label, factory] of [
    ["full", makeFullBelt],
    ["minimal", makeMinimalBelt],
  ]) {
    for (const mode of MODES) {
      await t.test(`${label} / ${mode}`, () => {
        const document = factory();
        assert.equal(document.name, SHARED_NAME);
        assert.ok(
          document.items.every((item) =>
            item.kind === "skill"
              ? item.name === SHARED_NAME
              : item.server === SHARED_NAME &&
                item.tools.every((tool) => tool.name === SHARED_NAME),
          ),
        );
        const result = validate(mode, document);
        assert.equal(
          result.valid,
          true,
          `${mode}: expected valid ${label} belt, got ${JSON.stringify(result.errors)}`,
        );
      });
    }
  }
});

test("removing one namesake name/server property at a time fails at the right level while restoring passes", async (t) => {
  const fullOccurrences = [
    { label: "belt.name", path: [], property: "name" },
    { label: "skill[0].name", path: ["items", 0], property: "name" },
    { label: "server[1].server", path: ["items", 1], property: "server" },
    {
      label: "server[1].tools[0].name",
      path: ["items", 1, "tools", 0],
      property: "name",
    },
    {
      label: "server[1].tools[1].name",
      path: ["items", 1, "tools", 1],
      property: "name",
    },
    { label: "skill[2].name", path: ["items", 2], property: "name" },
    { label: "server[3].server", path: ["items", 3], property: "server" },
    {
      label: "server[3].tools[0].name",
      path: ["items", 3, "tools", 0],
      property: "name",
    },
  ];

  for (const mode of MODES) {
    await t.test(
      `${mode}: remove, assert, restore across all occurrences`,
      () => {
        const document = makeFullBelt();
        assert.equal(validate(mode, document).valid, true);

        for (const occurrence of fullOccurrences) {
          const target = getAt(document, occurrence.path);
          const saved = target[occurrence.property];
          assert.equal(saved, SHARED_NAME);

          delete target[occurrence.property];
          assert.equal(
            countOccurrences(document, fullOccurrences),
            fullOccurrences.length - 1,
            `${occurrence.label}: all other namesakes must remain present`,
          );
          assertRequiredError(
            mode,
            document,
            occurrence.path,
            occurrence.property,
          );

          target[occurrence.property] = saved;
          assert.equal(
            validate(mode, document).valid,
            true,
            `${mode}: restoring ${occurrence.label} must make the belt valid again`,
          );
        }
      },
    );
  }
});

test("removing each required property at belt, skill, server, and tool levels fails at its own instancePath", async (t) => {
  const cases = [
    { label: "belt.format_version", path: [], property: "format_version" },
    { label: "belt.name", path: [], property: "name" },
    { label: "belt.version", path: [], property: "version" },
    { label: "belt.items", path: [], property: "items" },
    { label: "skill[0].kind", path: ["items", 0], property: "kind" },
    { label: "skill[0].name", path: ["items", 0], property: "name" },
    { label: "skill[0].repo", path: ["items", 0], property: "repo" },
    { label: "skill[0].path", path: ["items", 0], property: "path" },
    { label: "skill[0].commit", path: ["items", 0], property: "commit" },
    { label: "skill[2].kind", path: ["items", 2], property: "kind" },
    { label: "skill[2].repo", path: ["items", 2], property: "repo" },
    { label: "skill[2].path", path: ["items", 2], property: "path" },
    { label: "skill[2].commit", path: ["items", 2], property: "commit" },
    { label: "server[1].kind", path: ["items", 1], property: "kind" },
    { label: "server[1].server", path: ["items", 1], property: "server" },
    { label: "server[1].tools", path: ["items", 1], property: "tools" },
    { label: "server[3].kind", path: ["items", 3], property: "kind" },
    { label: "server[3].server", path: ["items", 3], property: "server" },
    { label: "server[3].tools", path: ["items", 3], property: "tools" },
    {
      label: "server[1].tools[0].name",
      path: ["items", 1, "tools", 0],
      property: "name",
    },
    {
      label: "server[1].tools[0].fingerprint",
      path: ["items", 1, "tools", 0],
      property: "fingerprint",
    },
    {
      label: "server[1].tools[1].fingerprint",
      path: ["items", 1, "tools", 1],
      property: "fingerprint",
    },
    {
      label: "server[3].tools[0].fingerprint",
      path: ["items", 3, "tools", 0],
      property: "fingerprint",
    },
  ];

  for (const mode of MODES) {
    await t.test(`${mode}: sequential remove-and-restore`, () => {
      const document = makeFullBelt();
      assert.equal(validate(mode, document).valid, true);

      for (const entry of cases) {
        const target = getAt(document, entry.path);
        const saved = target[entry.property];

        delete target[entry.property];
        assertRequiredError(mode, document, entry.path, entry.property);

        target[entry.property] = saved;
        assert.equal(
          validate(mode, document).valid,
          true,
          `${mode}: restoring ${entry.label} must restore validity`,
        );
      }
    });
  }
});

test("reordered minimal belt preserves error attribution across repeated names", async (t) => {
  const occurrences = [
    { path: [], property: "name" },
    { path: ["items", 0], property: "server" },
    { path: ["items", 0, "tools", 0], property: "name" },
    { path: ["items", 1], property: "name" },
    { path: ["items", 2], property: "server" },
    { path: ["items", 2, "tools", 0], property: "name" },
    { path: ["items", 2, "tools", 1], property: "name" },
  ];

  for (const mode of MODES) {
    await t.test(mode, () => {
      const document = makeMinimalBelt();
      assert.equal(validate(mode, document).valid, true);

      for (const occurrence of occurrences) {
        const target = getAt(document, occurrence.path);
        const saved = target[occurrence.property];

        delete target[occurrence.property];
        assertRequiredError(
          mode,
          document,
          occurrence.path,
          occurrence.property,
        );

        target[occurrence.property] = saved;
        assert.equal(validate(mode, document).valid, true);
      }
    });
  }
});

test("alternative server address requirements apply in portable mode while local allows addressless servers", async (t) => {
  await t.test(
    "removing package or url from one server while another retains its address",
    () => {
      const document = makeFullBelt();
      const origins = [
        { label: "server[1].package", path: ["items", 1], property: "package" },
        { label: "server[3].url", path: ["items", 3], property: "url" },
      ];

      for (const origin of origins) {
        const target = getAt(document, origin.path);
        const saved = target[origin.property];

        delete target[origin.property];

        // Local mode permits an addressless server.
        assert.equal(
          validate("local", document).valid,
          true,
          `local: removing ${origin.label} must remain valid`,
        );

        // Portable mode requires either package or url at that exact server path.
        const instancePath = toInstancePath(origin.path);
        const portable = validate("portable", document);
        assert.equal(
          portable.valid,
          false,
          `portable: removing ${origin.label} must fail`,
        );
        assert.ok(
          portable.errors.some(
            (error) =>
              error.keyword === "anyOf" && error.instancePath === instancePath,
          ),
          `portable: expected anyOf error at ${instancePath}; got ${JSON.stringify(portable.errors)}`,
        );
        for (const requiredOrigin of ["package", "url"]) {
          assert.ok(
            portable.errors.some(
              (error) =>
                error.keyword === "required" &&
                error.instancePath === instancePath &&
                error.params.missingProperty === requiredOrigin,
            ),
            `portable: expected required error for "${requiredOrigin}" at ${instancePath}; got ${JSON.stringify(portable.errors)}`,
          );
        }

        target[origin.property] = saved;
        assert.equal(validate("portable", document).valid, true);
        assert.equal(validate("local", document).valid, true);
      }
    },
  );

  await t.test("valid local addressless server control", () => {
    const control = {
      format_version: 1,
      name: SHARED_NAME,
      version: "1.0.0",
      items: [
        makeSkill("skills/local-control"),
        makeServer(null, [makeTool(FINGERPRINT_A)]),
      ],
    };

    assert.equal(validate("local", control).valid, true);

    const portable = validate("portable", control);
    assert.equal(portable.valid, false);
    assert.ok(
      portable.errors.some(
        (error) =>
          error.keyword === "anyOf" && error.instancePath === "/items/1",
      ),
      `expected anyOf error for addressless server; got ${JSON.stringify(portable.errors)}`,
    );
    assertRequiredError("portable", control, ["items", 1], "package");
    assertRequiredError("portable", control, ["items", 1], "url");
  });

  await t.test(
    "server with both package and url is rejected in both modes",
    () => {
      for (const mode of MODES) {
        const document = makeFullBelt();
        document.items[1].url = URL_ORIGIN;
        const result = validate(mode, document);
        assert.equal(result.valid, false);
        assert.ok(
          result.errors.some(
            (error) =>
              error.keyword === "not" && error.instancePath === "/items/1",
          ),
          `${mode}: expected "not" error for conflicting origins; got ${JSON.stringify(result.errors)}`,
        );
      }
    },
  );
});
