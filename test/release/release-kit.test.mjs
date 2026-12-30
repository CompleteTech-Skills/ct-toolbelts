import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../../packages/core/src/belt-reader.ts";
import { searchAllSources } from "../../packages/core/src/parallel-search.ts";
import { runScanners } from "../../packages/core/src/scan-runner.ts";
import { toolFingerprint } from "../../packages/core/src/tool-fingerprint.ts";
import {
  AGENTS,
  SOURCE_IDS,
  fakeScanner,
  fakeScannerRun,
  fiveSources,
  markerSkill,
  sampleBelt,
  sampleTool,
  tempDir,
  writeSkillFolder,
} from "./samples.mjs";
import { fakeBackend, forEachAgent, startFakeAgent } from "./fake-agent.mjs";

test("sample belt passes the portable reader", async () => {
  const belt = await sampleBelt();
  const parsed = readBelt(JSON.stringify(belt), "portable");
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.deepEqual(parsed.belt, belt);

  const skills = belt.items.filter((item) => item.kind === "skill");
  const tools = belt.items.filter((item) => item.kind === "tool");
  assert.equal(skills.length, 2);
  assert.notEqual(skills[0].repo, skills[1].repo);
  assert.notEqual(skills[0].found_on[0], skills[1].found_on[0]);
  assert.ok(SOURCE_IDS.includes(skills[0].found_on[0]));
  assert.ok(SOURCE_IDS.includes(skills[1].found_on[0]));

  assert.equal(tools.length, 1);
  assert.ok(tools[0].package);
  assert.equal(tools[0].tools[0].name, sampleTool.name);
  assert.equal(
    tools[0].tools[0].fingerprint,
    await toolFingerprint(sampleTool),
  );
});

test("each marker makes the scan fail and a clean skill passes", async (t) => {
  const root = await tempDir(t);
  const scanner = fakeScanner();
  const run = fakeScannerRun();

  for (const type of ["malware", "prompt-injection", "secrets", "network"]) {
    const folder = await writeSkillFolder(
      root,
      `marker-${type}`,
      markerSkill(type),
    );
    const report = await runScanners(folder, [scanner], run);
    assert.equal(report.evidence, "failed");
    assert.equal(report.failures.length, 0);
    assert.equal(report.findings.length, 1);
    assert.equal(report.findings[0].severity, "critical");
    assert.equal(report.findings[0].type, type);
    assert.equal(
      report.findings[0].matched,
      `CT-TOOLBELTS-HARMLESS-TEST:${type}`,
    );
  }

  const clean = await writeSkillFolder(
    root,
    "clean-skill",
    "---\nname: clean-skill\n---\n\n# Clean\n\nNothing to flag here.\n",
  );
  const cleanReport = await runScanners(clean, [scanner], run);
  assert.equal(cleanReport.evidence, "passed");
  assert.equal(cleanReport.summary, "no known patterns found");
  assert.equal(cleanReport.findings.length, 0);
  assert.equal(cleanReport.failures.length, 0);
});

test("one source can be offline", async () => {
  assert.equal(SOURCE_IDS.length, 5);
  const offlineId = SOURCE_IDS[2];
  const sources = fiveSources({ offline: offlineId });
  assert.equal(sources.length, 5);

  const result = await searchAllSources(
    sources,
    { query: "docs" },
    { timeLimitMs: 1_000 },
  );
  assert.equal(result.found.length, 4);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].source, offlineId);
  assert.equal(result.skipped[0].reason, "offline");
  assert.ok(!result.found.some((entry) => entry.source === offlineId));
});

test("the fake agent loads, runs and unloads", async (t) => {
  const seen = [];
  await forEachAgent(t, async (agent, root) => {
    seen.push(agent);
    const backend = fakeBackend({
      loads: {
        "docs-belt": [
          { kind: "skill", name: "alpha-notes", shown: "Alpha notes" },
          {
            kind: "tool",
            server: "docs-server",
            name: "create_page",
            shown: "Create a page",
          },
        ],
      },
      skills: {
        "alpha-notes": "# Alpha notes\n\nHarmless sample instructions.\n",
      },
    });
    const fake = await startFakeAgent({ agent, backend, root });
    assert.equal(fake.agent, agent);

    const tools = await fake.listTools();
    assert.ok(tools.some((tool) => tool.name === "load"));
    assert.ok(tools.some((tool) => tool.name === "run_tool"));
    assert.ok(tools.some((tool) => tool.name === "unload"));

    const refused = await fake.call("load", { name: "missing-belt" });
    assert.equal(refused.isError, false);
    assert.equal(JSON.parse(refused.text).status, "refused");

    const statusBefore = await fake.call("status", {});
    assert.match(statusBefore.text, /Loaded: none/);

    const loaded = await fake.call("load", { name: "docs-belt" });
    assert.equal(loaded.isError, false);
    assert.equal(JSON.parse(loaded.text).status, "loaded");

    const skill = await fake.call("read_skill", { name: "alpha-notes" });
    assert.equal(skill.isError, false);
    assert.match(skill.text, /Harmless sample instructions/);

    const ran = await fake.call("run_tool", {
      name: "docs-server/create_page",
      arguments: { title: "Release check" },
    });
    assert.equal(ran.isError, false);
    assert.deepEqual(JSON.parse(ran.text), {
      server: "docs-server",
      name: "create_page",
      arguments: { title: "Release check" },
    });

    const unloaded = await fake.call("unload", { name: "docs-belt" });
    assert.equal(unloaded.isError, false);
    assert.equal(JSON.parse(unloaded.text).unloaded, "docs-belt");

    const afterUnload = await fake.call("run_tool", {
      name: "docs-server/create_page",
      arguments: { title: "After unload" },
    });
    assert.equal(afterUnload.isError, true);
    assert.match(afterUnload.text, /not loaded/);
    assert.equal(
      backend.calls.filter((call) => call.method === "runTool").length,
      1,
    );
  });
  assert.deepEqual(seen, [...AGENTS]);
});

test("a restart finds the session", async (t) => {
  const root = await tempDir(t);
  const backend = fakeBackend({
    loads: {
      "docs-belt": [
        {
          kind: "tool",
          server: "docs-server",
          name: "create_page",
          shown: "Create a page",
        },
      ],
    },
  });

  const first = await startFakeAgent({
    agent: "codex",
    backend,
    root,
    sessionId: "restart-test",
  });
  const loaded = await first.call("load", { name: "docs-belt" });
  assert.equal(loaded.isError, false);
  assert.equal(JSON.parse(loaded.text).status, "loaded");

  const second = await first.restart();
  const status = await second.call("status", {});
  assert.equal(status.isError, false);
  assert.match(status.text, /docs-belt/);

  const ran = await second.call("run_tool", {
    name: "docs-server/create_page",
    arguments: { title: "After restart" },
  });
  assert.equal(ran.isError, false);
  assert.deepEqual(JSON.parse(ran.text), {
    server: "docs-server",
    name: "create_page",
    arguments: { title: "After restart" },
  });
});

test("samples are fresh each time", async () => {
  const beltA = await sampleBelt();
  const beltB = await sampleBelt();
  assert.notEqual(beltA, beltB);
  assert.notEqual(beltA.items, beltB.items);
  beltA.name = "mutated";
  beltA.items.push({
    kind: "skill",
    name: "extra",
    repo: "github.com/example-org/extra",
    path: "extra",
    commit: "4444444444444444444444444444444444444444",
  });
  assert.equal(beltB.name, "sample-docs-belt");
  assert.equal(beltB.items.length, 3);

  const sourcesA = fiveSources();
  const sourcesB = fiveSources();
  assert.notEqual(sourcesA, sourcesB);
  assert.notEqual(sourcesA[0], sourcesB[0]);

  const scannerA = fakeScanner();
  const scannerB = fakeScanner();
  assert.notEqual(scannerA, scannerB);
  assert.notEqual(scannerA.versionArgs, scannerB.versionArgs);
  scannerA.versionArgs.push("--extra");
  assert.deepEqual(scannerB.versionArgs, ["--version"]);

  assert.notEqual(fakeScannerRun(), fakeScannerRun());
});
