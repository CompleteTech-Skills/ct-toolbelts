import assert from "node:assert/strict";
import test from "node:test";
import {
  headlessSetupGuidance,
  serverNotice,
} from "../packages/adapters/codex/src/setup.ts";

test("headless guidance withholds permissions until per-tool approval exists", () => {
  const guidance = headlessSetupGuidance();
  assert.equal(guidance.confirmed, false);
  assert.equal(Object.hasOwn(guidance, "toml"), false);
  assert.match(guidance.explanation, /do not approve `run_tool`/i);
  assert.match(
    guidance.explanation,
    /does not yet check each belt tool's approval/i,
  );
  assert.match(
    guidance.explanation,
    /per-tool approval is planned but not implemented/i,
  );
  assert.match(guidance.explanation, /not been tested.*live headless run/i);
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
