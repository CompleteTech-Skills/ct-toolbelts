import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { Writable } from "node:stream";
import test from "node:test";
import {
  createServer,
  fixedTools,
  ownToolTokens,
  serve,
} from "../packages/server/src/mcp-server.ts";
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

const MULTIBYTE_QUERY = "résumé 日本語 поиск 🧰";
const MULTIBYTE_BELT = "ceinture-café-日本語-🧰";
const EXPECTED_TOOL_NAMES = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

const syntheticTool = {
  kind: "tool",
  server: "synth",
  name: "format_note",
  shown: "tool format_note(text): Formats résumé and 日本語 notes 🧰",
};

const syntheticSkill = {
  kind: "skill",
  name: "note-guide",
  shown: "skill note-guide: Guide for café and поиск notes",
};

function makeConversation() {
  return [
    {
      jsonrpc: "2.0",
      id: "init-1",
      method: "initialize",
      params: {},
    },
    {
      jsonrpc: "2.0",
      id: "list-before",
      method: "tools/list",
    },
    {
      jsonrpc: "2.0",
      id: "search-1",
      method: "tools/call",
      params: {
        name: "search",
        arguments: { query: MULTIBYTE_QUERY },
      },
    },
    {
      jsonrpc: "2.0",
      id: "load-1",
      method: "tools/call",
      params: {
        name: "load",
        arguments: { name: MULTIBYTE_BELT },
      },
    },
    {
      jsonrpc: "2.0",
      id: "status-loaded",
      method: "tools/call",
      params: { name: "status", arguments: {} },
    },
    {
      jsonrpc: "2.0",
      id: "list-after-load",
      method: "tools/list",
    },
    {
      jsonrpc: "2.0",
      id: "unload-1",
      method: "tools/call",
      params: {
        name: "unload",
        arguments: { name: MULTIBYTE_BELT },
      },
    },
    {
      jsonrpc: "2.0",
      id: "status-unloaded",
      method: "tools/call",
      params: { name: "status", arguments: {} },
    },
    {
      jsonrpc: "2.0",
      id: "list-after-unload",
      method: "tools/list",
    },
  ];
}

function makeInertBackend() {
  const dispatches = {
    search: [],
    load: [],
    unload: [],
    status: [],
    runTool: [],
    readSkill: [],
    lookUpTool: [],
    runScript: [],
  };

  const backend = {
    async search(args) {
      dispatches.search.push(structuredClone(args));
      return JSON.stringify({
        query: args.query,
        hits: [MULTIBYTE_BELT],
      });
    },
    async load(name) {
      dispatches.load.push(name);
      if (name === MULTIBYTE_BELT) {
        return {
          status: "loaded",
          items: [syntheticTool, syntheticSkill],
        };
      }
      return {
        status: "refused",
        message: `Unexpected belt: ${name}`,
      };
    },
    async unload(items) {
      dispatches.unload.push(structuredClone(items));
    },
    async runTool(server, name, args) {
      dispatches.runTool.push({ server, name, args: structuredClone(args) });
      return { content: [{ type: "text", text: `${server}/${name}` }] };
    },
    async readSkill(name, file) {
      dispatches.readSkill.push({ name, file });
      return "Unexpected skill read.";
    },
    async status(state) {
      const names = Object.keys(state.loads).sort();
      dispatches.status.push(names);
      return `Loaded: ${names.join(", ") || "nothing"}`;
    },
    async lookUpTool(args) {
      dispatches.lookUpTool.push(structuredClone(args));
      return args;
    },
    async runScript(args) {
      dispatches.runScript.push(structuredClone(args));
      return args;
    },
  };

  return { backend, dispatches };
}

function createMemoryOutput() {
  let buffer = "";
  const stream = new Writable({
    decodeStrings: false,
    write(chunk, _encoding, callback) {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      callback();
    },
  });
  return {
    stream,
    raw: () => buffer,
    messages: () =>
      buffer
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line)),
  };
}

function createUtf8ChunkInput(chunks) {
  let observedChunks = 0;
  const input = (async function* () {
    const decoder = new StringDecoder("utf8");
    for (const chunk of chunks) {
      observedChunks++;
      yield Buffer.isBuffer(chunk) ? decoder.write(chunk) : chunk;
    }
    const remainder = decoder.end();
    if (remainder.length > 0) {
      observedChunks++;
      yield remainder;
    }
  })();
  return {
    input,
    expectedChunks: chunks.length,
    observedChunks: () => observedChunks,
  };
}

/**
 * Splits a single line's UTF-8 buffer right through every multibyte character
 * that matches the provided markers (2-byte, 3-byte, and 4-byte UTF-8).
 */
function splitLineThroughMultibyte(lineBuffer, markers) {
  const cuts = new Set([0, lineBuffer.length]);
  for (const marker of markers) {
    const markerBytes = Buffer.from(marker, "utf8");
    assert.ok(
      markerBytes.length >= 2,
      `marker ${marker} must be multibyte UTF-8`,
    );
    const index = lineBuffer.indexOf(markerBytes);
    assert.notEqual(
      index,
      -1,
      `expected marker ${marker} in encoded request line`,
    );
    // Cut between the first and second byte of the multibyte sequence.
    cuts.add(index + 1);
    if (markerBytes.length >= 4) {
      // Also cut inside the trailing half of a 4-byte sequence.
      cuts.add(index + 3);
    }
  }
  const points = [...cuts].sort((a, b) => a - b);
  const chunks = [];
  for (let i = 0; i < points.length - 1; i++) {
    chunks.push(lineBuffer.subarray(points[i], points[i + 1]));
  }
  return chunks;
}

function buildBundledChunks(lines, lineEnding) {
  const payload = lines.map((line) => `${line}${lineEnding}`).join("");
  const bytes = Buffer.from(payload, "utf8");
  const chunks = [];
  // Choose chunk boundaries that bundle multiple lines together and also land
  // strictly inside a multibyte character sequence.
  const firstBreak =
    bytes.indexOf(Buffer.from(lineEnding, "utf8")) +
    Buffer.byteLength(lineEnding, "utf8") +
    bytes
      .subarray(
        bytes.indexOf(Buffer.from(lineEnding, "utf8")) +
          Buffer.byteLength(lineEnding, "utf8"),
      )
      .indexOf(Buffer.from("é", "utf8")) +
    1;
  const secondBreak = bytes.indexOf(Buffer.from("日", "utf8")) + 2;
  const thirdBreak = bytes.lastIndexOf(Buffer.from("🧰", "utf8")) + 2;
  assert.ok(firstBreak > 0 && secondBreak > firstBreak);
  assert.ok(thirdBreak > secondBreak && thirdBreak < bytes.length);

  chunks.push(bytes.subarray(0, firstBreak));
  chunks.push(bytes.subarray(firstBreak, secondBreak));
  chunks.push(bytes.subarray(secondBreak, thirdBreak));
  chunks.push(bytes.subarray(thirdBreak));
  return chunks;
}

function buildPerLineMultibyteChunks(lines, lineEnding) {
  const chunks = [];
  const markersByHint = [
    ["résumé", ["é", "日", "п", "🧰"]],
    [MULTIBYTE_BELT, ["é", "日", "🧰"]],
  ];
  for (const line of lines) {
    const encoded = Buffer.from(`${line}${lineEnding}`, "utf8");
    const match = markersByHint.find(([needle]) => line.includes(needle));
    if (match) {
      chunks.push(...splitLineThroughMultibyte(encoded, match[1]));
    } else {
      chunks.push(encoded);
    }
  }
  return chunks;
}

function buildSurrogatePairChunks(lines, lineEnding) {
  const payload = lines.map((line) => `${line}${lineEnding}`).join("");
  const emojiIndex = payload.indexOf("🧰");
  assert.notEqual(emojiIndex, -1, "expected 4-byte emoji in payload");
  // Split directly between the UTF-16 high and low surrogate code units.
  const cut = emojiIndex + 1;
  return [payload.slice(0, cut), payload.slice(cut)];
}

async function replayConversation(t, label, makeInput, requests) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), `fixed-tools-frag-${label}-`)),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const { backend, dispatches } = makeInertBackend();
  const server = await createServer({
    backend,
    root,
    sessionId: `frag-${label}`,
    codeMode: false,
  });

  const { input, expectedChunks, observedChunks } = makeInput();
  const output = createMemoryOutput();
  await serve(server, input, output.stream);
  assert.equal(
    observedChunks(),
    expectedChunks,
    "serve must consume every input chunk separately",
  );
  output.stream.end();

  const rawOutput = output.raw();
  assert.doesNotMatch(rawOutput, /notifications\/tools\/list_changed/);
  assert.doesNotMatch(rawOutput, /"method"\s*:/);

  const responses = output.messages();
  assert.equal(responses.length, requests.length);
  const byId = new Map();
  for (const response of responses) {
    assert.equal(response.jsonrpc, "2.0");
    assert.equal(response.error, undefined);
    assert.equal(response.result?.isError, undefined);
    assert.ok(!byId.has(response.id), `duplicate response id: ${response.id}`);
    byId.set(response.id, response);
  }
  assert.deepEqual(
    responses.map((response) => response.id),
    requests.map((request) => request.id),
  );

  return { byId, dispatches };
}

test("six ordinary tools return identical replies across bundled and multibyte-split stream chunks", async (t) => {
  const expectedCatalog = structuredClone(fixedTools(false));
  const requests = makeConversation();
  const serialized = requests.map((req) => JSON.stringify(req));

  const modes = [
    {
      name: "one-line-per-chunk",
      makeInput: () =>
        createUtf8ChunkInput(
          serialized.map((line) => Buffer.from(`${line}\n`, "utf8")),
        ),
    },
    {
      name: "bundled-lines-and-mid-multibyte",
      makeInput: () =>
        createUtf8ChunkInput(buildBundledChunks(serialized, "\n")),
    },
    {
      name: "per-line-multibyte-splits",
      makeInput: () =>
        createUtf8ChunkInput(buildPerLineMultibyteChunks(serialized, "\n")),
    },
    {
      name: "crlf-bundled-and-multibyte-splits",
      makeInput: () =>
        createUtf8ChunkInput(buildBundledChunks(serialized, "\r\n")),
    },
    {
      name: "utf16-surrogate-split",
      makeInput: () =>
        createUtf8ChunkInput(buildSurrogatePairChunks(serialized, "\n")),
    },
  ];

  const results = [];
  for (const mode of modes) {
    await t.test(mode.name, async (st) => {
      const result = await replayConversation(
        st,
        mode.name,
        mode.makeInput,
        requests,
      );
      results.push({ name: mode.name, ...result });

      const textOf = (id) => result.byId.get(id).result.content[0].text;

      // Initialize: single-line instructions and fixed catalog contract.
      const initResult = result.byId.get("init-1").result;
      assert.equal(initResult.capabilities.tools.listChanged, false);
      assert.equal(initResult.instructions, serverInstructions);
      assert.doesNotMatch(initResult.instructions, /[\r\n]/);
      assert.ok([...initResult.instructions].length <= 250);

      // Entire catalog matches before load, after load, and after unload.
      for (const listId of [
        "list-before",
        "list-after-load",
        "list-after-unload",
      ]) {
        const tools = result.byId.get(listId).result.tools;
        assert.equal(tools.length, 6);
        assert.deepEqual(
          tools.map((tool) => tool.name),
          EXPECTED_TOOL_NAMES,
        );
        assert.deepEqual(tools, expectedCatalog);
      }

      // Query text preserved verbatim across fragmented boundaries.
      const searchReply = JSON.parse(textOf("search-1"));
      assert.equal(searchReply.query, MULTIBYTE_QUERY);
      assert.deepEqual(searchReply.hits, [MULTIBYTE_BELT]);

      // Load preserves tool/skill identities and multibyte belt name.
      const loadReply = JSON.parse(textOf("load-1"));
      assert.equal(loadReply.status, "loaded");
      assert.deepEqual(
        loadReply.items.map((item) => [item.kind, item.name]),
        [
          ["tool", "synth/format_note"],
          ["skill", "note-guide"],
        ],
      );

      // Status reflects loaded belt name verbatim and then returns to empty.
      const ownLine = `Own tools: ${ownToolTokens(false)} tokens`;
      assert.equal(
        textOf("status-loaded"),
        `Loaded: ${MULTIBYTE_BELT}\n${ownLine}`,
      );

      const unloadReply = JSON.parse(textOf("unload-1"));
      assert.equal(unloadReply.unloaded, MULTIBYTE_BELT);
      assert.deepEqual(unloadReply.stillLoaded, []);
      assert.deepEqual(unloadReply.loads, {});
      assert.equal(textOf("status-unloaded"), `Loaded: nothing\n${ownLine}`);

      // Exactly one dispatch per action and no unexpected backend calls.
      assert.deepEqual(result.dispatches.search, [{ query: MULTIBYTE_QUERY }]);
      assert.deepEqual(result.dispatches.load, [MULTIBYTE_BELT]);
      assert.deepEqual(result.dispatches.unload, [
        [syntheticTool, syntheticSkill],
      ]);
      assert.deepEqual(result.dispatches.status, [[MULTIBYTE_BELT], []]);
      assert.deepEqual(result.dispatches.runTool, []);
      assert.deepEqual(result.dispatches.readSkill, []);
      assert.deepEqual(result.dispatches.lookUpTool, []);
      assert.deepEqual(result.dispatches.runScript, []);
    });
  }

  // Compare every decoded reply by request ID across all chunking modes.
  const baseline = results[0];
  for (const variant of results.slice(1)) {
    for (const request of requests) {
      assert.deepEqual(
        variant.byId.get(request.id),
        baseline.byId.get(request.id),
        `${variant.name} differed from ${baseline.name} for id ${request.id}`,
      );
    }
  }
});
