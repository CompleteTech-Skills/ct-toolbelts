import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import {
  createToolCodeApi,
  schemaToType,
} from "../packages/server/src/tool-code-api.ts";

function checkWithTypeScript(source) {
  const fileName = "tool-shared-union-declaration.ts";
  const text = `${source}\n`;
  const sourceFile = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.ES2023,
    true,
    ts.ScriptKind.TS,
  );
  assert.equal(
    sourceFile.parseDiagnostics.length,
    0,
    sourceFile.parseDiagnostics
      .map((item) => ts.flattenDiagnosticMessageText(item.messageText, "\n"))
      .join("\n"),
  );
  const options = {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2023,
    lib: ["lib.es2023.d.ts"],
    skipLibCheck: true,
  };
  const defaultHost = ts.createCompilerHost(options);
  const host = {
    ...defaultHost,
    getSourceFile(name, languageVersion, onError, shouldCreate) {
      if (name === fileName) return sourceFile;
      return defaultHost.getSourceFile(
        name,
        languageVersion,
        onError,
        shouldCreate,
      );
    },
    fileExists(name) {
      return name === fileName || defaultHost.fileExists(name);
    },
    readFile(name) {
      return name === fileName ? text : defaultHost.readFile(name);
    },
  };
  const program = ts.createProgram([fileName], options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.equal(
    diagnostics.length,
    0,
    diagnostics
      .map((item) => ts.flattenDiagnosticMessageText(item.messageText, "\n"))
      .join("\n"),
  );
}

test("keeps shared fields on object union branches", () => {
  const type = schemaToType({
    type: "object",
    properties: {
      tenant: { type: "string" },
      "shared-name": { type: "boolean" },
    },
    required: ["tenant"],
    anyOf: [
      {
        type: "object",
        properties: { kind: { const: "text" }, text: { type: "string" } },
        required: ["kind", "text"],
      },
      {
        type: "object",
        properties: { kind: { const: "count" }, count: { type: "number" } },
        required: ["kind", "count"],
      },
    ],
  });

  checkWithTypeScript(
    [
      `type Input = ${type};`,
      `const text: Input = { tenant: "acme", kind: "text", text: "hello", "shared-name": true };`,
      `const count: Input = { tenant: "acme", kind: "count", count: 3 };`,
      `// @ts-expect-error shared required field is missing`,
      `const missingTenant: Input = { kind: "text", text: "hello" };`,
      `// @ts-expect-error discriminant and branch field must agree`,
      `const incompatible: Input = { tenant: "acme", kind: "other", text: "hello" };`,
    ].join("\n"),
  );
  assert.match(type, /"shared-name"\?: boolean/u);
  assert.match(type, /tenant: string/u);
});

test("refreshes shared union declarations when a definition changes", async () => {
  const api = createToolCodeApi();
  const tool = (field) => ({
    name: "choose",
    inputSchema: {
      type: "object",
      properties: { tenant: { type: "string" }, [field]: { type: "boolean" } },
      required: ["tenant"],
      oneOf: [
        {
          type: "object",
          properties: { kind: { const: "a" } },
          required: ["kind"],
        },
        {
          type: "object",
          properties: { kind: { const: "b" } },
          required: ["kind"],
        },
      ],
    },
    outputSchema: { type: "object" },
  });

  await api.update([{ server: "srv", tool: tool("first") }]);
  const before = api.lookUp("srv/choose").declaration;
  checkWithTypeScript(
    before.replace("function choose", "declare function choose"),
  );
  await api.update([{ server: "srv", tool: tool("second") }]);
  const after = api.lookUp("srv/choose").declaration;
  assert.notEqual(after, before);
  assert.match(after, /second\?: boolean/u);
  assert.doesNotMatch(after, /first\?: boolean/u);
  checkWithTypeScript(
    after.replace("function choose", "declare function choose"),
  );
});

test("falls back to typed branches when shared fields cannot be merged", async () => {
  const branches = [
    {
      type: "object",
      properties: { kind: { const: "a" }, x: { type: "string" } },
      required: ["kind", "x"],
    },
    {
      type: "object",
      properties: { kind: { const: "b" }, y: { type: "number" } },
      required: ["kind", "y"],
    },
  ];
  const api = createToolCodeApi();
  for (const unionKey of ["anyOf", "oneOf"]) {
    for (const extra of [
      { additionalProperties: false },
      { discriminator: { propertyName: "kind" } },
      { minProperties: 2 },
      { "x-order": ["kind"] },
    ]) {
      const schema = {
        type: "object",
        properties: { tenant: { type: "string" }, kind: {}, x: {}, y: {} },
        required: ["tenant"],
        [unionKey]: branches,
        ...extra,
      };
      const type = schemaToType(schema);
      assert.notEqual(type, "unknown", `${unionKey}: ${JSON.stringify(extra)}`);
      checkWithTypeScript(
        [
          `type Input = ${type};`,
          `const a: Input = { kind: "a", x: "ok" };`,
          `const b: Input = { kind: "b", y: 3 };`,
          `// @ts-expect-error incompatible branch field`,
          `const bad: Input = { kind: "a", x: 3 };`,
          `// @ts-expect-error missing branch field`,
          `const missing: Input = { kind: "b" };`,
        ].join("\n"),
      );
      await api.update([
        {
          server: "srv",
          tool: { name: "choose", inputSchema: schema, outputSchema: schema },
        },
      ]);
      const declaration = api.lookUp("srv/choose").declaration;
      assert.match(declaration, /input: \{ kind: "a"/u);
      assert.match(declaration, /Promise<\{ kind: "a"/u);
      checkWithTypeScript(
        declaration.replace("function choose", "declare function choose"),
      );
    }
  }
});

test("falls back when a shared union branch closes its object", () => {
  for (const unionKey of ["anyOf", "oneOf"]) {
    for (const branch of [
      {
        type: "object",
        properties: { tenant: { type: "string" }, kind: { const: "a" } },
        required: ["tenant", "kind"],
        additionalProperties: false,
      },
      { $ref: "#/$defs/ClosedBranch" },
    ]) {
      const type = schemaToType({
        $defs: {
          ClosedBranch: {
            type: "object",
            properties: { tenant: { type: "string" }, kind: { const: "a" } },
            required: ["tenant", "kind"],
            additionalProperties: false,
          },
        },
        type: "object",
        properties: { tenant: { type: "string" } },
        required: ["tenant"],
        [unionKey]: [branch],
      });

      checkWithTypeScript(
        [
          `type Input = ${type};`,
          `const valid: Input = { tenant: "acme", kind: "a" };`,
          `// @ts-expect-error closed branch rejects undeclared keys`,
          `const extra: Input = { tenant: "acme", kind: "a", typo: 1 };`,
        ].join("\n"),
      );
    }
  }
});

test("parenthesizes optional tuple intersections from shared fields", () => {
  const type = schemaToType({
    type: "array",
    minItems: 1,
    prefixItems: [
      { type: "string" },
      {
        type: "object",
        properties: { tenant: { type: "string" } },
        required: ["tenant"],
        anyOf: [
          {
            type: "object",
            properties: { kind: { const: "a" } },
            required: ["kind"],
          },
        ],
      },
    ],
  });

  checkWithTypeScript(
    [
      `type Input = ${type};`,
      `const valid: Input = ["acme"];`,
      `const withBranch: Input = ["acme", { tenant: "acme", kind: "a" }];`,
    ].join("\n"),
  );
  assert.match(type, /\)\?/u);
});

test("resolves shared field references at a root with an id", () => {
  const type = schemaToType({
    $id: "https://example.test/root",
    $defs: { tenant: { type: "string" } },
    type: "object",
    properties: { tenant: { $ref: "#/$defs/tenant" } },
    required: ["tenant"],
    anyOf: [
      {
        type: "object",
        properties: { kind: { const: "a" } },
        required: ["kind"],
      },
      {
        type: "object",
        properties: { kind: { const: "b" } },
        required: ["kind"],
      },
    ],
  });

  checkWithTypeScript(
    [
      `type Input = ${type};`,
      `const valid: Input = { tenant: "acme", kind: "a" };`,
      `// @ts-expect-error tenant is a string`,
      `const invalid: Input = { tenant: 42, kind: "a" };`,
    ].join("\n"),
  );
  assert.match(type, /tenant: string/u);
  assert.doesNotMatch(type, /tenant: unknown/u);
});
