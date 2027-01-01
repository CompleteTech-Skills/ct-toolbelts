import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createServer, serve } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function request(id, name, args = {}) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  };
}

function inputOf(messages) {
  return (async function* () {
    for (const message of messages) yield `${JSON.stringify(message)}\n`;
  })();
}

function controlledOutput(blockedId) {
  const events = new EventEmitter();
  const blocked = deferred();
  const lines = [];
  let destroyed = false;
  return {
    lines,
    blocked: blocked.promise,
    get destroyed() {
      return destroyed;
    },
    writableEnded: false,
    write(line) {
      const message = JSON.parse(line);
      lines.push(message);
      if (message.id !== blockedId) return true;
      blocked.resolve();
      return false;
    },
    once: events.once.bind(events),
    off: events.off.bind(events),
    resume() {
      events.emit("drain");
    },
    close() {
      destroyed = true;
      events.emit("close");
    },
  };
}

function syntheticBackend(label) {
  const calls = [];
  const unloaded = [];
  return {
    calls,
    unloaded,
    backend: {
      async search() {
        calls.push("search");
        return `${label} search result`;
      },
      async load(name) {
        calls.push(`load:${name}`);
        return {
          status: "loaded",
          items: [
            {
              kind: "tool",
              server: label,
              name: "shared-name",
              shown: `tool shared-name(): ${label} tool`,
            },
          ],
        };
      },
      async unload(items) {
        unloaded.push(items);
      },
      async runTool() {
        return { content: [{ type: "text", text: label }] };
      },
      async readSkill() {
        return `${label} skill`;
      },
      async status(state) {
        const loaded = Object.keys(state.loads).join(", ") || "nothing";
        return `${label} status: ${loaded}`;
      },
    },
  };
}

function responseText(message) {
  return message.result.content[0].text;
}

test("independent serve loops isolate state while one output is stalled or closes", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "fixed-output-")));
  t.after(() => rm(root, { recursive: true, force: true }));

  for (const ending of ["resume", "close"]) {
    await t.test(
      `first output ${ending}s after its load response`,
      async () => {
        const firstBackend = syntheticBackend("first-session");
        const secondBackend = syntheticBackend("second-session");
        const first = await createServer({
          backend: firstBackend.backend,
          root,
          sessionId: `first-${ending}`,
        });
        const second = await createServer({
          backend: secondBackend.backend,
          root,
          sessionId: `second-${ending}`,
        });
        const firstOutput = controlledOutput("first-load");
        const firstMessages = [
          request("first-load", "load", { name: "shared-belt" }),
          request("first-status", "status"),
          request("first-unload", "unload", { name: "shared-belt" }),
        ];
        const firstServe = serve(first, inputOf(firstMessages), firstOutput);

        await firstOutput.blocked;
        assert.deepEqual(
          firstOutput.lines.map(({ id }) => id),
          ["first-load"],
        );
        const committed = (await openSession(root, `first-${ending}`)).state;
        assert.deepEqual(Object.keys(committed.loads), ["shared-belt"]);
        assert.equal(
          firstBackend.calls.filter((call) => call === "load:shared-belt")
            .length,
          1,
        );

        const secondOutput = controlledOutput("never-block");
        await serve(
          second,
          inputOf([
            request("second-search", "search", { query: "synthetic" }),
            request("second-load", "load", { name: "shared-belt" }),
            request("second-status", "status"),
            request("second-unload", "unload", { name: "shared-belt" }),
          ]),
          secondOutput,
        );
        assert.deepEqual(
          secondOutput.lines.map(({ id }) => id),
          ["second-search", "second-load", "second-status", "second-unload"],
        );
        assert.match(
          responseText(secondOutput.lines[0]),
          /second-session search result/,
        );
        assert.match(responseText(secondOutput.lines[1]), /second-session/);
        assert.match(
          responseText(secondOutput.lines[2]),
          /second-session status: shared-belt/,
        );
        assert.match(responseText(secondOutput.lines[3]), /shared-belt/);
        assert.deepEqual(
          (await openSession(root, `second-${ending}`)).state.loads,
          {},
        );
        assert.equal(
          secondBackend.calls.filter((call) => call === "load:shared-belt")
            .length,
          1,
        );

        if (ending === "resume") {
          firstOutput.resume();
          await firstServe;
          assert.deepEqual(
            firstOutput.lines.map(({ id }) => id),
            ["first-load", "first-status", "first-unload"],
          );
          assert.match(responseText(firstOutput.lines[0]), /first-session/);
          assert.match(
            responseText(firstOutput.lines[1]),
            /first-session status: shared-belt/,
          );
          assert.match(responseText(firstOutput.lines[2]), /shared-belt/);
          assert.deepEqual(
            (await openSession(root, `first-${ending}`)).state.loads,
            {},
          );
          assert.equal(
            firstBackend.calls.filter((call) => call === "load:shared-belt")
              .length,
            1,
          );
        } else {
          firstOutput.close();
          await firstServe;
          assert.deepEqual(
            firstOutput.lines.map(({ id }) => id),
            ["first-load"],
          );
          assert.deepEqual(
            Object.keys(
              (await openSession(root, `first-${ending}`)).state.loads,
            ),
            ["shared-belt"],
          );
          assert.equal(
            firstBackend.calls.filter((call) => call === "load:shared-belt")
              .length,
            1,
          );
        }
      },
    );
  }
});
