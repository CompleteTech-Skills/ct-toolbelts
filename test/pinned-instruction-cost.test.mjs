import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import {
  createServer,
  fixedTools,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

const defaultToolBaseline = [
  ["search", 782, 196],
  ["load", 328, 82],
  ["unload", 298, 75],
  ["run_tool", 393, 99],
  ["read_skill", 366, 92],
  ["status", 181, 46],
];
const defaultToolsChars = 2348;
const defaultToolsTokens = 590;
const defaultInstructionsChars = 140;
const defaultInstructionsTokens = 35;
const defaultSeparateChars = 2488;
const defaultSeparateTokens = 625;
const defaultEnvelopeChars = 2523;
const defaultEnvelopeTokens = 631;
const envelopeFramingChars = 35;

const scenarios = [
  {
    id: "no-pins",
    label: "No pins",
    pinned: undefined,
    responses: {},
    expectedCalls: [],
    expectedInstructions: serverInstructions,
    expectedInstrChars: 140,
    expectedInstrTokens: 35,
    expectedInstrCharDelta: 0,
    expectedInstrTokenDelta: 0,
    expectedSeparateChars: 2488,
    expectedSeparateTokens: 625,
    expectedEnvelopeChars: 2523,
    expectedEnvelopeTokens: 631,
    expectedEnvelopeCharDelta: 0,
    expectedEnvelopeTokenDelta: 0,
  },
  {
    id: "restored-pins",
    label: "Restored pins",
    pinned: { belts: ["style-belt", "lint-belt"] },
    responses: {
      "style-belt": {
        status: "loaded",
        items: [{ kind: "skill", name: "style-guide", shown: "style-guide" }],
      },
      "lint-belt": {
        status: "loaded",
        items: [
          {
            kind: "tool",
            server: "lint",
            name: "check",
            shown: "lint/check",
          },
        ],
      },
    },
    expectedCalls: [
      ["style-belt", "automatic"],
      ["lint-belt", "automatic"],
    ],
    expectedInstructions: `${serverInstructions} Already loaded: style-guide. Pinned tools; definitions unavailable in normal mode: lint/check.`,
    expectedInstrChars: 235,
    expectedInstrTokens: 59,
    expectedInstrCharDelta: 95,
    expectedInstrTokenDelta: 24,
    expectedSeparateChars: 2583,
    expectedSeparateTokens: 649,
    expectedEnvelopeChars: 2618,
    expectedEnvelopeTokens: 655,
    expectedEnvelopeCharDelta: 95,
    expectedEnvelopeTokenDelta: 24,
  },
  {
    id: "mixed-pins",
    label: "Mixed skipped and restored pins",
    pinned: {
      belts: ["alpha-belt", "beta-belt", "gamma-belt", "delta-belt"],
    },
    responses: {
      "alpha-belt": { status: "waiting", message: "approval needed" },
      "beta-belt": { status: "refused", message: "not trusted" },
      "gamma-belt": {
        status: "loaded",
        items: [
          { kind: "skill", name: "release-notes", shown: "release-notes" },
        ],
      },
      "delta-belt": {
        status: "loaded",
        items: [
          {
            kind: "tool",
            server: "docs",
            name: "check",
            shown: "docs/check",
          },
        ],
      },
    },
    expectedCalls: [
      ["alpha-belt", "automatic"],
      ["beta-belt", "automatic"],
      ["gamma-belt", "automatic"],
      ["delta-belt", "automatic"],
    ],
    expectedInstructions: `${serverInstructions} Not loaded: alpha-belt (waiting), beta-belt (refused). and 2 more.`,
    expectedInstrChars: 207,
    expectedInstrTokens: 52,
    expectedInstrCharDelta: 67,
    expectedInstrTokenDelta: 17,
    expectedSeparateChars: 2555,
    expectedSeparateTokens: 642,
    expectedEnvelopeChars: 2590,
    expectedEnvelopeTokens: 648,
    expectedEnvelopeCharDelta: 67,
    expectedEnvelopeTokenDelta: 17,
  },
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

const fmtDelta = (n) => (n === 0 ? "0" : n > 0 ? `+${n}` : `${n}`);

async function captureScenario(scenario) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pin-instr-cost-")));
  const loadCalls = [];
  try {
    const server = await createServer({
      root,
      sessionId: scenario.id,
      pinned: scenario.pinned,
      backend: {
        search: async () => "",
        load: async (name, options) => {
          loadCalls.push([name, options?.cause ?? null]);
          return (
            scenario.responses[name] ?? {
              status: "refused",
              message: "unexpected belt",
            }
          );
        },
        runTool: async () => ({ content: [] }),
        readSkill: async () => "",
        status: async () => "",
      },
    });
    const init = await server.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "offline-cost-check", version: "0.0.0" },
      },
    });
    const list = await server.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });
    return { init, list, loadCalls };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("default fixed tool baseline matches docs/research/fixed-tool-cost.md", async () => {
  const baselineNote = await readFile(
    new URL("../docs/research/fixed-tool-cost.md", import.meta.url),
    "utf8",
  );
  const rows = noteRows(baselineNote);
  const tools = fixedTools(false);
  assert.equal(tools.length, 6);
  assert.deepEqual(
    tools.map((tool) => {
      const serialized = JSON.stringify(tool);
      return [tool.name, [...serialized].length, estimateItemSize(serialized)];
    }),
    defaultToolBaseline,
  );
  assert.equal(
    tools.reduce((sum, tool) => sum + [...JSON.stringify(tool)].length, 0),
    defaultToolsChars,
  );
  assert.equal(
    tools.reduce(
      (sum, tool) => sum + estimateItemSize(JSON.stringify(tool)),
      0,
    ),
    defaultToolsTokens,
  );
  assert.equal([...serverInstructions].length, defaultInstructionsChars);
  assert.equal(estimateItemSize(serverInstructions), defaultInstructionsTokens);
  assert.equal(
    defaultToolsChars + defaultInstructionsChars,
    defaultSeparateChars,
  );
  assert.equal(
    defaultToolsTokens + defaultInstructionsTokens,
    defaultSeparateTokens,
  );
  assert.equal(ownToolTokens(false), defaultEnvelopeTokens);
  assert.ok(
    rows.some(
      (row) =>
        row[0] === "Instructions" &&
        row[1] === String(defaultInstructionsChars) &&
        row[2] === String(defaultInstructionsTokens),
    ),
  );
  assert.ok(
    rows.some(
      (row) =>
        row[0] === "Combined serialized envelope" &&
        row[1] === String(defaultEnvelopeChars) &&
        row[2] === String(defaultEnvelopeTokens),
    ),
  );
});

test("createServer initialize and tools/list match pinned instruction cost note", async () => {
  const note = await readFile(
    new URL("../docs/research/pinned-instruction-cost.md", import.meta.url),
    "utf8",
  );
  const rows = noteRows(note);
  const defaultToolsJson = JSON.stringify(fixedTools(false));

  for (const scenario of scenarios) {
    const { init, list, loadCalls } = await captureScenario(scenario);
    assert.deepEqual(loadCalls, scenario.expectedCalls);

    const tools = list.result.tools;
    assert.equal(tools.length, 6);
    assert.equal(JSON.stringify(tools), defaultToolsJson);

    const instructions = init.result.instructions;
    assert.equal(typeof instructions, "string");
    assert.equal(instructions, scenario.expectedInstructions);
    assert.ok(
      !/[\r\n]/.test(instructions),
      `${scenario.id}: instructions must be a single line`,
    );
    const instrChars = [...instructions].length;
    assert.ok(
      instrChars <= 250 && instructions.length <= 250,
      `${scenario.id}: instructions exceed 250 characters`,
    );

    const instrTokens = estimateItemSize(instructions);
    assert.equal(instrChars, scenario.expectedInstrChars);
    assert.equal(instrTokens, scenario.expectedInstrTokens);
    assert.equal(
      instrChars - defaultInstructionsChars,
      scenario.expectedInstrCharDelta,
    );
    assert.equal(
      instrTokens - defaultInstructionsTokens,
      scenario.expectedInstrTokenDelta,
    );

    const separateChars = defaultToolsChars + instrChars;
    const separateTokens = defaultToolsTokens + instrTokens;
    assert.equal(separateChars, scenario.expectedSeparateChars);
    assert.equal(separateTokens, scenario.expectedSeparateTokens);

    const envelope = JSON.stringify({ tools, instructions });
    const envChars = [...envelope].length;
    const envTokens = estimateItemSize(envelope);
    assert.equal(envChars - separateChars, envelopeFramingChars);
    assert.equal(envChars, scenario.expectedEnvelopeChars);
    assert.equal(envTokens, scenario.expectedEnvelopeTokens);
    assert.equal(
      envChars - defaultEnvelopeChars,
      scenario.expectedEnvelopeCharDelta,
    );
    assert.equal(
      envTokens - defaultEnvelopeTokens,
      scenario.expectedEnvelopeTokenDelta,
    );

    assert.ok(
      rows.some(
        (row) =>
          row[0] === scenario.label &&
          row[1] === String(instrChars) &&
          row[2] === String(instrTokens) &&
          row[3] === fmtDelta(scenario.expectedInstrCharDelta) &&
          row[4] === fmtDelta(scenario.expectedInstrTokenDelta),
      ),
      `Missing plain instruction row for ${scenario.label}`,
    );

    assert.ok(
      rows.some(
        (row) =>
          row[0] === scenario.label &&
          row[1] === String(defaultToolsChars) &&
          row[2] === String(defaultToolsTokens) &&
          row[3] === String(separateChars) &&
          row[4] === String(separateTokens) &&
          row[5] === String(envChars) &&
          row[6] === String(envTokens) &&
          row[7] === fmtDelta(scenario.expectedEnvelopeCharDelta) &&
          row[8] === fmtDelta(scenario.expectedEnvelopeTokenDelta),
      ),
      `Missing serialized envelope row for ${scenario.label}`,
    );
  }
});
