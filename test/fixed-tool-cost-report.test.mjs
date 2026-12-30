import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import {
  fixedTools,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

const expectedTools = [
  ["search", 782, 196],
  ["load", 298, 75],
  ["unload", 268, 67],
  ["run_tool", 363, 91],
  ["read_skill", 336, 84],
  ["status", 181, 46],
];
const noteRows = (note) =>
  note
    .split(/\r?\n/)
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );

test("fixed tool cost note matches the exported default definitions", async () => {
  const note = await readFile(
    new URL("../docs/research/fixed-tool-cost.md", import.meta.url),
    "utf8",
  );
  const rows = noteRows(note);
  const tools = fixedTools(false);
  assert.deepEqual(
    tools.map((tool) => {
      const serialized = JSON.stringify(tool);
      return [tool.name, [...serialized].length, estimateItemSize(serialized)];
    }),
    expectedTools,
  );
  assert.equal(tools.length, 6);
  for (const [name, characters, tokens] of expectedTools) {
    assert.ok(
      rows.some(
        (row) =>
          row[0] === `\`${name}\`` &&
          row[1] === String(characters) &&
          row[2] === String(tokens),
      ),
    );
  }

  const instructionsCharacters = [...serverInstructions].length;
  const instructionsTokens = estimateItemSize(serverInstructions);
  assert.equal(instructionsCharacters, 140);
  assert.equal(instructionsTokens, 35);
  assert.ok(
    rows.some(
      (row) => row[0] === "Instructions" && row[1] === "140" && row[2] === "35",
    ),
  );

  const envelope = JSON.stringify({ tools, instructions: serverInstructions });
  assert.equal([...envelope].length, 2403);
  assert.equal(estimateItemSize(envelope), 601);
  assert.equal(ownToolTokens(false), 601);
  assert.ok(
    rows.some(
      (row) =>
        row[0] === "Combined serialized envelope" &&
        row[1] === "2403" &&
        row[2] === "601",
    ),
  );
});
