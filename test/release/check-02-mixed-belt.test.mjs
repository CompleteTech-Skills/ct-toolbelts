import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { decideApproval } from "../../packages/core/src/approval-decisions.ts";
import { calculateLoadScore } from "../../packages/core/src/load-score.ts";
import { runScanners } from "../../packages/core/src/scan-runner.ts";
import { reviewTools } from "../../packages/core/src/tool-update.ts";
import { describeScore } from "../../packages/picker/src/score-warning.ts";
import {
  prepareSkill,
  prepareTools,
} from "../../packages/server/src/belt-item-prepare.ts";
import { loadBelt } from "../../packages/server/src/belt-load.ts";
import { createPassThrough } from "../../packages/server/src/pass-through.ts";
import { openSession } from "../../packages/server/src/session-state.ts";
import { createSkillReader } from "../../packages/server/src/skill-delivery.ts";
import { forEachAgent, startFakeAgent } from "./fake-agent.mjs";
import {
  fakeScanner,
  fakeScannerRun,
  markerSkill,
  sampleBelt,
  sampleTool,
  writeSkillFolder,
} from "./samples.mjs";

function skillText(name, description = `Synthetic instructions for ${name}.`) {
  return [
    "---",
    `name: ${name}`,
    `description: ${description}`,
    "---",
    "",
    `# ${name}`,
    "",
    `These are harmless test instructions for ${name}.`,
    "",
  ].join("\n");
}

function approvalEvidence({
  scope = "belt",
  scopeId,
  setting = "one-time",
  itemId,
  approvedVersion,
  operations = ["download", "load"],
}) {
  return {
    valid: true,
    scope,
    scopeId,
    setting,
    operations,
    itemId,
    approvedVersion,
  };
}

function makeFakeConnection(tools, events, serverName) {
  let listener = () => {};
  return {
    async listTools() {
      events.push({ type: "listTools", server: serverName });
      return tools.map((tool) => ({ ...tool }));
    },
    async callTool(name, args) {
      events.push({
        type: "callTool",
        server: serverName,
        name,
        args: { ...args },
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              server: serverName,
              name,
              arguments: args,
            }),
          },
        ],
      };
    },
    onToolsChanged(fn) {
      listener = fn;
    },
    async close() {
      events.push({ type: "close", server: serverName });
    },
    notifyChanged() {
      listener();
    },
  };
}

async function createBeltHarness({
  root,
  belt,
  skillContents = {},
  downloadFailures = {},
  serverTools = [sampleTool],
  approveSkillDownload = () => undefined,
  approveSkillLoad = () => undefined,
  approveToolLoad = () => undefined,
  toolSetting = "one-time",
  approveToolRun = () => true,
  keepRest = async () => null,
  confirmScore = async () => null,
  totalContext = 200_000,
}) {
  const events = [];
  const loadedSkillNames = new Set();
  const loadedToolKeys = new Set();
  const skillCacheRoot = path.join(root, "skills");
  await mkdir(skillCacheRoot, { recursive: true });

  const reader = createSkillReader((name) => loadedSkillNames.has(name));
  const scanner = fakeScanner();
  const runScan = fakeScannerRun();

  const passThrough = createPassThrough({
    async connect(server) {
      events.push({ type: "connect", server });
      return makeFakeConnection(serverTools, events, server);
    },
    async review(server, tool, expectedFingerprint) {
      events.push({
        type: "review",
        server,
        name: tool.name,
        expectedFingerprint,
      });
      const itemId = `${server}/${tool.name}`;
      const evidence = approveToolLoad(server, tool, expectedFingerprint);
      const [review] = await reviewTools({
        server,
        expected: [
          {
            name: tool.name,
            fingerprint: expectedFingerprint,
            isNewItem: false,
            evidence,
          },
        ],
        current: [tool],
        scope: "belt",
        scopeId: `belt:${belt.name}`,
        setting: toolSetting,
        scan: async () => "passed",
      });
      if (
        !review ||
        review.outcome === "held" ||
        review.outcome === "missing"
      ) {
        return "hold";
      }
      return review.outcome === "load-with-warning" ? "warn" : "load";
    },
    async approve(server, tool, args) {
      events.push({
        type: "approval",
        operation: "run",
        target: `${server}/${tool.name}`,
        args: { ...args },
      });
      return approveToolRun(server, tool, args);
    },
  });

  const backend = {
    async search(args) {
      events.push({ type: "search", query: args.query });
      return JSON.stringify({ query: args.query, matches: [belt.name] });
    },
    async load(name) {
      events.push({ type: "load", name });
      if (name !== belt.name) {
        return { status: "refused", message: `Unknown belt: ${name}` };
      }

      const result = await loadBelt(belt.items, {
        async prepare(item) {
          if (item.kind === "skill") {
            return prepareSkill(item, {
              async decide(operation, skillItem, scan) {
                events.push({
                  type: "approval",
                  operation,
                  target: skillItem.name,
                  scan,
                });
                const evidence =
                  operation === "download"
                    ? approveSkillDownload(skillItem)
                    : approveSkillLoad(skillItem, scan);
                return decideApproval({
                  operation,
                  scope: "belt",
                  scopeId: `belt:${belt.name}`,
                  setting: "one-time",
                  itemId: skillItem.name,
                  currentVersion: skillItem.commit,
                  isNewItem: false,
                  scan,
                  evidence,
                });
              },
              async download(skillItem) {
                events.push({ type: "download", target: skillItem.name });
                if (Object.hasOwn(downloadFailures, skillItem.name)) {
                  throw new Error(downloadFailures[skillItem.name]);
                }
                const text = Object.hasOwn(skillContents, skillItem.name)
                  ? skillContents[skillItem.name]
                  : skillText(skillItem.name);
                const folder = await writeSkillFolder(
                  skillCacheRoot,
                  skillItem.name,
                  text,
                );
                return {
                  ...folder,
                  identity: {
                    repository: skillItem.repo,
                    folder: skillItem.path,
                    commit: skillItem.commit,
                  },
                };
              },
              async scan(folder) {
                const nameFromPath = path.basename(folder.path);
                events.push({ type: "scan", target: nameFromPath });
                return runScanners(folder, [scanner], runScan);
              },
              reader: {
                add(skill) {
                  reader.add(skill);
                  loadedSkillNames.add(skill.name);
                },
                get(skillName) {
                  return reader.get(skillName);
                },
                remove(skillName) {
                  reader.remove(skillName);
                  loadedSkillNames.delete(skillName);
                },
              },
              isLoaded(skillName) {
                return loadedSkillNames.has(skillName);
              },
            });
          }

          events.push({
            type: "approval",
            operation: "load",
            target: item.server,
            scan: "passed",
          });
          const preCheck = await Promise.all(
            item.tools.map((tool) =>
              decideApproval({
                operation: "load",
                scope: "belt",
                scopeId: `belt:${belt.name}`,
                setting: toolSetting,
                itemId: `${item.server}/${tool.name}`,
                currentVersion: tool.fingerprint,
                isNewItem: false,
                scan: "passed",
                evidence: approveToolLoad(
                  item.server,
                  { name: tool.name },
                  tool.fingerprint,
                ),
              }),
            ),
          );
          const blocked = preCheck.find(
            (decision) =>
              decision.outcome !== "allowed" &&
              decision.outcome !== "soft-warning",
          );
          if (blocked) {
            return {
              ready: [],
              failed: [
                {
                  label: item.server,
                  status:
                    blocked.outcome === "approval-required"
                      ? "waiting"
                      : "failed",
                  reason: blocked.reason,
                },
              ],
              async release() {},
            };
          }

          return prepareTools(item, {
            async load(server, tools) {
              const loaded = await passThrough.load(server, tools);
              for (const entry of loaded.items) {
                loadedToolKeys.add(entry.name);
              }
              return loaded;
            },
            unload(key) {
              loadedToolKeys.delete(key);
              passThrough.unload(key);
            },
            isLoaded(key) {
              return loadedToolKeys.has(key);
            },
            listLoaded() {
              return [...loadedToolKeys];
            },
          });
        },
        async score(items) {
          events.push({ type: "score", count: items.length });
          const score = calculateLoadScore({
            items: items.map((item) => ({
              kind: item.kind,
              tokens: Math.ceil(item.shown.length / 4),
              loaded: true,
              inContext: true,
            })),
            totalContext,
          });
          return describeScore(score, { estimate: false, personPresent: true });
        },
        async keepRest(failures, ready) {
          events.push({
            type: "keepRest",
            failures: failures.map((f) => ({ ...f })),
            readyCount: ready.length,
          });
          return keepRest(failures, ready);
        },
        async confirmScore(warning, items) {
          events.push({ type: "confirmScore", score: warning.score });
          return confirmScore(warning, items);
        },
      });

      if (result.status === "loaded") {
        return { status: "loaded", items: result.items };
      }
      return { status: result.status, message: result.message };
    },
    async runTool(server, name, args) {
      return passThrough.run(`${server}/${name}`, args);
    },
    async readSkill(name, file) {
      events.push({ type: "readSkill", name, file });
      return reader.read(name, file);
    },
    async status(state) {
      const names = Object.keys(state.loads);
      return `Loaded: ${names.length ? names.join(", ") : "none"}`;
    },
  };

  return { backend, events };
}

function approveAll(belt) {
  const scopeId = `belt:${belt.name}`;
  return {
    approveSkillDownload: (item) =>
      approvalEvidence({
        scopeId,
        itemId: item.name,
        approvedVersion: item.commit,
      }),
    approveSkillLoad: (item) =>
      approvalEvidence({
        scopeId,
        itemId: item.name,
        approvedVersion: item.commit,
      }),
    approveToolLoad: (server, tool, expectedFingerprint) =>
      approvalEvidence({
        scopeId,
        itemId: `${server}/${tool.name}`,
        approvedVersion: expectedFingerprint,
      }),
  };
}

test("one load call brings both skills and the tool", async (t) => {
  const belt = await sampleBelt();
  const sources = new Set(
    belt.items
      .filter((item) => item.kind === "skill")
      .flatMap((item) => item.found_on),
  );
  assert.equal(sources.size, 2);

  await forEachAgent(t, async (agent, root) => {
    const { backend, events } = await createBeltHarness({
      root,
      belt,
      ...approveAll(belt),
    });
    const fake = await startFakeAgent({ agent, backend, root });

    const result = await fake.call("load", { name: belt.name });
    assert.equal(result.isError, false);

    const parsed = JSON.parse(result.text);
    assert.equal(parsed.status, "loaded");

    const loadCalls = events.filter((event) => event.type === "load");
    assert.equal(loadCalls.length, 1);

    const names = parsed.items.map((item) => item.name).sort();
    assert.deepEqual(names, [
      "alpha-notes",
      "beta-review",
      "docs-server/create_page",
    ]);

    for (const skillName of ["alpha-notes", "beta-review"]) {
      const downloadApproval = events.findIndex(
        (e) =>
          e.type === "approval" &&
          e.operation === "download" &&
          e.target === skillName,
      );
      const download = events.findIndex(
        (e) => e.type === "download" && e.target === skillName,
      );
      const scan = events.findIndex(
        (e) => e.type === "scan" && e.target === skillName,
      );
      const loadApproval = events.findIndex(
        (e) =>
          e.type === "approval" &&
          e.operation === "load" &&
          e.target === skillName,
      );
      assert.ok(downloadApproval >= 0);
      assert.ok(downloadApproval < download);
      assert.ok(download < scan);
      assert.ok(scan < loadApproval);
    }

    const toolApproval = events.findIndex(
      (e) =>
        e.type === "approval" &&
        e.operation === "load" &&
        e.target === "docs-server",
    );
    const connect = events.findIndex(
      (e) => e.type === "connect" && e.server === "docs-server",
    );
    const review = events.findIndex(
      (e) =>
        e.type === "review" &&
        e.server === "docs-server" &&
        e.name === "create_page",
    );
    assert.ok(toolApproval >= 0);
    assert.ok(toolApproval < connect);
    assert.ok(connect < review);
  });
});

test("loaded items work", async (t) => {
  const belt = await sampleBelt();
  await forEachAgent(t, async (agent, root) => {
    const { backend, events } = await createBeltHarness({
      root,
      belt,
      ...approveAll(belt),
    });
    const fake = await startFakeAgent({ agent, backend, root });

    const loaded = await fake.call("load", { name: belt.name });
    assert.equal(loaded.isError, false);

    const alpha = await fake.call("read_skill", { name: "alpha-notes" });
    assert.equal(alpha.isError, false);
    assert.match(alpha.text, /harmless test instructions for alpha-notes/i);

    const beta = await fake.call("read_skill", { name: "beta-review" });
    assert.equal(beta.isError, false);
    assert.match(beta.text, /harmless test instructions for beta-review/i);

    const input = { title: "Release Check 2", body: "Mixed belt loaded." };
    const run = await fake.call("run_tool", {
      name: "docs-server/create_page",
      arguments: input,
    });
    assert.equal(run.isError, false);
    assert.deepEqual(JSON.parse(run.text), {
      server: "docs-server",
      name: "create_page",
      arguments: input,
    });

    const toolCalls = events.filter((event) => event.type === "callTool");
    assert.equal(toolCalls.length, 1);
    assert.deepEqual(toolCalls[0], {
      type: "callTool",
      server: "docs-server",
      name: "create_page",
      args: input,
    });

    const runApproval = events.findIndex(
      (e) =>
        e.type === "approval" &&
        e.operation === "run" &&
        e.target === "docs-server/create_page",
    );
    const callIndex = events.findIndex((e) => e.type === "callTool");
    assert.ok(runApproval >= 0);
    assert.ok(runApproval < callIndex);
  });
});

test("the tool list does not change", async (t) => {
  const belt = await sampleBelt();
  await forEachAgent(t, async (agent, root) => {
    const { backend } = await createBeltHarness({
      root,
      belt,
      ...approveAll(belt),
    });
    const fake = await startFakeAgent({ agent, backend, root });

    const before = await fake.listTools();
    const loaded = await fake.call("load", { name: belt.name });
    assert.equal(loaded.isError, false);
    const after = await fake.listTools();

    assert.deepEqual(after, before);
    const toolNames = after.map((tool) => tool.name);
    assert.ok(!toolNames.includes("create_page"));
    assert.ok(!toolNames.includes("docs-server/create_page"));
  });
});

test("approvals and scans come first", async (t) => {
  const belt = await sampleBelt();
  await forEachAgent(t, async (agent, root) => {
    const { backend, events } = await createBeltHarness({
      root,
      belt,
    });
    const fake = await startFakeAgent({ agent, backend, root });

    const result = await fake.call("load", { name: belt.name });
    assert.equal(result.isError, false);
    const parsed = JSON.parse(result.text);
    assert.equal(parsed.status, "waiting");
    assert.match(parsed.message, /approval|waiting/i);

    assert.equal(events.filter((event) => event.type === "download").length, 0);
    assert.equal(events.filter((event) => event.type === "scan").length, 0);
    assert.equal(events.filter((event) => event.type === "connect").length, 0);
    assert.equal(events.filter((event) => event.type === "callTool").length, 0);

    const session = await openSession(root, `${agent}-session`);
    assert.deepEqual(session.state.loads, {});
  });
});

test("a failed scan pauses its item and is named", async (t) => {
  const belt = await sampleBelt();
  await forEachAgent(t, async (agent, root) => {
    const { backend, events } = await createBeltHarness({
      root,
      belt,
      ...approveAll(belt),
      skillContents: {
        "alpha-notes": markerSkill("malware"),
      },
      keepRest: async () => null,
    });
    const fake = await startFakeAgent({ agent, backend, root });

    const result = await fake.call("load", { name: belt.name });
    assert.equal(result.isError, false);
    const parsed = JSON.parse(result.text);
    assert.equal(parsed.status, "waiting");
    assert.ok(parsed.message.includes("alpha-notes"));
    assert.match(parsed.message, /scan failed|paused/i);

    const alphaLoadApproval = events.filter(
      (e) =>
        e.type === "approval" &&
        e.operation === "load" &&
        e.target === "alpha-notes",
    );
    assert.equal(alphaLoadApproval.length, 0);

    const keepRestCalls = events.filter((e) => e.type === "keepRest");
    assert.equal(keepRestCalls.length, 1);
    assert.ok(keepRestCalls[0].failures.some((f) => f.label === "alpha-notes"));

    const session = await openSession(root, `${agent}-session`);
    assert.deepEqual(session.state.loads, {});

    const readAttempt = await fake.call("read_skill", { name: "alpha-notes" });
    assert.equal(readAttempt.isError, true);
  });
});

test("one failed item is named with its reason, and keeping the rest is the person's choice", async (t) => {
  const belt = await sampleBelt();
  await forEachAgent(t, async (agent, root) => {
    const reason = "synthetic download failure";

    const unanswered = await createBeltHarness({
      root: path.join(root, "unanswered"),
      belt,
      ...approveAll(belt),
      downloadFailures: { "beta-review": reason },
      keepRest: async () => null,
    });
    const fakeUnanswered = await startFakeAgent({
      agent,
      backend: unanswered.backend,
      root: path.join(root, "unanswered"),
    });
    const unansweredResult = JSON.parse(
      (await fakeUnanswered.call("load", { name: belt.name })).text,
    );
    assert.equal(unansweredResult.status, "waiting");
    assert.ok(unansweredResult.message.includes("beta-review"));
    assert.ok(unansweredResult.message.includes(reason));
    assert.equal(
      unanswered.events.filter((e) => e.type === "keepRest").length,
      1,
    );
    assert.deepEqual(
      (await openSession(path.join(root, "unanswered"), `${agent}-session`))
        .state.loads,
      {},
    );

    const declined = await createBeltHarness({
      root: path.join(root, "declined"),
      belt,
      ...approveAll(belt),
      downloadFailures: { "beta-review": reason },
      keepRest: async () => false,
    });
    const fakeDeclined = await startFakeAgent({
      agent,
      backend: declined.backend,
      root: path.join(root, "declined"),
    });
    const declinedResult = JSON.parse(
      (await fakeDeclined.call("load", { name: belt.name })).text,
    );
    assert.equal(declinedResult.status, "refused");
    assert.ok(declinedResult.message.includes("beta-review"));
    assert.ok(declinedResult.message.includes(reason));
    assert.deepEqual(
      (await openSession(path.join(root, "declined"), `${agent}-session`)).state
        .loads,
      {},
    );

    const accepted = await createBeltHarness({
      root: path.join(root, "accepted"),
      belt,
      ...approveAll(belt),
      downloadFailures: { "beta-review": reason },
      keepRest: async () => true,
    });
    const fakeAccepted = await startFakeAgent({
      agent,
      backend: accepted.backend,
      root: path.join(root, "accepted"),
    });
    const acceptedResult = JSON.parse(
      (await fakeAccepted.call("load", { name: belt.name })).text,
    );
    assert.equal(acceptedResult.status, "loaded");
    assert.deepEqual(acceptedResult.items.map((item) => item.name).sort(), [
      "alpha-notes",
      "docs-server/create_page",
    ]);
    const alpha = await fakeAccepted.call("read_skill", {
      name: "alpha-notes",
    });
    assert.equal(alpha.isError, false);
    const beta = await fakeAccepted.call("read_skill", { name: "beta-review" });
    assert.equal(beta.isError, true);
  });
});

test("a changed tool fingerprint is not loaded silently", async (t) => {
  const belt = await sampleBelt();
  const changedTool = {
    ...sampleTool,
    description:
      "Changed description that does not match the belt fingerprint.",
  };

  await forEachAgent(t, async (agent, root) => {
    const heldRoot = path.join(root, "held");
    const held = await createBeltHarness({
      root: heldRoot,
      belt,
      ...approveAll(belt),
      serverTools: [changedTool],
      toolSetting: "one-time",
      keepRest: async () => null,
    });
    const fakeHeld = await startFakeAgent({
      agent,
      backend: held.backend,
      root: heldRoot,
    });

    const heldResult = JSON.parse(
      (await fakeHeld.call("load", { name: belt.name })).text,
    );
    assert.equal(heldResult.status, "waiting");
    assert.ok(heldResult.message.includes("docs-server/create_page"));

    const runHeld = await fakeHeld.call("run_tool", {
      name: "docs-server/create_page",
      arguments: { title: "Should not run" },
    });
    assert.equal(runHeld.isError, true);
    assert.equal(held.events.filter((e) => e.type === "callTool").length, 0);

    const warnedRoot = path.join(root, "warned");
    const warned = await createBeltHarness({
      root: warnedRoot,
      belt,
      ...approveAll(belt),
      approveToolLoad: (server, tool, expectedFingerprint) =>
        approvalEvidence({
          scopeId: `belt:${belt.name}`,
          setting: "one-time-plus-updates",
          itemId: `${server}/${tool.name}`,
          approvedVersion: expectedFingerprint,
        }),
      serverTools: [changedTool],
      toolSetting: "one-time-plus-updates",
    });
    const fakeWarned = await startFakeAgent({
      agent,
      backend: warned.backend,
      root: warnedRoot,
    });

    const warnedResult = JSON.parse(
      (await fakeWarned.call("load", { name: belt.name })).text,
    );
    assert.equal(warnedResult.status, "loaded");
    const loadedTool = warnedResult.items.find(
      (item) => item.name === "docs-server/create_page",
    );
    assert.ok(loadedTool);
    assert.match(loadedTool.shown, /^Warning: /);
  });
});
