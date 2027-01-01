import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { handleUnload } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { explainUnloadOffsettingSizeChanges } from "../packages/picker/src/unload-offsetting-size-changes.ts";

const row = (id, name, tokens, kind = "skill") => ({
  id,
  kind,
  name,
  tokens,
});

function scoreWarning(snapshot) {
  const score = calculateLoadScore({
    totalContext: 10_000,
    items: [...snapshot.loaded, ...snapshot.staying].map((item) => ({
      kind: item.kind,
      tokens: item.tokens,
      loaded: true,
    })),
  });
  return describeScore(score, { estimate: false, personPresent: true });
}

function snapshot(loaded, staying = []) {
  const result = { loaded, staying };
  return { ...result, warning: scoreWarning(result) };
}

function textOf(view) {
  return renderNodes(view.body);
}

function unloadTargets(view) {
  const targets = [];
  const visit = (node) => {
    if (typeof node === "string") return;
    if (node.tag === "form") {
      const inputs = node.children.filter(
        (child) => typeof child !== "string" && child.tag === "input",
      );
      const values = Object.fromEntries(
        inputs.map((input) => [input.attrs.name, input.attrs.value]),
      );
      if (values.action === "unload") targets.push(values.item);
    }
    node.children.forEach(visit);
  };
  view.body.forEach(visit);
  return targets;
}

test("offsetting refresh changes preserve totals while active size ranks turn over", async (t) => {
  const selected = row("skill:selected", "Selected guide", 800);
  const alphaBefore = row("skill:alpha", "Alpha", 300);
  const betaBefore = row("skill:beta", "Beta", 600);
  const gammaBefore = row("skill:gamma", "Gamma", 300);
  const before = snapshot([selected, alphaBefore, betaBefore, gammaBefore]);
  const refreshed = snapshot(
    [
      row("skill:alpha", "Alpha", 500),
      row("skill:beta", "Beta", 400),
      row("skill:gamma", "Gamma", 500),
    ],
    [row("skill:selected", "Selected guide", 600)],
  );

  assert.equal(
    [...before.loaded, ...before.staying].reduce(
      (sum, item) => sum + item.tokens,
      0,
    ),
    [...refreshed.loaded, ...refreshed.staying].reduce(
      (sum, item) => sum + item.tokens,
      0,
    ),
  );
  assert.equal(before.loaded.length + before.staying.length, 4);
  assert.equal(refreshed.loaded.length + refreshed.staying.length, 4);
  assert.ok(betaBefore.tokens > alphaBefore.tokens);
  assert.ok(refreshed.loaded[0].tokens > refreshed.loaded[1].tokens);
  assert.equal(before.warning.score, "52");
  assert.equal(before.warning.label, "Slow down");
  assert.equal(refreshed.warning.score, "52");
  assert.equal(refreshed.warning.label, "Slow down");

  const explanation = explainUnloadOffsettingSizeChanges(before, refreshed);
  assert.match(
    explanation,
    /moved into retained context: skill Selected guide/,
  );
  assert.match(explanation, /Selected guide .*about 600 tokens/);
  assert.match(
    explanation,
    /Alpha .*grew from about 300 to about 500 tokens \(\+200\)/,
  );
  assert.match(
    explanation,
    /Beta .*shrank from about 600 to about 400 tokens \(-200\)/,
  );
  assert.match(
    explanation,
    /Gamma .*grew from about 300 to about 500 tokens \(\+200\)/,
  );
  assert.match(explanation, /Refreshed warning: 52 Slow down/);
  assert.doesNotMatch(explanation, /freed|recovered|saved/);

  for (const refused of [false, true]) {
    await t.test(
      refused ? "failed callback" : "successful callback",
      async () => {
        let reads = 0;
        const unloadCalls = [];
        const view = await handleUnload(
          { action: ["unload"], item: [selected.id] },
          {
            async read() {
              reads += 1;
              return reads === 1 ? before : refreshed;
            },
            async unload(id) {
              unloadCalls.push(id);
              return refused
                ? { ok: false, message: "Synthetic refusal." }
                : { ok: true };
            },
          },
        );
        const html = textOf(view);
        const paired = explainUnloadOffsettingSizeChanges(before, refreshed);

        assert.deepEqual(unloadCalls, [selected.id]);
        assert.equal(reads, 2);
        assert.ok(html.indexOf("Alpha") < html.indexOf("Beta"));
        assert.ok(html.indexOf("Alpha") < html.indexOf("Gamma"));
        assert.match(html, /Alpha.*about 500 tokens.*Gamma.*about 500 tokens/s);
        assert.match(html, /Selected guide/);
        assert.match(html, /600 tokens/);
        assert.doesNotMatch(html, new RegExp(`Unload[^<]*${selected.id}`));
        assert.deepEqual(unloadTargets(view), [
          "skill:alpha",
          "skill:gamma",
          "skill:beta",
        ]);
        assert.match(html, new RegExp(refreshed.warning.score));
        assert.match(paired, /Refreshed warning:/);

        if (refused) {
          assert.match(view.announcement, /Selected guide was not unloaded/);
          assert.doesNotMatch(view.announcement, /Selected guide unloaded\./);
          assert.doesNotMatch(paired, /unloaded successfully|was unloaded/);
        } else {
          assert.match(view.announcement, /Selected guide unloaded\./);
          assert.match(view.announcement, new RegExp(refreshed.warning.score));
        }
      },
    );
  }
});
