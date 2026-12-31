import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const reference = await readFile(
  new URL("../docs/belt-format.md", import.meta.url),
  "utf8",
);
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

function skill(name = "example-skill") {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/example-skills",
    path: `skills/${name}`,
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
}

function toolServer(name = "example-server") {
  return {
    kind: "tool",
    server: name,
    package: "npm:example-tools@1.2.3",
    tools: [{ name: "example_tool", fingerprint: `sha256:${"a".repeat(64)}` }],
  };
}

function belt() {
  return {
    format_version: 1,
    name: "reference-example-contract",
    version: "1.0.0",
    items: [skill()],
  };
}

function parseFragment(source) {
  if (source.startsWith("{")) return JSON.parse(source);
  return JSON.parse(`{${source}}`);
}

function invalid(fragment, path, keyword, apply, repair) {
  return {
    fragment,
    valid: false,
    path,
    keyword,
    apply,
    repair,
  };
}

const cases = new Map([
  [
    '"commit": "0123456789abcdef"',
    invalid(
      '"commit": "0123456789abcdef"',
      "/items/0/commit",
      "pattern",
      (value) =>
        Object.assign(
          value.items[0],
          parseFragment('"commit": "0123456789abcdef"'),
        ),
      (value) =>
        (value.items[0].commit = "0123456789abcdef0123456789abcdef01234567"),
    ),
  ],
  [
    '"package": "npm:site-tools@latest"',
    invalid(
      '"package": "npm:site-tools@latest"',
      "/items/1/package",
      "pattern",
      (value) =>
        Object.assign(
          value.items[1],
          parseFragment('"package": "npm:site-tools@latest"'),
        ),
      (value) => (value.items[1].package = "npm:site-tools@1.2.3"),
    ),
  ],
  [
    '{"package":"npm:site-tools@1.2.3","url":"https://mcp.example.org"}',
    invalid(
      '{"package":"npm:site-tools@1.2.3","url":"https://mcp.example.org"}',
      "/items/1",
      "not",
      (value) =>
        Object.assign(
          value.items[1],
          parseFragment(
            '{"package":"npm:site-tools@1.2.3","url":"https://mcp.example.org"}',
          ),
        ),
      (value) => delete value.items[1].url,
    ),
  ],
  [
    '{"code_mode":true} at belt level',
    invalid(
      '{"code_mode":true} at belt level',
      "",
      "additionalProperties",
      (value) => Object.assign(value, parseFragment('{"code_mode":true}')),
      (value) => delete value.code_mode,
    ),
  ],
  [
    "belt, skill or server name with 65 characters",
    {
      fragment: "belt, skill or server name with 65 characters",
      valid: false,
      witnesses: [
        {
          label: "belt name",
          path: "/name",
          apply(value) {
            value.name = "n".repeat(65);
          },
          repair(value) {
            value.name = "n".repeat(64);
          },
        },
        {
          label: "skill name",
          path: "/items/0/name",
          apply(value) {
            value.items[0].name = "s".repeat(65);
          },
          repair(value) {
            value.items[0].name = "s".repeat(64);
          },
        },
        {
          label: "server name",
          path: "/items/1/server",
          apply(value) {
            value.items[1].server = "s".repeat(65);
          },
          repair(value) {
            value.items[1].server = "s".repeat(64);
          },
        },
      ],
      keyword: "maxLength",
    },
  ],
  [
    "tool name with 129 characters",
    invalid(
      "tool name with 129 characters",
      "/items/1/tools/0/name",
      "pattern",
      (value) => (value.items[1].tools[0].name = "t".repeat(129)),
      (value) => (value.items[1].tools[0].name = "t".repeat(128)),
    ),
  ],
  [
    "description with 501 characters",
    invalid(
      "description with 501 characters",
      "/description",
      "maxLength",
      (value) => (value.description = "d".repeat(501)),
      (value) => (value.description = "d".repeat(500)),
    ),
  ],
  [
    "51 entries in items",
    invalid(
      "51 entries in items",
      "/items",
      "maxItems",
      (value) => {
        value.items = Array.from({ length: 51 }, (_, index) =>
          skill(`skill-${index}`),
        );
      },
      (value) => {
        value.items = Array.from({ length: 50 }, (_, index) =>
          skill(`skill-${index}`),
        );
      },
    ),
  ],
  [
    "50 distinct entries in items",
    {
      fragment: "50 distinct entries in items",
      valid: true,
      apply(value) {
        value.items = Array.from({ length: 50 }, (_, index) =>
          skill(`skill-${index}`),
        );
      },
    },
  ],
]);

function readExamplesTable(markdown) {
  const section = markdown
    .split(/^## Invalid examples\s*$/m)[1]
    ?.split(/^## /m)[0];
  assert.ok(
    section,
    "docs/belt-format.md must contain the Invalid examples table",
  );
  return section
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith("|"))
    .slice(2)
    .map((line) => {
      const cells = line
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|");
      assert.equal(cells.length, 2, `expected two table cells: ${line}`);
      return cells.map((cell) =>
        cell.trim().replace(/`/g, "").replace(/\s+/g, " "),
      );
    });
}

const examples = readExamplesTable(reference);
const seen = new Set();
for (const [fragment, reason] of examples) {
  const specification = cases.get(fragment);
  assert.ok(
    specification,
    `unrecognized invalid example in docs/belt-format.md: ${fragment}`,
  );
  assert.ok(
    !seen.has(fragment),
    `duplicate invalid example in docs/belt-format.md: ${fragment}`,
  );
  seen.add(fragment);
  assert.ok(
    reason.length > 0,
    `missing reason for invalid example: ${fragment}`,
  );
  if (specification.valid) {
    test(`reference example is accepted: ${fragment}`, () => {
      const value = belt();
      specification.apply(value);
      for (const [mode, validate] of Object.entries(validators)) {
        assert.equal(
          validate(value),
          true,
          `${mode} should accept the valid boundary control`,
        );
      }
    });
    continue;
  }

  const witnesses = specification.witnesses ?? [specification];
  for (const witness of witnesses) {
    test(`reference example is rejected: ${fragment}${witness.label ? ` (${witness.label})` : ""}`, () => {
      const value = belt();
      value.items.push(toolServer());
      witness.apply(value);
      for (const [mode, validate] of Object.entries(validators)) {
        assert.equal(
          validate(value),
          false,
          `${mode} should reject ${fragment}`,
        );
        assert.ok(
          validate.errors?.some(
            (error) =>
              error.instancePath === witness.path &&
              error.keyword === specification.keyword &&
              (specification.keyword !== "additionalProperties" ||
                error.params.additionalProperty === "code_mode"),
          ),
          `${mode} should report ${specification.keyword} at ${witness.path}; got ${JSON.stringify(validate.errors)}`,
        );
        const corrected = structuredClone(value);
        witness.repair(corrected);
        assert.equal(
          validate(corrected),
          true,
          `${mode} should accept the corrected neighbor`,
        );
      }
    });
  }
}

for (const fragment of cases.keys()) {
  assert.ok(
    seen.has(fragment),
    `missing invalid example in docs/belt-format.md: ${fragment}`,
  );
}
