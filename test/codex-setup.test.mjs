import assert from "node:assert/strict";
import test from "node:test";
import {
  HEADLESS_TOOLS,
  headlessPermissions,
  serverNotice,
} from "../packages/adapters/codex/src/setup.ts";

test("headless permissions name exactly the three tools", () => {
  const permissions = headlessPermissions();
  assert.deepEqual(HEADLESS_TOOLS, ["load", "unload", "run_tool"]);
  assert.equal(permissions.confirmed, false);
  assert.deepEqual(
    permissions.toml.match(/^\[mcp_servers\.ct-toolbelts\.tools\.(.+)\]$/gm),
    HEADLESS_TOOLS.map((tool) => `[mcp_servers.ct-toolbelts.tools.${tool}]`),
  );
  assert.equal(
    (permissions.toml.match(/^approval_mode = "approve"$/gm) ?? []).length,
    3,
  );
});

test("headless permissions never offer a bypass or server-wide rule", () => {
  const { toml } = headlessPermissions();
  assert.doesNotMatch(toml, /\[mcp_servers\.ct-toolbelts\]/);
  assert.doesNotMatch(toml, /bypass|sandbox/gi);
  assert.doesNotMatch(toml, /^\[mcp_servers\.ct-toolbelts\.tools\]$/m);
  assert.equal((toml.match(/^approval_mode = "approve"$/gm) ?? []).length, 3);
});

test("explanation says what stays under Tool Belts approval", () => {
  const { explanation } = headlessPermissions();
  assert.match(explanation, /codex exec.*refuses.*because nobody can answer/i);
  assert.match(
    explanation,
    /allowing `?run_tool`?.*every belt tool.*without asking/i,
  );
  assert.match(explanation, /Tool Belts still asks.*each belt tool/i);
  assert.match(explanation, /unapproved tool is refused/i);
  assert.match(explanation, /not been tested.*live headless run/i);
});

test("stopped server gives a resume command and explains saved belt state", () => {
  const notice = serverNotice("stopped", "thread-123");
  assert.match(notice, /does not start the server again in this session/i);
  assert.match(notice, /loaded belt is saved/i);
  assert.match(notice, /codex resume thread-123/);
});

test("an unsafe thread id is left out of the resume command", () => {
  assert.match(
    serverNotice("stopped", "bad;command"),
    /codex resume(?:\s|\.|$)/,
  );
  assert.doesNotMatch(serverNotice("stopped", "bad;command"), /bad;command/);
});

test("unknown server state is not reported as stopped", () => {
  const notice = serverNotice("unknown", "thread-123");
  assert.match(notice, /could not be checked/i);
  assert.doesNotMatch(notice, /stopped|does not start the server again/i);
  assert.equal(serverNotice("running", "thread-123"), null);
});
