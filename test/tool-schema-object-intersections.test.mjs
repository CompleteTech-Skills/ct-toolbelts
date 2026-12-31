import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import {
  createToolCodeApi,
  schemaToType,
} from "../packages/server/src/tool-code-api.ts";

function checkWithTypeScript(source) {
  const fileName = "tool-intersection-declaration.ts";
  const text = `${source}\n`;
  const sourceFile = ts.createSourceFile(
    fileName,
    text,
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

test("checks semantic assignment errors in the TypeScript fixture", () => {
  assert.throws(() =>
    checkWithTypeScript(
      [
        "type Composed = { id: string; count: number };",
        "const wrongType: Composed = 5;",
      ].join("\n"),
    ),
  );
});

test("merges required and optional fields across allOf-only open object branches", () => {
  const schema = {
    allOf: [
      {
        type: "object",
        properties: {
          id: { type: "string" },
          note: { type: "string" },
        },
        required: ["id"],
      },
      {
        type: "object",
        properties: {
          count: { type: "integer" },
          active: { type: "boolean" },
        },
        required: ["count"],
      },
    ],
  };

  const type = schemaToType(schema);
  assert.equal(
    type,
    "{ id: string; note?: string; count: number; active?: boolean; [key: string]: unknown }",
  );
  checkWithTypeScript(
    [
      `type Composed = ${type};`,
      `const ok: Composed = { id: "a", count: 1 };`,
      `const withOptionals: Composed = { id: "a", note: "n", count: 2, active: true, extra: "ok" };`,
      `// @ts-expect-error missing required count from second branch`,
      `const missingCount: Composed = { id: "a" };`,
      `// @ts-expect-error missing required id from first branch`,
      `const missingId: Composed = { count: 1 };`,
      `void ok; void withOptionals; void missingCount; void missingId;`,
    ].join("\n"),
  );
});

test("preserves sibling object properties and promotes required fields from separate branches", () => {
  const schema = {
    type: "object",
    properties: {
      title: { type: "string" },
      "odd-key": { type: "boolean" },
    },
    required: ["title"],
    allOf: [
      {
        type: "object",
        properties: {
          author: { type: "string" },
          tags: { type: "array", items: { type: "string" } },
        },
      },
      {
        required: ["author", "missingProp"],
      },
    ],
  };

  const type = schemaToType(schema);
  assert.equal(
    type,
    '{ title: string; "odd-key"?: boolean; author: string; tags?: Array<string>; missingProp: unknown; [key: string]: unknown }',
  );
  checkWithTypeScript(
    [
      `type Item = ${type};`,
      `const ok: Item = { title: "hello", author: "pat", missingProp: 42 };`,
      `// @ts-expect-error author is required by second branch`,
      `const missingAuthor: Item = { title: "hello", missingProp: 42 };`,
      `// @ts-expect-error missingProp is required by second branch`,
      `const missingUnlisted: Item = { title: "hello", author: "pat" };`,
      `void ok; void missingAuthor; void missingUnlisted;`,
    ].join("\n"),
  );
});

test("resolves nested local references, nested allOf, and diamond DAGs without false cycles", () => {
  const schema = {
    $defs: {
      Base: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
      Stamped: {
        allOf: [
          { $ref: "#/$defs/Base" },
          {
            type: "object",
            properties: { createdAt: { type: "string" } },
            required: ["createdAt"],
          },
        ],
      },
      Labeled: {
        allOf: [
          { $ref: "#/$defs/Base" },
          {
            type: "object",
            properties: { label: { type: "string" } },
          },
        ],
      },
    },
    allOf: [
      { $ref: "#/$defs/Stamped" },
      { $ref: "#/$defs/Labeled" },
      {
        type: "object",
        properties: {
          revision: { type: "integer" },
        },
        required: ["revision"],
      },
    ],
  };

  const type = schemaToType(schema);
  assert.equal(
    type,
    "{ id: string; createdAt: string; label?: string; revision: number; [key: string]: unknown }",
  );
  checkWithTypeScript(`declare const doc: ${type};`);
});

test("groups nested unions correctly when intersecting overlapping fields", () => {
  const schema = {
    allOf: [
      {
        type: "object",
        properties: {
          code: { anyOf: [{ type: "string" }, { type: "number" }] },
          mode: { const: "a | b" },
          nested: {
            type: "object",
            properties: {
              value: { anyOf: [{ type: "string" }, { type: "null" }] },
            },
            required: ["value"],
            additionalProperties: false,
          },
        },
        required: ["code"],
      },
      {
        type: "object",
        properties: {
          code: { enum: ["a", "b"] },
          mode: { type: "string" },
          nested: {
            type: "object",
            properties: { flag: { type: "boolean" } },
            additionalProperties: false,
          },
        },
      },
    ],
  };

  const type = schemaToType(schema);
  assert.equal(
    type,
    '{ code: (string | number) & ("a" | "b"); mode?: "a | b" & string; nested?: unknown; [key: string]: unknown }',
  );
  checkWithTypeScript(
    [
      `type Overlapping = ${type};`,
      `const ok: Overlapping = { code: "a", mode: "a | b" };`,
      `const schemaRejectedByClosedBranches: Overlapping = { code: "a", nested: { value: "x" } };`,
      `// @ts-expect-error numeric code is excluded by second branch enum`,
      `const badCode: Overlapping = { code: 12 };`,
      `void ok; void schemaRejectedByClosedBranches; void badCode;`,
    ].join("\n"),
  );
});

test("falls back for fields containing nested closed objects and closed array items", () => {
  const schema = {
    $defs: {
      ClosedItem: {
        type: "object",
        properties: { a: { type: "string" } },
        additionalProperties: false,
      },
    },
    allOf: [
      {
        type: "object",
        properties: {
          n: {
            type: "object",
            properties: {
              deep: {
                type: "object",
                properties: { a: { type: "string" } },
                additionalProperties: false,
              },
            },
          },
          list: {
            type: "array",
            items: {
              type: "object",
              properties: { a: { type: "string" } },
              additionalProperties: false,
            },
          },
          tuple: {
            type: "array",
            prefixItems: [{ $ref: "#/$defs/ClosedItem" }],
          },
        },
      },
      {
        type: "object",
        properties: {
          n: {
            type: "object",
            properties: {
              deep: {
                type: "object",
                properties: { b: { type: "string" } },
              },
            },
          },
          list: {
            type: "array",
            items: {
              type: "object",
              properties: { b: { type: "string" } },
            },
          },
          tuple: {
            type: "array",
            prefixItems: [
              {
                type: "object",
                properties: { b: { type: "string" } },
              },
            ],
          },
        },
      },
    ],
  };

  assert.equal(
    schemaToType(schema),
    "{ n?: unknown; list?: unknown; tuple?: unknown; [key: string]: unknown }",
  );
});

test("falls back for nested closed constraints without a simple object type", () => {
  const closedForms = [
    {
      properties: { x: { type: "string" } },
      additionalProperties: false,
    },
    {
      type: ["object"],
      properties: { x: { type: "string" } },
      additionalProperties: false,
    },
    {
      anyOf: [
        {
          type: "object",
          properties: { x: { type: "string" } },
          additionalProperties: false,
        },
        {
          type: "object",
          properties: { z: { type: "string" } },
          additionalProperties: false,
        },
      ],
    },
    {
      oneOf: [
        {
          type: "object",
          properties: { x: { type: "string" } },
          additionalProperties: false,
        },
      ],
    },
  ];

  for (const closed of closedForms) {
    const type = schemaToType({
      allOf: [
        {
          type: "object",
          properties: { n: closed },
        },
        {
          type: "object",
          properties: {
            n: {
              type: "object",
              properties: { y: { type: "number" } },
            },
          },
        },
      ],
    });

    assert.equal(
      type,
      "{ n?: unknown; [key: string]: unknown }",
      JSON.stringify(closed),
    );
  }
});

test("falls back conservatively to unknown for conflicting closed shapes and unsupported combinations", () => {
  const unsupported = [
    { allOf: [] },
    { allOf: "not-an-array" },
    // Untyped allOf branches can accept non-object values, so they must not
    // be represented as object declarations unless object-ness is explicit.
    { allOf: [{ description: "any JSON value" }] },
    { allOf: [{}] },
    { allOf: [{ properties: { a: { type: "string" } } }] },
    { allOf: Array.from({ length: 201 }, () => ({ type: "object" })) },
    // Conflicting closed shapes
    {
      allOf: [
        {
          type: "object",
          properties: { a: { type: "string" } },
          additionalProperties: false,
        },
        {
          type: "object",
          properties: { b: { type: "number" } },
          additionalProperties: false,
        },
      ],
    },
    // One closed branch with another open branch
    {
      allOf: [
        {
          type: "object",
          properties: { a: { type: "string" } },
          additionalProperties: false,
        },
        {
          type: "object",
          properties: { b: { type: "number" } },
        },
      ],
    },
    // Outer object is closed
    {
      type: "object",
      properties: { a: { type: "string" } },
      additionalProperties: false,
      allOf: [{ type: "object", properties: { b: { type: "number" } } }],
    },
    // Schema-valued additionalProperties
    {
      allOf: [
        {
          type: "object",
          additionalProperties: { type: "string" },
        },
        {
          type: "object",
          properties: { a: { type: "string" } },
        },
      ],
    },
    // Non-object branch
    {
      allOf: [
        { type: "object", properties: { a: { type: "string" } } },
        { type: "string" },
      ],
    },
    // Nullable union type with allOf
    {
      type: ["object", "null"],
      allOf: [{ type: "object", properties: { a: { type: "string" } } }],
    },
    // Unsupported sibling keywords on container or branch
    {
      allOf: [{ type: "object", properties: { a: { type: "string" } } }],
      anyOf: [{ type: "object", properties: { b: { type: "number" } } }],
    },
    {
      allOf: [{ type: "object", properties: { a: { type: "string" } } }],
      oneOf: [{ type: "object", properties: { b: { type: "number" } } }],
    },
    {
      allOf: [
        {
          type: "object",
          properties: { a: { type: "string" } },
          unevaluatedProperties: false,
        },
      ],
    },
    {
      allOf: [
        {
          type: "object",
          patternProperties: { "^x-": { type: "string" } },
        },
      ],
    },
    {
      allOf: [
        {
          type: "object",
          properties: { a: { type: "string" } },
          not: { required: ["b"] },
        },
      ],
    },
    // $ref with unsupported sibling keywords must keep falling back to unknown
    {
      $defs: {
        Base: { type: "object", properties: { a: { type: "string" } } },
      },
      $ref: "#/$defs/Base",
      allOf: [{ type: "object", properties: { b: { type: "number" } } }],
    },
    {
      $defs: {
        Base: { type: "object", properties: { a: { type: "string" } } },
      },
      allOf: [
        {
          $ref: "#/$defs/Base",
          properties: { b: { type: "number" } },
        },
      ],
    },
    // Unresolved or external refs inside allOf
    {
      allOf: [
        { $ref: "#/$defs/Missing" },
        { type: "object", properties: { a: { type: "string" } } },
      ],
    },
    {
      allOf: [
        { $ref: "https://example.com/base.json" },
        { type: "object", properties: { a: { type: "string" } } },
      ],
    },
    // Nested schema resource boundary inside allOf
    {
      $defs: {
        Base: { type: "object", properties: { a: { type: "string" } } },
      },
      allOf: [
        {
          $id: "nested-resource",
          $defs: {
            Base: { type: "object", properties: { b: { type: "number" } } },
          },
          allOf: [{ $ref: "#/$defs/Base" }],
        },
      ],
    },
    // Non-object $ref target inside allOf
    {
      $defs: {
        Closed: {
          type: "object",
          properties: { a: { type: "string" } },
          additionalProperties: false,
        },
      },
      allOf: [{ $ref: "#/$defs/Closed" }],
    },
    // Non-string required entry / invalid properties
    {
      allOf: [{ type: "object", properties: "invalid" }],
    },
    {
      allOf: [{ type: "object", required: "a" }],
    },
  ];

  for (const schema of unsupported) {
    assert.equal(schemaToType(schema), "unknown", JSON.stringify(schema));
  }

  // More than 200 distinct fields across branches
  const bigSchema = {
    allOf: [
      {
        type: "object",
        properties: Object.fromEntries(
          Array.from({ length: 110 }, (_, i) => [`a_${i}`, { type: "string" }]),
        ),
      },
      {
        type: "object",
        properties: Object.fromEntries(
          Array.from({ length: 110 }, (_, i) => [`b_${i}`, { type: "number" }]),
        ),
      },
    ],
  };
  assert.equal(schemaToType(bigSchema), "unknown");
});

test("handles cycles, depth limits, and reference expansion limits safely", () => {
  const selfCycle = {
    $defs: {
      Node: {
        allOf: [
          { type: "object", properties: { id: { type: "string" } } },
          { $ref: "#/$defs/Node" },
        ],
      },
    },
    $ref: "#/$defs/Node",
  };
  assert.equal(schemaToType(selfCycle), "unknown");

  const directCycle = { allOf: [] };
  directCycle.allOf.push(directCycle);
  assert.equal(schemaToType(directCycle), "unknown");

  let deep = { type: "object", properties: { leaf: { type: "string" } } };
  for (let i = 0; i < 12; i += 1) {
    deep = { allOf: [deep] };
  }
  assert.equal(schemaToType(deep), "unknown");

  // Exceeds maxRefExpansions (32) across wide allOf branches
  const wideRefs = {
    $defs: {
      Piece: {
        type: "object",
        properties: { x: { type: "string" } },
      },
    },
    allOf: Array.from({ length: 40 }, () => ({ $ref: "#/$defs/Piece" })),
  };
  assert.equal(schemaToType(wideRefs), "unknown");
});

test("exposes composed input and output declarations via lookUp, refreshes on branch change, and keeps list compact", async () => {
  const api = createToolCodeApi();
  const makeTool = (name, extraField, extraType) => ({
    server: "records",
    tool: {
      name,
      description: `Update ${name}`,
      inputSchema: {
        $defs: {
          Identity: {
            type: "object",
            properties: { id: { type: "string" } },
            required: ["id"],
          },
          Patch: {
            type: "object",
            properties: { [extraField]: { type: extraType } },
            required: [extraField],
          },
        },
        allOf: [{ $ref: "#/$defs/Identity" }, { $ref: "#/$defs/Patch" }],
      },
      outputSchema: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        allOf: [
          {
            type: "object",
            properties: { version: { type: "integer" } },
            required: ["version"],
          },
        ],
      },
    },
  });

  await api.update([
    makeTool("save", "title", "string"),
    makeTool("ping", "seq", "integer"),
  ]);

  const saveBefore = api.lookUp("records/save");
  const pingBefore = api.lookUp("records/ping");
  checkWithTypeScript(
    saveBefore.declaration.replace("\nfunction ", "\ndeclare function "),
  );
  checkWithTypeScript(
    pingBefore.declaration.replace("\nfunction ", "\ndeclare function "),
  );
  assert.equal(
    saveBefore.declaration,
    "/** Update save */\nfunction save(input: { id: string; title: string; [key: string]: unknown }): Promise<{ ok: boolean; version: number; [key: string]: unknown }>;",
  );

  // Confirm short list still omits schemas
  const listBefore = api.list();
  assert.equal(listBefore.length, 2);
  for (const item of listBefore) {
    assert.deepEqual(Object.keys(item).sort(), ["call", "key", "summary"]);
    assert.ok(!item.summary.includes("allOf"));
    assert.ok(!item.summary.includes("$defs"));
    assert.ok(!item.summary.includes("version"));
    assert.ok(!item.summary.includes("Identity"));
  }

  // Change only the composed branch of "save"
  const result = await api.update([
    makeTool("save", "score", "number"),
    makeTool("ping", "seq", "integer"),
  ]);
  assert.deepEqual(result, { created: ["records/save"], removed: [] });

  const saveAfter = api.lookUp("records/save");
  const pingAfter = api.lookUp("records/ping");
  checkWithTypeScript(
    saveAfter.declaration.replace("\nfunction ", "\ndeclare function "),
  );
  assert.notEqual(saveAfter.fingerprint, saveBefore.fingerprint);
  assert.equal(
    saveAfter.declaration,
    "/** Update save */\nfunction save(input: { id: string; score: number; [key: string]: unknown }): Promise<{ ok: boolean; version: number; [key: string]: unknown }>;",
  );
  assert.equal(pingAfter.fingerprint, pingBefore.fingerprint);
  assert.equal(pingAfter.declaration, pingBefore.declaration);
});
