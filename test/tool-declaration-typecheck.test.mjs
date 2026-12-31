import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { createToolCodeApi } from "../packages/server/src/tool-code-api.ts";

const VIRTUAL_DIR = path.resolve(process.cwd(), "__virtual_tool_api__");
const DECLARATIONS_FILE = path.join(VIRTUAL_DIR, "declarations.d.ts");
const CONSUMER_FILE = path.join(VIRTUAL_DIR, "consumer.ts");

const COMPILER_OPTIONS = {
  target: ts.ScriptTarget.ES2023,
  lib: ["lib.es2023.d.ts"],
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  types: [],
};

const baseHost = ts.createCompilerHost(COMPILER_OPTIONS);
const libCache = new Map();

function normalizePath(fileName) {
  return path.resolve(fileName).replaceAll("\\", "/").toLowerCase();
}

const CONSUMER_KEY = normalizePath(CONSUMER_FILE);

function createVirtualHost(files) {
  const virtualFiles = new Map();
  for (const [filePath, content] of files) {
    virtualFiles.set(normalizePath(filePath), { filePath, content });
  }
  return {
    getSourceFile(fileName, languageVersion) {
      const key = normalizePath(fileName);
      const virtual = virtualFiles.get(key);
      if (virtual !== undefined) {
        return ts.createSourceFile(
          virtual.filePath,
          virtual.content,
          languageVersion,
          true,
        );
      }
      if (!libCache.has(key)) {
        libCache.set(key, baseHost.getSourceFile(fileName, languageVersion));
      }
      return libCache.get(key);
    },
    fileExists(fileName) {
      return (
        virtualFiles.has(normalizePath(fileName)) ||
        baseHost.fileExists(fileName)
      );
    },
    readFile(fileName) {
      const virtual = virtualFiles.get(normalizePath(fileName));
      return virtual !== undefined
        ? virtual.content
        : baseHost.readFile(fileName);
    },
    writeFile() {
      throw new Error("Unexpected emit during in-memory typecheck");
    },
    getCurrentDirectory: () => VIRTUAL_DIR,
    getCanonicalFileName: (fileName) => baseHost.getCanonicalFileName(fileName),
    getNewLine: () => "\n",
    useCaseSensitiveFileNames: () => baseHost.useCaseSensitiveFileNames(),
    getDefaultLibFileName: (options) => baseHost.getDefaultLibFileName(options),
  };
}

function buildAmbientDeclarations(api) {
  const byServer = new Map();
  for (const { call, key } of api.list()) {
    const dot = call.indexOf(".");
    assert.ok(dot > 0 && dot < call.length - 1, `unexpected call: ${call}`);
    const serverId = call.slice(0, dot);
    const { declaration } = api.lookUp(key);
    const list = byServer.get(serverId) ?? [];
    list.push(declaration);
    byServer.set(serverId, list);
  }
  return [...byServer.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(
      ([serverId, declarations]) =>
        `declare namespace ${serverId} {\n${declarations
          .map((item) => `  ${item.replaceAll("\n", "\n  ")}`)
          .join("\n")}\n}`,
    )
    .join("\n\n");
}

function formatDiagnostics(diagnostics) {
  return diagnostics.map((diagnostic) => {
    const file = diagnostic.file;
    const position =
      file && diagnostic.start !== undefined
        ? file.getLineAndCharacterOfPosition(diagnostic.start)
        : undefined;
    return {
      code: diagnostic.code,
      category: diagnostic.category,
      fileKey: file ? normalizePath(file.fileName) : undefined,
      line: position ? position.line + 1 : undefined,
      column: position ? position.character + 1 : undefined,
      message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
    };
  });
}

function typecheck(declarations, consumerSource) {
  const host = createVirtualHost([
    [DECLARATIONS_FILE, declarations],
    [CONSUMER_FILE, consumerSource],
  ]);
  const program = ts.createProgram(
    [DECLARATIONS_FILE, CONSUMER_FILE],
    COMPILER_OPTIONS,
    host,
  );
  const syntactic = formatDiagnostics(program.getSyntacticDiagnostics());
  const declarationSemantic = formatDiagnostics(
    program.getSemanticDiagnostics(program.getSourceFile(DECLARATIONS_FILE)),
  );
  const optionsDiagnostics = formatDiagnostics(program.getOptionsDiagnostics());
  const globalDiagnostics = formatDiagnostics(program.getGlobalDiagnostics());
  const consumerSemantic = formatDiagnostics(
    program.getSemanticDiagnostics(program.getSourceFile(CONSUMER_FILE)),
  );
  return {
    syntactic,
    declarationSemantic,
    optionsDiagnostics,
    globalDiagnostics,
    consumerSemantic,
  };
}

function assertCleanInfrastructure(result) {
  assert.deepEqual(result.optionsDiagnostics, []);
  assert.deepEqual(result.globalDiagnostics, []);
  assert.deepEqual(result.syntactic, []);
  assert.deepEqual(result.declarationSemantic, []);
}

function lineOf(source, marker) {
  const lines = source.split("\n");
  const index = lines.findIndex((line) => line.includes(marker));
  assert.ok(index >= 0, `marker not found: ${marker}`);
  return index + 1;
}

function assertDiagnosticAt(diagnostics, { line, code, message }) {
  const match = diagnostics.find(
    (item) =>
      item.fileKey === CONSUMER_KEY &&
      item.line === line &&
      item.code === code &&
      message.test(item.message),
  );
  assert.ok(
    match,
    `expected TS${code} at line ${line} matching ${message}, got: ${JSON.stringify(diagnostics)}`,
  );
  return match;
}

function assertOnlyExpectedDiagnostics(diagnostics, expected) {
  assert.equal(
    diagnostics.length,
    expected.length,
    `expected ${expected.length} semantic diagnostic(s), got ${JSON.stringify(diagnostics)}`,
  );
  for (const spec of expected) {
    assertDiagnosticAt(diagnostics, spec);
  }
}

test("accepts valid assignments for required, optional, array, literal union, quoted key, and output shapes", async () => {
  const api = createToolCodeApi();
  await api.update([
    {
      server: "acme-tools",
      tool: {
        name: "create-record",
        description: "Create a synthetic record",
        inputSchema: {
          type: "object",
          properties: {
            id: { type: "string" },
            retries: { type: "integer" },
            tags: { type: "array", items: { type: "string" } },
            mode: { enum: ["fast", "safe"] },
            tier: { const: "gold" },
            filter: { anyOf: [{ type: "string" }, { type: "number" }] },
            "x-trace-id": { type: "string" },
          },
          required: ["id", "tags", "mode", "tier", "x-trace-id"],
          additionalProperties: false,
        },
        outputSchema: {
          type: "object",
          properties: {
            ok: { type: "boolean" },
            count: { type: "number" },
            "server-note": { type: "string" },
          },
          required: ["ok", "count"],
          additionalProperties: false,
        },
      },
    },
  ]);

  const declarations = buildAmbientDeclarations(api);
  const consumer = `
export async function run(): Promise<{ ok: boolean; count: number; note: string | undefined }> {
  const first = await acme_tools.create_record({
    id: "rec-1",
    tags: ["a", "b"],
    mode: "fast",
    tier: "gold",
    "x-trace-id": "trace-1",
  });
  const second = await acme_tools.create_record({
    id: "rec-2",
    retries: 3,
    tags: [],
    mode: "safe",
    tier: "gold",
    filter: 42,
    "x-trace-id": "trace-2",
  });
  const third = await acme_tools.create_record({
    id: "rec-3",
    tags: ["c"],
    mode: "fast",
    tier: "gold",
    filter: "active",
    "x-trace-id": "trace-3",
  });
  const count: number = first.count + second.count + third.count;
  const ok: boolean = first.ok && second.ok && third.ok;
  return { ok, count, note: first["server-note"] };
}
`;

  const result = typecheck(declarations, consumer);
  assertCleanInfrastructure(result);
  assert.deepEqual(result.consumerSemantic, []);
});

test("reports exact type errors for missing required fields, bad optionals, arrays, unions, quoted keys, and outputs", async () => {
  const api = createToolCodeApi();
  await api.update([
    {
      server: "acme-tools",
      tool: {
        name: "create-record",
        description: "Create a synthetic record",
        inputSchema: {
          type: "object",
          properties: {
            id: { type: "string" },
            retries: { type: "integer" },
            tags: { type: "array", items: { type: "string" } },
            mode: { enum: ["fast", "safe"] },
            "x-trace-id": { type: "string" },
          },
          required: ["id", "tags", "mode", "x-trace-id"],
          additionalProperties: false,
        },
        outputSchema: {
          type: "object",
          properties: {
            ok: { type: "boolean" },
            count: { type: "number" },
          },
          required: ["ok", "count"],
          additionalProperties: false,
        },
      },
    },
  ]);

  const declarations = buildAmbientDeclarations(api);
  const consumer = `
export async function run(): Promise<void> {
  await acme_tools.create_record({ // MISSING_REQUIRED
    tags: ["a"],
    mode: "fast",
    "x-trace-id": "t-1",
  });
  await acme_tools.create_record({
    id: "r-2",
    retries: "two", // BAD_OPTIONAL
    tags: ["a"],
    mode: "fast",
    "x-trace-id": "t-2",
  });
  await acme_tools.create_record({
    id: "r-3",
    tags: [123], // BAD_ARRAY
    mode: "fast",
    "x-trace-id": "t-3",
  });
  await acme_tools.create_record({
    id: "r-4",
    tags: ["a"],
    mode: "slow", // BAD_UNION
    "x-trace-id": "t-4",
  });
  await acme_tools.create_record({
    id: "r-5",
    tags: ["a"],
    mode: "fast",
    "x-trace-id": 99, // BAD_QUOTED
  });
  const out = await acme_tools.create_record({
    id: "r-6",
    tags: ["a"],
    mode: "fast",
    "x-trace-id": "t-6",
  });
  const badCount: string = out.count; // BAD_OUTPUT_TYPE
  const missingProp = out.nope; // MISSING_OUTPUT_PROP
  void badCount;
  void missingProp;
}
`;

  const result = typecheck(declarations, consumer);
  assertCleanInfrastructure(result);
  assertOnlyExpectedDiagnostics(result.consumerSemantic, [
    {
      line: lineOf(consumer, "MISSING_REQUIRED"),
      code: 2345,
      message: /Property 'id' is missing/u,
    },
    {
      line: lineOf(consumer, "BAD_OPTIONAL"),
      code: 2322,
      message: /Type 'string' is not assignable to type 'number'/u,
    },
    {
      line: lineOf(consumer, "BAD_ARRAY"),
      code: 2322,
      message: /Type 'number' is not assignable to type 'string'/u,
    },
    {
      line: lineOf(consumer, "BAD_UNION"),
      code: 2322,
      message: /Type '"slow"' is not assignable to type '"fast" \| "safe"'/u,
    },
    {
      line: lineOf(consumer, "BAD_QUOTED"),
      code: 2322,
      message: /Type 'number' is not assignable to type 'string'/u,
    },
    {
      line: lineOf(consumer, "BAD_OUTPUT_TYPE"),
      code: 2322,
      message: /Type 'number' is not assignable to type 'string'/u,
    },
    {
      line: lineOf(consumer, "MISSING_OUTPUT_PROP"),
      code: 2339,
      message: /Property 'nope' does not exist/u,
    },
  ]);
});

test("enforces unknown fallback types for unsupported, conflicting, and empty-enum schemas", async () => {
  const api = createToolCodeApi();
  await api.update([
    {
      server: "fallback-srv",
      tool: {
        name: "ref-tool",
        description: "Uses $ref",
        inputSchema: { $ref: "#/defs/item" },
      },
    },
    {
      server: "fallback-srv",
      tool: {
        name: "conflict-tool",
        description: "Has conflicting additionalProperties",
        inputSchema: {
          type: "object",
          properties: { count: { type: "number" } },
          required: ["count"],
          additionalProperties: { type: "string" },
        },
        outputSchema: { $ref: "#/defs/result" },
      },
    },
    {
      server: "fallback-srv",
      tool: {
        name: "enum-tool",
        description: "Has an empty enum",
        inputSchema: { enum: [] },
        outputSchema: { type: "object", properties: { leaf: { enum: [] } } },
      },
    },
  ]);

  const declarations = buildAmbientDeclarations(api);
  const consumer = `
export async function run(): Promise<void> {
  const refOut = await fallback_srv.ref_tool({ anything: 1 });
  const conflictOut = await fallback_srv.conflict_tool({ count: "ok" });
  const enumOut = await fallback_srv.enum_tool({ arbitrary: true });
  const leafValue: unknown = enumOut.leaf;
  void leafValue;

  const badRefAccess = refOut.value; // REF_UNKNOWN_ACCESS
  const badConflictAccess = conflictOut.value; // CONFLICT_UNKNOWN_ACCESS
  const badEnumAssign: string = enumOut.leaf; // ENUM_UNKNOWN_ASSIGN
  void badRefAccess;
  void badConflictAccess;
  void badEnumAssign;
}
`;

  const result = typecheck(declarations, consumer);
  assertCleanInfrastructure(result);
  assertOnlyExpectedDiagnostics(result.consumerSemantic, [
    {
      line: lineOf(consumer, "REF_UNKNOWN_ACCESS"),
      code: 18046,
      message: /'refOut' is of type 'unknown'/u,
    },
    {
      line: lineOf(consumer, "CONFLICT_UNKNOWN_ACCESS"),
      code: 18046,
      message: /'conflictOut' is of type 'unknown'/u,
    },
    {
      line: lineOf(consumer, "ENUM_UNKNOWN_ASSIGN"),
      code: 2322,
      message: /Type 'unknown' is not assignable to type 'string'/u,
    },
  ]);
});

test("keeps two servers with the same tool name distinct in ambient namespaces", async () => {
  const api = createToolCodeApi();
  await api.update([
    {
      server: "alpha-srv",
      tool: {
        name: "fetch",
        description: "Fetch by numeric id",
        inputSchema: {
          type: "object",
          properties: { id: { type: "number" } },
          required: ["id"],
          additionalProperties: false,
        },
        outputSchema: {
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
          additionalProperties: false,
        },
      },
    },
    {
      server: "beta-srv",
      tool: {
        name: "fetch",
        description: "Fetch by slug",
        inputSchema: {
          type: "object",
          properties: { slug: { type: "string" } },
          required: ["slug"],
          additionalProperties: false,
        },
        outputSchema: {
          type: "object",
          properties: { found: { type: "boolean" } },
          required: ["found"],
          additionalProperties: false,
        },
      },
    },
  ]);

  assert.equal(api.lookUp("alpha-srv/fetch").call, "alpha_srv.fetch");
  assert.equal(api.lookUp("beta-srv/fetch").call, "beta_srv.fetch");

  const declarations = buildAmbientDeclarations(api);
  const consumer = `
export async function run(): Promise<void> {
  const a = await alpha_srv.fetch({ id: 7 });
  const b = await beta_srv.fetch({ slug: "docs" });
  const value: string = a.value;
  const found: boolean = b.found;
  void value;
  void found;

  await alpha_srv.fetch({ slug: "docs" }); // WRONG_ALPHA_INPUT
  await beta_srv.fetch({ id: 7 }); // WRONG_BETA_INPUT
}
`;

  const result = typecheck(declarations, consumer);
  assertCleanInfrastructure(result);
  assertOnlyExpectedDiagnostics(result.consumerSemantic, [
    {
      line: lineOf(consumer, "WRONG_ALPHA_INPUT"),
      code: 2353,
      message: /'slug' does not exist in type '\{ id: number; \}'/u,
    },
    {
      line: lineOf(consumer, "WRONG_BETA_INPUT"),
      code: 2353,
      message: /'id' does not exist in type '\{ slug: string; \}'/u,
    },
  ]);
});

test("reflects a schema revision that changes the accepted input type", async () => {
  const api = createToolCodeApi();
  const baseTool = {
    name: "query",
    description: "Run a synthetic query",
    outputSchema: { type: "boolean" },
  };

  await api.update([
    {
      server: "rev-srv",
      tool: {
        ...baseTool,
        inputSchema: {
          type: "object",
          properties: { count: { type: "number" } },
          required: ["count"],
          additionalProperties: false,
        },
      },
    },
  ]);
  const beforeFingerprint = api.lookUp("rev-srv/query").fingerprint;
  const beforeDecls = buildAmbientDeclarations(api);

  const consumer = `
export async function run(): Promise<void> {
  await rev_srv.query({ count: 5 }); // NUMBER_CALL
  await rev_srv.query({ count: "5" }); // STRING_CALL
}
`;

  const beforeResult = typecheck(beforeDecls, consumer);
  assertCleanInfrastructure(beforeResult);
  assertOnlyExpectedDiagnostics(beforeResult.consumerSemantic, [
    {
      line: lineOf(consumer, "STRING_CALL"),
      code: 2322,
      message: /Type 'string' is not assignable to type 'number'/u,
    },
  ]);

  const update = await api.update([
    {
      server: "rev-srv",
      tool: {
        ...baseTool,
        inputSchema: {
          type: "object",
          properties: { count: { type: "string" } },
          required: ["count"],
          additionalProperties: false,
        },
      },
    },
  ]);
  assert.deepEqual(update, { created: ["rev-srv/query"], removed: [] });
  assert.notEqual(api.lookUp("rev-srv/query").fingerprint, beforeFingerprint);

  const afterDecls = buildAmbientDeclarations(api);
  const afterResult = typecheck(afterDecls, consumer);
  assertCleanInfrastructure(afterResult);
  assertOnlyExpectedDiagnostics(afterResult.consumerSemantic, [
    {
      line: lineOf(consumer, "NUMBER_CALL"),
      code: 2322,
      message: /Type 'number' is not assignable to type 'string'/u,
    },
  ]);
});

test("distinguishes syntactic failures from semantic type errors", async () => {
  const api = createToolCodeApi();
  await api.update([
    {
      server: "syn-srv",
      tool: {
        name: "ping",
        description: "Ping",
        inputSchema: {
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
          additionalProperties: false,
        },
      },
    },
  ]);

  const declarations = buildAmbientDeclarations(api);
  const brokenConsumer = `
export async function run(): Promise<void> {
  await syn_srv.ping({ value: 123 ); // SYNTAX_ERROR
}
`;

  const result = typecheck(declarations, brokenConsumer);
  assert.deepEqual(result.optionsDiagnostics, []);
  assert.deepEqual(result.globalDiagnostics, []);
  assert.deepEqual(result.declarationSemantic, []);
  assert.ok(result.syntactic.length > 0, "expected syntactic diagnostic");
  assert.ok(
    result.syntactic.some(
      (item) =>
        item.fileKey === CONSUMER_KEY &&
        item.line === lineOf(brokenConsumer, "SYNTAX_ERROR"),
    ),
    `expected syntax error on marked line, got: ${JSON.stringify(result.syntactic)}`,
  );
  assert.throws(() => assertCleanInfrastructure(result));
});
