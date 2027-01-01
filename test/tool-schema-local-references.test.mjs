import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import {
  createToolCodeApi,
  schemaToType,
} from "../packages/server/src/tool-code-api.ts";

function checkDeclarationWithTypeScript(declaration) {
  const fileName = "tool-declaration.d.ts";
  const source = `${declaration}\n`;
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.ES2023,
    true,
    ts.ScriptKind.TS,
  );
  const syntaxDiagnostics = sourceFile.parseDiagnostics ?? [];
  assert.equal(
    syntaxDiagnostics.length,
    0,
    syntaxDiagnostics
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
      return name === fileName ? source : defaultHost.readFile(name);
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

test("resolves local JSON Pointer references independently against input and output schemas", async () => {
  const api = createToolCodeApi();
  await api.update([
    {
      server: "srv",
      tool: {
        name: "convert",
        description: "Convert an item",
        inputSchema: {
          $defs: {
            Payload: {
              type: "object",
              properties: {
                id: { type: "string" },
                note: { type: "string" },
              },
              required: ["id"],
              additionalProperties: false,
            },
          },
          type: "object",
          properties: {
            item: { $ref: "#/$defs/Payload", description: "Input payload" },
          },
          required: ["item"],
          additionalProperties: false,
        },
        outputSchema: {
          $defs: {
            Payload: {
              type: "object",
              properties: {
                ok: { type: "boolean" },
                count: { type: "integer" },
              },
              required: ["ok"],
              additionalProperties: false,
            },
          },
          $ref: "#/$defs/Payload",
        },
      },
    },
    {
      server: "srv",
      tool: {
        name: "missing_in_output",
        description: "Output ref must not leak from input",
        inputSchema: {
          $defs: {
            Shared: { type: "string" },
          },
          type: "object",
          properties: { value: { $ref: "#/$defs/Shared" } },
          required: ["value"],
          additionalProperties: false,
        },
        outputSchema: {
          $ref: "#/$defs/Shared",
        },
      },
    },
  ]);

  const convert = api.lookUp("srv/convert").declaration;
  checkDeclarationWithTypeScript(convert);
  assert.equal(
    convert,
    "/** Convert an item */\nfunction convert(input: { item: { id: string; note?: string } }): Promise<{ ok: boolean; count?: number }>;",
  );

  const missing = api.lookUp("srv/missing_in_output").declaration;
  checkDeclarationWithTypeScript(missing);
  assert.ok(missing.includes("input: { value: string }"));
  assert.ok(missing.endsWith("Promise<unknown>;"));

  const list = api.list();
  assert.equal(list.length, 2);
  for (const entry of list) {
    assert.deepEqual(Object.keys(entry).sort(), ["call", "key", "summary"]);
    assert.ok(!entry.summary.includes("$defs"));
    assert.ok(!entry.summary.includes("Payload"));
  }
});

test("resolves escaped property names, percent-encoded fragments, and nested arrays", () => {
  const schema = {
    $defs: {
      "a/b": { type: "string" },
      "c~d": { type: "number" },
      "~1": { type: "boolean" },
      "with space": { const: "ok" },
      "100%": { type: "null" },
      "": { enum: ["empty"] },
      matrix: [
        [{ type: "string" }],
        [
          { type: "number" },
          {
            type: "object",
            properties: {
              flag: { $ref: "#/$defs/~01" },
            },
            required: ["flag"],
            additionalProperties: false,
          },
        ],
      ],
    },
    type: "object",
    properties: {
      slash: { $ref: "#/$defs/a~1b" },
      tilde: { $ref: "#/$defs/c~0d" },
      literalEscape: { $ref: "#/$defs/~01" },
      spaced: { $ref: "#/$defs/with%20space" },
      percent: { $ref: "#/$defs/100%25" },
      empty: { $ref: "#/$defs/" },
      nested: { $ref: "#/$defs/matrix/1/1" },
    },
    required: ["slash", "nested"],
    additionalProperties: false,
  };

  const type = schemaToType(schema);
  assert.equal(
    type,
    '{ slash: string; tilde?: number; literalEscape?: boolean; spaced?: "ok"; percent?: null; empty?: "empty"; nested: { flag: boolean } }',
  );
  checkDeclarationWithTypeScript(`declare const value: ${type};`);
});

test("keeps large ref-free schemas fully typed without spending the reference budget", () => {
  const properties = Object.fromEntries(
    Array.from({ length: 120 }, (_, index) => [
      `field_${index}`,
      {
        type: "object",
        properties: { x: { type: "string" } },
        additionalProperties: false,
      },
    ]),
  );
  const type = schemaToType({
    type: "object",
    properties,
    additionalProperties: false,
  });
  assert.equal(type.match(/: \{ x\?: string \}/g)?.length, 120);
  assert.ok(!type.includes("unknown"));
});

test("does not resolve references against an outer root inside a nested schema resource", () => {
  const schema = {
    $defs: { Value: { type: "string" } },
    type: "object",
    properties: {
      nested: {
        $id: "nested-resource",
        $defs: { Value: { type: "number" } },
        type: "object",
        properties: { value: { $ref: "#/$defs/Value" } },
        required: ["value"],
        additionalProperties: false,
      },
    },
    additionalProperties: false,
  };
  assert.equal(schemaToType(schema), "{ nested?: { value: unknown } }");
});

test("does not resolve references when a pointer walks into a nested resource", () => {
  const direct = {
    $defs: {
      Value: { type: "string" },
      A: {
        $id: "nested",
        $defs: { Value: { type: "number" } },
        properties: { x: { $ref: "#/$defs/Value" } },
      },
    },
    type: "object",
    properties: { p: { $ref: "#/$defs/A/properties/x" } },
    required: ["p"],
  };
  assert.equal(schemaToType(direct), "{ p: unknown; [key: string]: unknown }");

  const deeper = {
    $defs: {
      Value: { type: "string" },
      A: {
        $id: "nested",
        $defs: { Value: { type: "number" } },
        properties: {
          y: {
            type: "object",
            properties: { x: { $ref: "#/$defs/Value" } },
            required: ["x"],
          },
        },
      },
    },
    type: "object",
    properties: { p: { $ref: "#/$defs/A/properties/y" } },
    required: ["p"],
  };
  assert.equal(schemaToType(deeper), "{ p: unknown; [key: string]: unknown }");
});

test("keeps two tools with different definitions under the same pointer distinct and updates on change", async () => {
  const api = createToolCodeApi();
  const makeTool = (name, field, fieldType) => ({
    server: "srv",
    tool: {
      name,
      description: `Tool ${name}`,
      inputSchema: {
        $defs: {
          Item: {
            type: "object",
            properties: { [field]: { type: fieldType } },
            required: [field],
            additionalProperties: false,
          },
        },
        $ref: "#/$defs/Item",
      },
      outputSchema: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        additionalProperties: false,
      },
    },
  });

  await api.update([
    makeTool("alpha", "label", "string"),
    makeTool("beta", "size", "integer"),
  ]);

  const alphaBefore = api.lookUp("srv/alpha");
  const betaBefore = api.lookUp("srv/beta");
  checkDeclarationWithTypeScript(alphaBefore.declaration);
  checkDeclarationWithTypeScript(betaBefore.declaration);
  assert.ok(alphaBefore.declaration.includes("input: { label: string }"));
  assert.ok(betaBefore.declaration.includes("input: { size: number }"));

  const updateResult = await api.update([
    makeTool("alpha", "score", "number"),
    makeTool("beta", "size", "integer"),
  ]);
  assert.deepEqual(updateResult, { created: ["srv/alpha"], removed: [] });

  const alphaAfter = api.lookUp("srv/alpha");
  const betaAfter = api.lookUp("srv/beta");
  checkDeclarationWithTypeScript(alphaAfter.declaration);
  assert.notEqual(alphaAfter.fingerprint, alphaBefore.fingerprint);
  assert.ok(alphaAfter.declaration.includes("input: { score: number }"));
  assert.equal(betaAfter.fingerprint, betaBefore.fingerprint);
  assert.equal(betaAfter.declaration, betaBefore.declaration);
});

test("handles recursive and mutually recursive shapes conservatively without throwing", () => {
  const selfRoot = {
    type: "object",
    properties: {
      name: { type: "string" },
      next: { $ref: "#" },
    },
    required: ["name"],
    additionalProperties: false,
  };
  assert.equal(schemaToType(selfRoot), "{ name: string; next?: unknown }");

  const tree = {
    $defs: {
      Node: {
        type: "object",
        properties: {
          value: { type: "string" },
          children: {
            type: "array",
            items: { $ref: "#/$defs/Node" },
          },
        },
        required: ["value"],
        additionalProperties: false,
      },
    },
    $ref: "#/$defs/Node",
  };
  const treeType = schemaToType(tree);
  assert.equal(treeType, "{ value: string; children?: Array<unknown> }");
  checkDeclarationWithTypeScript(`declare const tree: ${treeType};`);

  const mutual = {
    $defs: {
      A: { $ref: "#/$defs/B" },
      B: { $ref: "#/$defs/A" },
    },
    $ref: "#/$defs/A",
  };
  assert.equal(schemaToType(mutual), "unknown");
});

test("falls back to unknown for unresolved, external, malformed, prototype, and unsupported combined references", () => {
  const cases = [
    { $ref: "#/$defs/missing" },
    { $defs: { ok: { type: "string" } }, $ref: "#/$defs/ok~2" },
    { $defs: { ok: { type: "string" } }, $ref: "#/$defs/ok~" },
    { $defs: { ok: { type: "string" } }, $ref: "#/$defs/bad%ZZ" },
    { $defs: { list: [{ type: "string" }] }, $ref: "#/$defs/list/01" },
    { $defs: { list: [{ type: "string" }] }, $ref: "#/$defs/list/-1" },
    { $defs: { list: [{ type: "string" }] }, $ref: "#/$defs/list/2" },
    { $ref: "#/constructor" },
    { $ref: "#/__proto__" },
    { $ref: "#/toString" },
    { $ref: "https://example.com/schema.json#/$defs/Item" },
    { $ref: "./other.json#/$defs/Item" },
    { $ref: "other.json" },
    { $ref: "#anchor-name" },
    { $ref: 123 },
    {
      $defs: {
        Base: { type: "object", properties: { a: { type: "string" } } },
      },
      $ref: "#/$defs/Base",
      properties: { b: { type: "number" } },
    },
    {
      $defs: {
        Base: { type: "object", properties: { a: { type: "string" } } },
      },
      $ref: "#/$defs/Base",
      required: ["a"],
    },
    {
      $defs: { Base: { type: "string" } },
      $ref: "#/$defs/Base",
      type: "string",
    },
    {
      $defs: { Base: { type: "string" } },
      $ref: "#/$defs/Base",
      allOf: [{ type: "string" }],
    },
    {
      $defs: { Base: { type: "string" } },
      $ref: "#/$defs/Base",
      anyOf: [{ type: "number" }],
    },
  ];
  for (const schema of cases) {
    assert.equal(schemaToType(schema), "unknown", JSON.stringify(schema));
  }

  const deepPointer = `#/${Array.from({ length: 65 }, () => "a").join("/")}`;
  assert.equal(schemaToType({ $ref: deepPointer }), "unknown");
});

test("bounds expansion when many fields share a definition or nest exponentially", () => {
  const properties = {};
  for (let index = 0; index < 80; index += 1) {
    properties[`field_${index}`] = { $ref: "#/$defs/Shared" };
  }
  const wide = {
    $defs: {
      Shared: {
        type: "object",
        properties: {
          id: { type: "string" },
          count: { type: "number" },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
    type: "object",
    properties,
    additionalProperties: false,
  };
  const wideType = schemaToType(wide);
  checkDeclarationWithTypeScript(`declare const wide: ${wideType};`);
  assert.ok(wideType.includes("field_0?: { id: string; count?: number }"));
  assert.ok(wideType.includes("field_79?: unknown"));
  assert.ok(wideType.length < 4000);

  const exponential = {
    $defs: {
      d0: {
        type: "object",
        properties: { a: { type: "string" }, b: { type: "string" } },
        additionalProperties: false,
      },
      d1: {
        type: "object",
        properties: { a: { $ref: "#/$defs/d0" }, b: { $ref: "#/$defs/d0" } },
        additionalProperties: false,
      },
      d2: {
        type: "object",
        properties: { a: { $ref: "#/$defs/d1" }, b: { $ref: "#/$defs/d1" } },
        additionalProperties: false,
      },
      d3: {
        type: "object",
        properties: { a: { $ref: "#/$defs/d2" }, b: { $ref: "#/$defs/d2" } },
        additionalProperties: false,
      },
      d4: {
        type: "object",
        properties: { a: { $ref: "#/$defs/d3" }, b: { $ref: "#/$defs/d3" } },
        additionalProperties: false,
      },
    },
    $ref: "#/$defs/d4",
  };
  const expType = schemaToType(exponential);
  checkDeclarationWithTypeScript(`declare const exp: ${expType};`);
  assert.ok(expType.includes("unknown"));
  assert.ok(expType.length < 4000);
});
