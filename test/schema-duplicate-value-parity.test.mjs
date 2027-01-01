import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { readBelt } from "../packages/core/src/belt-reader.ts";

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

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;

function reverseKeys(value) {
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, entry]) => [key, structuredClone(entry)]),
  );
}

function makeTool(name, fingerprint = FP_A) {
  return { name, fingerprint };
}

function makeSkill(overrides = {}) {
  return {
    kind: "skill",
    name: "site-review",
    repo: "github.com/example-org/skills",
    path: "skills/site-review",
    commit: COMMIT_A,
    found_on: ["skills.sh", "skillsmp"],
    ...overrides,
  };
}

function makeServer(overrides = {}) {
  const hasUrl = Object.hasOwn(overrides, "url");
  return {
    kind: "tool",
    server: "site-tools",
    ...(hasUrl ? {} : { package: "npm:@example-org/site-tools@1.2.3" }),
    tools: [makeTool("check_links", FP_A), makeTool("check_images", FP_B)],
    ...overrides,
  };
}

function makeBelt(items, overrides = {}) {
  return {
    format_version: 1,
    name: "duplicate-value-parity",
    version: "1.0.0",
    tasks: ["verify a website"],
    items,
    ...overrides,
  };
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

function readerMessagesFor(result, message) {
  return result.ok
    ? []
    : result.problems
        .filter((problem) => problem.message === message)
        .map((problem) => problem.field)
        .sort();
}

function toYaml(belt) {
  const text = stringifyYaml(belt, {
    aliasDuplicateObjects: false,
    lineWidth: 0,
  });
  assert.deepEqual(
    parseYaml(text),
    belt,
    "generated YAML must parse to the exact same value as the JSON input",
  );
  return text;
}

function assertParity(belt, expected) {
  const jsonText = JSON.stringify(belt, null, 2);
  const yamlText = toYaml(belt);
  const yamlCrlf = yamlText.replace(/\n/g, "\r\n");

  for (const mode of ["local", "portable"]) {
    const validate = validators[mode];
    const ajvOk = validate(belt);
    assert.equal(
      ajvOk,
      expected.ajvOk,
      `${mode} Ajv validity: got ${JSON.stringify(validate.errors)}`,
    );
    assert.deepEqual(
      uniqueItemPaths(validate.errors),
      [...expected.ajvUniquePaths].sort(),
      `${mode} Ajv uniqueItems instance paths`,
    );

    for (const [format, text] of [
      ["JSON", jsonText],
      ["YAML", yamlText],
      ["YAML (CRLF)", yamlCrlf],
    ]) {
      const result = readBelt(text, mode);
      assert.equal(
        result.ok,
        expected.readerOk,
        `${mode} ${format} readBelt validity: got ${JSON.stringify(result)}`,
      );
      assert.deepEqual(
        readerMessagesFor(result, "Duplicate entry."),
        [...expected.readerDuplicateFields].sort(),
        `${mode} ${format} readBelt canonical duplicate fields`,
      );
      if (expected.readerIdentityMessage !== undefined) {
        assert.deepEqual(
          readerMessagesFor(result, expected.readerIdentityMessage),
          [...expected.readerIdentityFields].sort(),
          `${mode} ${format} readBelt identity duplicate fields`,
        );
      } else {
        assert.deepEqual(
          readerMessagesFor(result, "Server name is repeated."),
          [],
          `${mode} ${format} readBelt must not report repeated server name`,
        );
        assert.deepEqual(
          readerMessagesFor(result, "Skill repository and path are repeated."),
          [],
          `${mode} ${format} readBelt must not report repeated skill repo/path`,
        );
        assert.deepEqual(
          readerMessagesFor(result, "Tool name is repeated on this server."),
          [],
          `${mode} ${format} readBelt must not report repeated tool name`,
        );
      }
    }
  }
}

test("valid belts with distinct entries pass Ajv and readBelt for all valid origins", async (t) => {
  const origins = [
    ["npm package", { package: "npm:@example-org/site-tools@1.2.3" }],
    ["oci package", { package: "oci:ghcr.io/example-org/site-tools@1.2.3" }],
    ["https url", { url: "https://mcp.example.org/site-tools" }],
  ];

  for (const [label, origin] of origins) {
    await t.test(label, () => {
      const belt = makeBelt([
        makeSkill(),
        makeServer(origin),
        makeServer({
          server: "other-tools",
          url: "https://mcp.example.org/other-tools",
          package: undefined,
          tools: [makeTool("check_links", FP_A)],
        }),
      ]);
      // Strip explicit undefined key so JSON and YAML match cleanly.
      delete belt.items[2].package;

      assertParity(belt, {
        ajvOk: true,
        ajvUniquePaths: [],
        readerOk: true,
        readerDuplicateFields: [],
      });
    });
  }
});

test("reordered tool lists make otherwise identical servers distinct under Ajv", async (t) => {
  for (const [label, origin] of [
    ["npm package", { package: "npm:@example-org/site-tools@1.2.3" }],
    ["https url", { url: "https://mcp.example.org/site-tools" }],
  ]) {
    await t.test(label, () => {
      const first = makeServer(origin);
      const second = {
        ...reverseKeys(first),
        tools: [...first.tools].reverse().map((tool) => reverseKeys(tool)),
      };
      const belt = makeBelt([first, second]);

      assertParity(belt, {
        ajvOk: true,
        ajvUniquePaths: [],
        readerOk: false,
        readerDuplicateFields: [],
        readerIdentityMessage: "Server name is repeated.",
        readerIdentityFields: ["items[1].server"],
      });
    });
  }
});

test("reordered found_on values make otherwise identical skills distinct under Ajv", () => {
  const first = makeSkill({
    found_on: ["skills.sh", "skillsmp", "lobehub"],
  });
  const second = {
    ...reverseKeys(first),
    found_on: ["lobehub", "skills.sh", "skillsmp"],
  };
  const belt = makeBelt([first, second]);

  assertParity(belt, {
    ajvOk: true,
    ajvUniquePaths: [],
    readerOk: false,
    readerDuplicateFields: [],
    readerIdentityMessage: "Skill repository and path are repeated.",
    readerIdentityFields: ["items[1]"],
  });
});

test("repeated mappings with property order differing at multiple depths fail uniqueItems", async (t) => {
  await t.test(
    "duplicate tool server with reordered server and tool keys",
    () => {
      const first = makeServer({
        url: "https://mcp.example.org/site-tools",
      });
      delete first.package;
      const second = {
        ...reverseKeys(first),
        tools: first.tools.map((tool) => reverseKeys(tool)),
      };
      const belt = makeBelt([first, second]);

      assertParity(belt, {
        ajvOk: false,
        ajvUniquePaths: ["/items"],
        readerOk: false,
        readerDuplicateFields: ["items[1]"],
        readerIdentityMessage: "Server name is repeated.",
        readerIdentityFields: ["items[1].server"],
      });
    },
  );

  await t.test("duplicate skill with reordered keys", () => {
    const first = makeSkill();
    const second = reverseKeys(first);
    const belt = makeBelt([first, second]);

    assertParity(belt, {
      ajvOk: false,
      ajvUniquePaths: ["/items"],
      readerOk: false,
      readerDuplicateFields: ["items[1]"],
      readerIdentityMessage: "Skill repository and path are repeated.",
      readerIdentityFields: ["items[1]"],
    });
  });

  await t.test("duplicate tool with reordered keys inside one server", () => {
    const tool = makeTool("check_links", FP_A);
    const belt = makeBelt([
      makeServer({
        tools: [tool, reverseKeys(tool)],
      }),
    ]);

    assertParity(belt, {
      ajvOk: false,
      ajvUniquePaths: ["/items/0/tools"],
      readerOk: false,
      readerDuplicateFields: ["items[0].tools[1]"],
      readerIdentityMessage: "Tool name is repeated on this server.",
      readerIdentityFields: ["items[0].tools[1].name"],
    });
  });
});

test("changed fingerprint and changed commit act as distinct controls under Ajv", async (t) => {
  await t.test("same tool name with changed fingerprint", () => {
    const belt = makeBelt([
      makeServer({
        tools: [makeTool("check_links", FP_A), makeTool("check_links", FP_C)],
      }),
    ]);

    assertParity(belt, {
      ajvOk: true,
      ajvUniquePaths: [],
      readerOk: false,
      readerDuplicateFields: [],
      readerIdentityMessage: "Tool name is repeated on this server.",
      readerIdentityFields: ["items[0].tools[1].name"],
    });
  });

  await t.test("same skill name, repo, and path with changed commit", () => {
    const belt = makeBelt([
      makeSkill({ commit: COMMIT_A }),
      reverseKeys(makeSkill({ commit: COMMIT_B })),
    ]);

    assertParity(belt, {
      ajvOk: true,
      ajvUniquePaths: [],
      readerOk: false,
      readerDuplicateFields: [],
      readerIdentityMessage: "Skill repository and path are repeated.",
      readerIdentityFields: ["items[1]"],
    });
  });
});

test("reports the exact failing collection when duplicates occur at two levels", async (t) => {
  await t.test("duplicate tools inside duplicate servers", () => {
    const dupTool = makeTool("check_links", FP_A);
    const first = makeServer({
      tools: [dupTool, reverseKeys(dupTool)],
    });
    const second = {
      ...reverseKeys(first),
      tools: [reverseKeys(dupTool), dupTool],
    };
    const belt = makeBelt([first, second]);

    assertParity(belt, {
      ajvOk: false,
      ajvUniquePaths: ["/items", "/items/0/tools", "/items/1/tools"],
      readerOk: false,
      readerDuplicateFields: [
        "items[0].tools[1]",
        "items[1]",
        "items[1].tools[1]",
      ],
      readerIdentityMessage: "Server name is repeated.",
      readerIdentityFields: ["items[1].server"],
    });
  });

  await t.test("duplicate found_on inside duplicate skills", () => {
    const first = makeSkill({
      found_on: ["skills.sh", "skills.sh"],
    });
    const second = reverseKeys(first);
    const belt = makeBelt([first, second]);

    assertParity(belt, {
      ajvOk: false,
      ajvUniquePaths: ["/items", "/items/0/found_on", "/items/1/found_on"],
      readerOk: false,
      readerDuplicateFields: [
        "items[0].found_on[1]",
        "items[1]",
        "items[1].found_on[1]",
      ],
      readerIdentityMessage: "Skill repository and path are repeated.",
      readerIdentityFields: ["items[1]"],
    });
  });

  await t.test("duplicate tools only in one server leaves /items clean", () => {
    const dupTool = makeTool("check_links", FP_A);
    const first = makeServer({
      tools: [dupTool, reverseKeys(dupTool)],
    });
    const second = makeServer({
      server: "other-tools",
      url: "https://mcp.example.org/other-tools",
      tools: [makeTool("check_links", FP_A), makeTool("check_images", FP_B)],
    });
    delete second.package;
    const belt = makeBelt([first, second]);

    assertParity(belt, {
      ajvOk: false,
      ajvUniquePaths: ["/items/0/tools"],
      readerOk: false,
      readerDuplicateFields: ["items[0].tools[1]"],
      readerIdentityMessage: "Tool name is repeated on this server.",
      readerIdentityFields: ["items[0].tools[1].name"],
    });
  });
});
