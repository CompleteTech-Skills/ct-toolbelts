import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const contributingPath = join(root, "CONTRIBUTING.md");
const schemaPath = join(root, "packages", "core", "src", "belt.schema.json");

const schema = JSON.parse(await readFile(schemaPath, "utf8"));
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);

const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};

const MODES = ["local", "portable"];
const SHA256_COMMIT =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function extractJsonBlocks(markdown) {
  const blocks = [];
  const pattern = /```json[ \t]*\r?\n([\s\S]*?)```/g;
  let match;
  while ((match = pattern.exec(markdown)) !== null) {
    blocks.push(match[1]);
  }
  return blocks;
}

// Mirrors the mandatory URL parser check documented in docs/belt-format.md.
function validateBeltWithUrlRule(belt, validateSchema) {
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

function problemMessages(result) {
  return result.ok ? [] : result.problems.map((p) => p.message);
}

function hasFieldError(result, field, message) {
  return (
    !result.ok &&
    result.problems.some(
      (p) =>
        p.field === field && (message === undefined || p.message === message),
    )
  );
}

function assertNoDuplicateToolNameError(result, context) {
  assert.equal(
    problemMessages(result).includes("Tool name is repeated on this server."),
    false,
    `${context}: unexpected repeated tool name error: ${JSON.stringify(result)}`,
  );
}

async function loadExamples() {
  const text = await readFile(contributingPath, "utf8");
  const blocks = extractJsonBlocks(text);
  assert.equal(
    blocks.length,
    5,
    "Expected five fenced JSON blocks in CONTRIBUTING.md",
  );
  const [dupSkill, repairedSkill, dupTool, repairedTool, sharedTool] =
    blocks.map((raw) => ({ raw, data: JSON.parse(raw) }));
  return { dupSkill, repairedSkill, dupTool, repairedTool, sharedTool };
}

function assertMutationOutcome(belt, expected) {
  const jsonText = JSON.stringify(belt, null, 2);
  const jsonCrlf = jsonText.replace(/\n/g, "\r\n");

  for (const mode of MODES) {
    const modeExpect = expected[mode] ?? expected;
    const validate = validators[mode];
    const ajvOk = validate(belt);
    assert.equal(
      ajvOk,
      modeExpect.ajvOk,
      `${mode} Ajv validity for ${expected.label}: ${JSON.stringify(validate.errors)}`,
    );

    if (modeExpect.ajvErrorPath !== undefined) {
      assert.ok(
        (validate.errors ?? []).some(
          (err) => err.instancePath === modeExpect.ajvErrorPath,
        ),
        `${mode} Ajv error path for ${expected.label}: expected ${modeExpect.ajvErrorPath}, got ${JSON.stringify(validate.errors)}`,
      );
    }

    const urlRuleOk = validateBeltWithUrlRule(belt, validate);
    assert.equal(
      urlRuleOk,
      modeExpect.urlRuleOk ?? modeExpect.ajvOk,
      `${mode} validateBelt URL rule for ${expected.label}`,
    );

    for (const [encoding, text] of [
      ["JSON", jsonText],
      ["JSON (CRLF)", jsonCrlf],
    ]) {
      const result = readBelt(text, mode);
      assert.equal(
        result.ok,
        modeExpect.readerOk,
        `${mode} ${encoding} readBelt validity for ${expected.label}: ${JSON.stringify(result)}`,
      );

      if (modeExpect.readerField !== undefined) {
        assert.ok(
          hasFieldError(
            result,
            modeExpect.readerField,
            modeExpect.readerMessage,
          ),
          `${mode} ${encoding} readBelt error for ${expected.label}: expected field ${modeExpect.readerField}${modeExpect.readerMessage ? ` (${modeExpect.readerMessage})` : ""}, got ${JSON.stringify(result)}`,
        );
      }

      if (expected.preserveNoSharedToolError) {
        assertNoDuplicateToolNameError(
          result,
          `${mode} ${encoding} ${expected.label}`,
        );
      }
    }
  }
}

test("CONTRIBUTING.md JSON examples distinguish structural validity from duplicate identity checks", async () => {
  const { dupSkill, repairedSkill, dupTool, repairedTool, sharedTool } =
    await loadExamples();

  const cases = [
    {
      name: "dup-skill",
      example: dupSkill,
      ajvOk: true,
      readerOk: false,
      readerChecks: [
        {
          field: "items[1]",
          message: "Skill repository and path are repeated.",
        },
      ],
      forbidCanonicalDuplicate: true,
    },
    {
      name: "repaired-skill",
      example: repairedSkill,
      ajvOk: true,
      readerOk: true,
      readerChecks: [],
      forbidCanonicalDuplicate: true,
    },
    {
      name: "dup-tool",
      example: dupTool,
      ajvOk: true,
      readerOk: false,
      readerChecks: [
        {
          field: "items[1].server",
          message: "Server name is repeated.",
        },
        {
          field: "items[0].tools[1].name",
          message: "Tool name is repeated on this server.",
        },
      ],
      forbidCanonicalDuplicate: true,
    },
    {
      name: "repaired-tool",
      example: repairedTool,
      ajvOk: true,
      readerOk: true,
      readerChecks: [],
      forbidCanonicalDuplicate: true,
    },
    {
      name: "shared-tool-name",
      example: sharedTool,
      ajvOk: true,
      readerOk: true,
      readerChecks: [],
      forbidCanonicalDuplicate: true,
    },
  ];

  for (const item of cases) {
    for (const mode of MODES) {
      const validate = validators[mode];
      assert.equal(
        validate(item.example.data),
        item.ajvOk,
        `${item.name} (${mode}) Ajv validity: ${JSON.stringify(validate.errors)}`,
      );
      assert.equal(
        validateBeltWithUrlRule(item.example.data, validate),
        item.ajvOk,
        `${item.name} (${mode}) validateBelt URL rule validity`,
      );

      for (const [encoding, text] of [
        ["raw", item.example.raw],
        ["CRLF", item.example.raw.replace(/\r?\n/g, "\r\n")],
      ]) {
        const result = readBelt(text, mode);
        assert.equal(
          result.ok,
          item.readerOk,
          `${item.name} (${mode}, ${encoding}) readBelt validity: ${JSON.stringify(result)}`,
        );

        if (item.forbidCanonicalDuplicate) {
          assert.equal(
            problemMessages(result).includes("Duplicate entry."),
            false,
            `${item.name} (${mode}, ${encoding}) should not fail canonical uniqueItems duplicate check`,
          );
        }

        for (const check of item.readerChecks) {
          assert.ok(
            hasFieldError(result, check.field, check.message),
            `${item.name} (${mode}, ${encoding}) missing ${check.field} (${check.message}): ${JSON.stringify(result)}`,
          );
        }
      }
    }
  }

  assert.notEqual(
    sharedTool.data.items[0].server,
    sharedTool.data.items[1].server,
  );
  assert.equal(
    sharedTool.data.items[0].tools[0].name,
    sharedTool.data.items[1].tools[0].name,
  );
});

test("single-field mutations on corrected skill example check version, repo, path, and commit", async (t) => {
  const { repairedSkill } = await loadExamples();
  const base = repairedSkill.data;

  const cases = [
    {
      label: "version with prerelease and build metadata",
      mutate: (b) => {
        b.version = "1.0.1-rc.1+build.4";
      },
      ajvOk: true,
      readerOk: true,
    },
    {
      label: "root folder spelling",
      mutate: (b) => {
        b.items[0].path = ".";
      },
      ajvOk: true,
      readerOk: true,
    },
    {
      label: "64-char sha256 commit pin",
      mutate: (b) => {
        b.items[0].commit = SHA256_COMMIT;
      },
      ajvOk: true,
      readerOk: true,
    },
    {
      label: "version with leading v",
      mutate: (b) => {
        b.version = "v1.0.0";
      },
      ajvOk: false,
      ajvErrorPath: "/version",
      readerOk: false,
      readerField: "version",
    },
    {
      label: "version with leading zero",
      mutate: (b) => {
        b.version = "01.0.0";
      },
      ajvOk: false,
      ajvErrorPath: "/version",
      readerOk: false,
      readerField: "version",
    },
    {
      label: "repo with uppercase owner",
      mutate: (b) => {
        b.items[0].repo = "github.com/Example-Org/sample-skills";
      },
      ajvOk: false,
      ajvErrorPath: "/items/0/repo",
      readerOk: false,
      readerField: "items[0].repo",
    },
    {
      label: "repo with https scheme",
      mutate: (b) => {
        b.items[0].repo = "https://github.com/example-org/sample-skills";
      },
      ajvOk: false,
      ajvErrorPath: "/items/0/repo",
      readerOk: false,
      readerField: "items[0].repo",
    },
    {
      label: "path with leading slash",
      mutate: (b) => {
        b.items[0].path = "/skills/site-check";
      },
      ajvOk: false,
      ajvErrorPath: "/items/0/path",
      readerOk: false,
      readerField: "items[0].path",
    },
    {
      label: "path with trailing slash",
      mutate: (b) => {
        b.items[0].path = "skills/site-check/";
      },
      ajvOk: false,
      ajvErrorPath: "/items/0/path",
      readerOk: false,
      readerField: "items[0].path",
    },
    {
      label: "path with parent traversal segment",
      mutate: (b) => {
        b.items[0].path = "skills/../site-check";
      },
      ajvOk: false,
      ajvErrorPath: "/items/0/path",
      readerOk: false,
      readerField: "items[0].path",
    },
    {
      label: "abbreviated commit pin",
      mutate: (b) => {
        b.items[0].commit = "89abcdef01234567";
      },
      ajvOk: false,
      ajvErrorPath: "/items/0/commit",
      readerOk: false,
      readerField: "items[0].commit",
    },
    {
      label: "uppercase commit pin",
      mutate: (b) => {
        b.items[0].commit = "89ABCDEF0123456789ABCDEF0123456789ABCDEF";
      },
      ajvOk: false,
      ajvErrorPath: "/items/0/commit",
      readerOk: false,
      readerField: "items[0].commit",
    },
  ];

  for (const entry of cases) {
    await t.test(entry.label, () => {
      const belt = structuredClone(base);
      entry.mutate(belt);
      assertMutationOutcome(belt, entry);
    });
  }
});

test("single-field mutations on corrected tool example check version, origins, url parser rule, and fingerprints", async (t) => {
  const { repairedTool } = await loadExamples();
  const base = repairedTool.data;

  const cases = [
    {
      label: "valid oci package pin",
      mutate: (b) => {
        b.items[0].package = "oci:ghcr.io/example-org/site-tools@1.2.3";
      },
      ajvOk: true,
      readerOk: true,
    },
    {
      label: "valid https server address",
      mutate: (b) => {
        delete b.items[0].package;
        b.items[0].url = "https://mcp.example.org/site-tools";
      },
      ajvOk: true,
      readerOk: true,
    },
    {
      label: "valid bracketed ipv6 server address",
      mutate: (b) => {
        delete b.items[0].package;
        b.items[0].url = "https://[2001:db8::1]/site-tools";
      },
      ajvOk: true,
      readerOk: true,
    },
    {
      label: "incomplete belt version",
      mutate: (b) => {
        b.version = "1.0";
      },
      ajvOk: false,
      ajvErrorPath: "/version",
      readerOk: false,
      readerField: "version",
    },
    {
      label: "floating npm package tag",
      mutate: (b) => {
        b.items[0].package = "npm:@example-org/site-tools@latest";
      },
      ajvOk: false,
      ajvErrorPath: "/items/0/package",
      readerOk: false,
      readerField: "items[0].package",
    },
    {
      label: "oci package with build metadata",
      mutate: (b) => {
        b.items[0].package = "oci:ghcr.io/example-org/site-tools@1.2.3+build.1";
      },
      ajvOk: false,
      ajvErrorPath: "/items/0/package",
      readerOk: false,
      readerField: "items[0].package",
    },
    {
      label: "http server address",
      mutate: (b) => {
        delete b.items[0].package;
        b.items[0].url = "http://mcp.example.org/site-tools";
      },
      ajvOk: false,
      ajvErrorPath: "/items/0/url",
      readerOk: false,
      readerField: "items[0].url",
    },
    {
      label: "server address with userinfo",
      mutate: (b) => {
        delete b.items[0].package;
        b.items[0].url = "https://user:secret@mcp.example.org/site-tools";
      },
      ajvOk: false,
      ajvErrorPath: "/items/0/url",
      readerOk: false,
      readerField: "items[0].url",
    },
    {
      label:
        "numeric host accepted by schema pattern but rejected by URL parser",
      mutate: (b) => {
        delete b.items[0].package;
        b.items[0].url = "https://256.1.1.1/site-tools";
      },
      ajvOk: true,
      urlRuleOk: false,
      readerOk: false,
      readerField: "items[0].url",
      readerMessage: "URL cannot be parsed.",
    },
    {
      label: "origin-less server allowed locally and rejected in portable mode",
      mutate: (b) => {
        delete b.items[0].package;
      },
      local: {
        ajvOk: true,
        urlRuleOk: true,
        readerOk: true,
      },
      portable: {
        ajvOk: false,
        ajvErrorPath: "/items/0",
        urlRuleOk: false,
        readerOk: false,
        readerField: "items[0]",
        readerMessage: "Portable tool servers require an origin.",
      },
    },
    {
      label: "conflicting package and url origins",
      mutate: (b) => {
        b.items[0].url = "https://mcp.example.org/site-tools";
      },
      ajvOk: false,
      ajvErrorPath: "/items/0",
      readerOk: false,
      readerField: "items[0]",
      readerMessage: "Conflicting origins.",
    },
    {
      label: "shortened tool fingerprint pin",
      mutate: (b) => {
        b.items[0].tools[1].fingerprint = `sha256:${"c".repeat(63)}`;
      },
      ajvOk: false,
      ajvErrorPath: "/items/0/tools/1/fingerprint",
      readerOk: false,
      readerField: "items[0].tools[1].fingerprint",
    },
    {
      label: "uppercase tool fingerprint pin",
      mutate: (b) => {
        b.items[0].tools[0].fingerprint = `sha256:${"B".repeat(64)}`;
      },
      ajvOk: false,
      ajvErrorPath: "/items/0/tools/0/fingerprint",
      readerOk: false,
      readerField: "items[0].tools[0].fingerprint",
    },
  ];

  for (const entry of cases) {
    await t.test(entry.label, () => {
      const belt = structuredClone(base);
      entry.mutate(belt);
      assertMutationOutcome(belt, entry);
    });
  }
});

test("shared tool name on two servers stays legal across field mutations", async (t) => {
  const { sharedTool } = await loadExamples();
  const base = sharedTool.data;

  const cases = [
    {
      label: "second server switches from package to valid https url",
      mutate: (b) => {
        delete b.items[1].package;
        b.items[1].url = "https://mcp.example.org/docs-tools";
      },
      ajvOk: true,
      readerOk: true,
      preserveNoSharedToolError: true,
    },
    {
      label: "second server tool uses wrong fingerprint prefix",
      mutate: (b) => {
        b.items[1].tools[0].fingerprint = `sha512:${"d".repeat(64)}`;
      },
      ajvOk: false,
      ajvErrorPath: "/items/1/tools/0/fingerprint",
      readerOk: false,
      readerField: "items[1].tools[0].fingerprint",
      preserveNoSharedToolError: true,
    },
    {
      label: "second server uses numeric host rejected by URL parser",
      mutate: (b) => {
        delete b.items[1].package;
        b.items[1].url = "https://256.1.1.1/docs-tools";
      },
      ajvOk: true,
      urlRuleOk: false,
      readerOk: false,
      readerField: "items[1].url",
      readerMessage: "URL cannot be parsed.",
      preserveNoSharedToolError: true,
    },
    {
      label: "colliding server names still isolate repeated server error",
      mutate: (b) => {
        b.items[1].server = "site-tools";
      },
      ajvOk: true,
      urlRuleOk: true,
      readerOk: false,
      readerField: "items[1].server",
      readerMessage: "Server name is repeated.",
      preserveNoSharedToolError: true,
    },
  ];

  for (const entry of cases) {
    await t.test(entry.label, () => {
      const belt = structuredClone(base);
      entry.mutate(belt);
      assertMutationOutcome(belt, entry);
    });
  }
});
