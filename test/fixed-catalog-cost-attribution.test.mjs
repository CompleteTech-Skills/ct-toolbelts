import assert from "node:assert/strict";
import test from "node:test";
import { fixedCatalogCostAttribution } from "../packages/core/src/fixed-catalog-cost-attribution.ts";
import {
  fixedTools,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

const characters = (value) => Array.from(value).length;

test("attributes the exported fixed catalog and reconciles the full envelope", () => {
  const tools = fixedTools(false);
  const result = fixedCatalogCostAttribution(tools, serverInstructions);
  const serializedTools = tools.map((tool) => characters(JSON.stringify(tool)));
  const categories = result.tools.reduce(
    (sum, tool) => ({
      descriptions: sum.descriptions + tool.descriptions,
      inputSchemas: sum.inputSchemas + tool.inputSchemas,
      annotations: sum.annotations + tool.annotations,
      names: sum.names + tool.names,
      remaining: sum.remaining + tool.remaining,
    }),
    {
      descriptions: 0,
      inputSchemas: 0,
      annotations: 0,
      names: 0,
      remaining: 0,
    },
  );

  assert.deepEqual(
    result.tools.map((tool) => tool.name),
    ["search", "load", "unload", "run_tool", "read_skill", "status"],
  );
  assert.equal(result.tools.length, 6);
  assert.deepEqual(
    result.tools.map((tool) => tool.characters),
    serializedTools,
  );
  assert.equal(
    Object.values(categories).reduce((sum, count) => sum + count, 0),
    serializedTools.reduce((sum, count) => sum + count, 0),
  );
  assert.equal(result.instructions, characters(serverInstructions));
  assert.equal(
    result.totalCharacters,
    characters(JSON.stringify({ tools, instructions: serverInstructions })),
  );
  assert.equal(
    result.toolCharacters + result.instructions + result.wrapperCharacters,
    result.totalCharacters,
  );
  assert.equal(result.estimatedTokens, ownToolTokens(false));
  assert.equal(result.estimatedTokens, Math.ceil(result.totalCharacters / 4));
  assert.ok(result.wrapperCharacters > 0);
});

test("handles JSON escapes, non-ASCII text, and an omitted optional schema field", () => {
  const tools = structuredClone(fixedTools(false));
  tools[0].description = 'Say "go\\stop" — café 🧰';
  delete tools[0].inputSchema.properties.category;
  const originalTools = structuredClone(tools);
  const result = fixedCatalogCostAttribution(tools, "Rules: café 🧰");
  const first = result.tools[0];
  const serialized = JSON.stringify(tools[0]);

  assert.equal(first.characters, characters(serialized));
  assert.equal(
    first.descriptions,
    characters(JSON.stringify(tools[0].description)),
  );
  assert.equal(
    first.inputSchemas,
    characters(JSON.stringify(tools[0].inputSchema)),
  );
  assert.equal(result.instructions, characters("Rules: café 🧰"));
  assert.equal(
    result.totalCharacters,
    characters(JSON.stringify({ tools, instructions: "Rules: café 🧰" })),
  );
  assert.equal(result.estimatedTokens, Math.ceil(result.totalCharacters / 4));
  assert.deepEqual(tools, originalTools);
});
