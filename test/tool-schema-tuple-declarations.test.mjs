import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import {
  createToolCodeApi,
  schemaToType,
} from "../packages/server/src/tool-code-api.ts";

function checkDeclarationWithTypeScript(declaration) {
  const fileName = "tool-tuple-declaration.d.ts";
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

test("represents fixed positional tuples with explicit length constraints", () => {
  const pair = schemaToType({
    type: "array",
    prefixItems: [{ type: "string" }, { type: "number" }],
    items: false,
    minItems: 2,
    maxItems: 2,
  });
  assert.equal(pair, "[string, number]");
  checkDeclarationWithTypeScript(`declare const value: ${pair};`);

  const tripleWithExactMin = schemaToType({
    type: "array",
    prefixItems: [{ type: "string" }, { type: "integer" }, { type: "boolean" }],
    items: false,
    minItems: 3,
  });
  assert.equal(tripleWithExactMin, "[string, number, boolean]");
  checkDeclarationWithTypeScript(`declare const value: ${tripleWithExactMin};`);

  const singleton = schemaToType({
    type: "array",
    prefixItems: [{ const: "ok" }],
    items: false,
    minItems: 1,
    maxItems: 1,
  });
  assert.equal(singleton, '["ok"]');
  checkDeclarationWithTypeScript(`declare const value: ${singleton};`);

  const emptyClosed = schemaToType({
    type: "array",
    prefixItems: [],
    items: false,
  });
  assert.equal(emptyClosed, "[]");
  checkDeclarationWithTypeScript(`declare const value: ${emptyClosed};`);
});

test("represents optional trailing elements and parenthesizes union members", () => {
  const optionalTail = schemaToType({
    type: "array",
    prefixItems: [{ type: "string" }, { type: "number" }, { type: "boolean" }],
    items: false,
    minItems: 1,
    maxItems: 3,
  });
  assert.equal(optionalTail, "[string, number?, boolean?]");
  checkDeclarationWithTypeScript(`declare const value: ${optionalTail};`);

  const allOptional = schemaToType({
    type: "array",
    prefixItems: [{ type: "string" }, { type: "number" }],
    items: false,
  });
  assert.equal(allOptional, "[string?, number?]");
  checkDeclarationWithTypeScript(`declare const value: ${allOptional};`);

  const truncatedByMaxItems = schemaToType({
    type: "array",
    prefixItems: [{ type: "string" }, { type: "number" }, { type: "boolean" }],
    items: true,
    minItems: 1,
    maxItems: 2,
  });
  assert.equal(truncatedByMaxItems, "[string, number?]");
  checkDeclarationWithTypeScript(
    `declare const value: ${truncatedByMaxItems};`,
  );

  const zeroMax = schemaToType({
    type: "array",
    prefixItems: [{ type: "string" }],
    items: { type: "number" },
    maxItems: 0,
  });
  assert.equal(zeroMax, "[]");
  checkDeclarationWithTypeScript(`declare const value: ${zeroMax};`);

  const unionOptional = schemaToType({
    type: "array",
    prefixItems: [
      { type: "string" },
      { enum: ["a", "b"] },
      { anyOf: [{ type: "number" }, { type: "null" }] },
    ],
    items: false,
    minItems: 1,
  });
  assert.equal(unionOptional, '[string, ("a" | "b")?, (number | null)?]');
  checkDeclarationWithTypeScript(`declare const value: ${unionOptional};`);
});

test("preserves prefix positions with open or typed trailing rest elements", () => {
  const openRest = schemaToType({
    type: "array",
    prefixItems: [{ type: "string" }, { type: "number" }],
    minItems: 2,
  });
  assert.equal(openRest, "[string, number, ...Array<unknown>]");
  checkDeclarationWithTypeScript(`declare const value: ${openRest};`);

  const typedRest = schemaToType({
    type: "array",
    prefixItems: [{ type: "string" }, { type: "number" }],
    items: { type: "boolean" },
    minItems: 1,
  });
  assert.equal(typedRest, "[string, number?, ...Array<boolean>]");
  checkDeclarationWithTypeScript(`declare const value: ${typedRest};`);

  const unionRest = schemaToType({
    type: "array",
    prefixItems: [{ type: "string" }],
    items: { anyOf: [{ type: "number" }, { type: "boolean" }] },
    minItems: 1,
  });
  assert.equal(unionRest, "[string, ...Array<number | boolean>]");
  checkDeclarationWithTypeScript(`declare const value: ${unionRest};`);

  const minBeyondPrefix = schemaToType({
    type: "array",
    prefixItems: [{ type: "string" }],
    items: { type: "number" },
    minItems: 3,
  });
  assert.equal(minBeyondPrefix, "[string, ...Array<number>]");
  checkDeclarationWithTypeScript(`declare const value: ${minBeyondPrefix};`);

  const emptyPrefixWithItems = schemaToType({
    type: "array",
    prefixItems: [],
    items: { type: "string" },
  });
  assert.equal(emptyPrefixWithItems, "Array<string>");

  const emptyPrefixOpen = schemaToType({
    type: "array",
    prefixItems: [],
  });
  assert.equal(emptyPrefixOpen, "Array<unknown>");
});

test("preserves homogeneous arrays and supports nullable and nested tuples", () => {
  assert.equal(
    schemaToType({ type: "array", items: { type: "string" } }),
    "Array<string>",
  );
  assert.equal(schemaToType({ type: "array" }), "Array<unknown>");

  const nullableTuple = schemaToType({
    type: ["array", "null"],
    prefixItems: [{ type: "number" }, { type: "number" }],
    items: false,
    minItems: 2,
    maxItems: 2,
  });
  assert.equal(nullableTuple, "[number, number] | null");
  checkDeclarationWithTypeScript(`declare const value: ${nullableTuple};`);

  const nested = schemaToType({
    type: "object",
    properties: {
      point: {
        type: "array",
        prefixItems: [{ type: "number" }, { type: "number" }],
        items: false,
        minItems: 2,
        maxItems: 2,
      },
      tags: {
        type: "array",
        items: { type: "string" },
      },
      matrix: {
        type: "array",
        prefixItems: [
          {
            type: "array",
            prefixItems: [{ type: "string" }, { type: "number" }],
            items: false,
            minItems: 2,
            maxItems: 2,
          },
        ],
        items: false,
        minItems: 1,
        maxItems: 1,
      },
    },
    required: ["point"],
    additionalProperties: false,
  });
  assert.equal(
    nested,
    "{ point: [number, number]; tags?: Array<string>; matrix?: [[string, number]] }",
  );
  checkDeclarationWithTypeScript(`declare const value: ${nested};`);
});

test("falls back permissively to Array<unknown> for unsupported or ambiguous combinations", () => {
  const unsupported = [
    { type: "array", prefixItems: { type: "string" } },
    {
      type: "array",
      prefixItems: Array.from({ length: 201 }, () => ({ type: "string" })),
      items: false,
    },
    {
      type: "array",
      prefixItems: [{ type: "string" }],
      minItems: -1,
    },
    {
      type: "array",
      prefixItems: [{ type: "string" }],
      minItems: 1.5,
    },
    {
      type: "array",
      prefixItems: [{ type: "string" }],
      maxItems: "2",
    },
    {
      type: "array",
      prefixItems: [{ type: "string" }],
      minItems: Number.NaN,
    },
    {
      type: "array",
      prefixItems: [{ type: "string" }, { type: "number" }],
      minItems: 2,
      maxItems: 1,
    },
    {
      type: "array",
      prefixItems: [{ type: "string" }],
      items: false,
      minItems: 2,
    },
    {
      type: "array",
      prefixItems: [{ type: "string" }],
      items: [{ type: "number" }],
    },
    {
      type: "array",
      prefixItems: [{ type: "string" }],
      items: "invalid",
    },
    {
      type: "array",
      prefixItems: [{ type: "string" }],
      additionalItems: { type: "number" },
    },
    {
      type: "array",
      prefixItems: [{ type: "string" }],
      unevaluatedItems: false,
    },
    {
      type: "array",
      prefixItems: [{ type: "string" }],
      contains: { type: "number" },
    },
    {
      type: "array",
      prefixItems: [{ type: "string" }],
      minContains: 1,
    },
    {
      type: "array",
      prefixItems: [{ type: "string" }],
      maxContains: 2,
    },
    {
      type: "array",
      items: [{ type: "string" }, { type: "number" }],
    },
  ];
  for (const schema of unsupported) {
    assert.equal(
      schemaToType(schema),
      "Array<unknown>",
      JSON.stringify(schema),
    );
  }
});

test("enforces recursion depth, cycle detection, sparse arrays, and node budget", () => {
  const sparse = new Array(2);
  sparse[1] = { type: "number" };
  assert.equal(
    schemaToType({
      type: "array",
      prefixItems: sparse,
      items: false,
      minItems: 2,
      maxItems: 2,
    }),
    "[unknown, number]",
  );

  const cyclic = {
    type: "array",
    prefixItems: [],
    items: false,
    minItems: 1,
    maxItems: 1,
  };
  cyclic.prefixItems.push(cyclic);
  assert.equal(schemaToType(cyclic), "[unknown]");

  let deep = { type: "string" };
  for (let index = 0; index < 12; index += 1) {
    deep = {
      type: "array",
      prefixItems: [deep],
      items: false,
      minItems: 1,
      maxItems: 1,
    };
  }
  const deepType = schemaToType(deep);
  assert.ok(deepType.includes("unknown"));
  checkDeclarationWithTypeScript(`declare const value: ${deepType};`);

  const budgeted = {
    $defs: {
      Cell: {
        type: "object",
        properties: {
          a: { type: "string" },
          b: { type: "number" },
          c: { type: "boolean" },
        },
        required: ["a"],
        additionalProperties: false,
      },
      Row: {
        type: "array",
        prefixItems: Array.from({ length: 80 }, () => ({
          $ref: "#/$defs/Cell",
        })),
        items: false,
        minItems: 80,
        maxItems: 80,
      },
    },
    $ref: "#/$defs/Row",
  };
  const budgetedType = schemaToType(budgeted);
  assert.ok(budgetedType.includes("{ a: string; b?: number; c?: boolean }"));
  assert.ok(budgetedType.includes("unknown"));
  checkDeclarationWithTypeScript(`declare const value: ${budgetedType};`);
});

test("updates declarations when positional schema changes and keeps list compact", async () => {
  const api = createToolCodeApi();
  const makeTool = (prefixItems, minItems, maxItems) => ({
    server: "geo",
    tool: {
      name: "locate",
      description: "Locate coordinates",
      inputSchema: {
        type: "object",
        properties: {
          coord: {
            type: "array",
            prefixItems,
            items: false,
            minItems,
            maxItems,
          },
        },
        required: ["coord"],
        additionalProperties: false,
      },
      outputSchema: {
        type: "array",
        prefixItems: [{ type: "number" }, { type: "number" }],
        items: false,
        minItems: 2,
        maxItems: 2,
      },
    },
  });

  const first = makeTool([{ type: "number" }, { type: "number" }], 2, 2);
  assert.deepEqual(await api.update([first]), {
    created: ["geo/locate"],
    removed: [],
  });
  const before = api.lookUp("geo/locate");
  checkDeclarationWithTypeScript(before.declaration);
  assert.equal(
    before.declaration,
    "/** Locate coordinates */\nfunction locate(input: { coord: [number, number] }): Promise<[number, number]>;",
  );

  const listBefore = api.list();
  assert.equal(listBefore.length, 1);
  assert.deepEqual(Object.keys(listBefore[0]).sort(), [
    "call",
    "key",
    "summary",
  ]);
  assert.ok(!listBefore[0].summary.includes("number"));
  assert.ok(!listBefore[0].summary.includes("prefixItems"));

  const second = makeTool(
    [{ type: "number" }, { type: "number" }, { type: "string" }],
    2,
    3,
  );
  assert.deepEqual(await api.update([second]), {
    created: ["geo/locate"],
    removed: [],
  });
  const after = api.lookUp("geo/locate");
  checkDeclarationWithTypeScript(after.declaration);
  assert.notEqual(after.fingerprint, before.fingerprint);
  assert.equal(
    after.declaration,
    "/** Locate coordinates */\nfunction locate(input: { coord: [number, number, string?] }): Promise<[number, number]>;",
  );

  const listAfter = api.list();
  assert.deepEqual(Object.keys(listAfter[0]).sort(), [
    "call",
    "key",
    "summary",
  ]);
  assert.ok(!listAfter[0].summary.includes("string"));
  assert.ok(!listAfter[0].summary.includes("number"));
  assert.ok(!listAfter[0].summary.includes("prefixItems"));
  assert.ok(!listAfter[0].summary.includes("["));
});
