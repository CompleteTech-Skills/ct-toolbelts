import test from "node:test";
import assert from "node:assert/strict";
import { beltApprovalView } from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = (outcome) => ({
  outcome,
  reason: `${outcome} reason`,
  requiresHumanApproval: false,
});

const item = (id, kind, name, outcome = "soft-warning") => ({
  id,
  kind,
  name,
  version: "current",
  provider: "Acme",
  trust: "Community",
  flags: [],
  decision: decision(outcome),
});

test("shows update details only beside the matching soft-warning item", () => {
  const request = {
    requestId: "request-1",
    belt: "My belt",
    items: [
      item("skill-a", "skill", "Similar skill"),
      item("skill-b", "skill", "Similar skill"),
      item("tool", "tool", "Similar tool"),
      item("allowed", "skill", "Allowed item", "allowed"),
    ],
  };
  const changes = new Map([
    [
      "skill-a",
      {
        kind: "skill",
        name: "Similar skill",
        repository: "github.com/acme/skill-a",
        previousCommit: "a".repeat(40),
        currentCommit: "b".repeat(40),
      },
    ],
    [
      "skill-b",
      {
        kind: "skill",
        name: "Similar skill",
        repository: "github.com/acme/skill-b",
        previousCommit: "c".repeat(40),
        currentCommit: "d".repeat(40),
      },
    ],
    [
      "tool",
      {
        kind: "tool",
        name: "Similar tool",
        server: "tools.acme",
        previousFingerprint: `sha256:${"1".repeat(64)}`,
        currentFingerprint: `sha256:${"2".repeat(64)}`,
        changedFields: ["description", "input schema"],
      },
    ],
    [
      "allowed",
      {
        kind: "skill",
        name: "Allowed item",
        repository: "github.com/acme/allowed",
        previousCommit: "e".repeat(40),
        currentCommit: "f".repeat(40),
      },
    ],
  ]);

  const html = renderNodes(beltApprovalView(request, [], changes).body);
  assert.match(
    html,
    /Similar skill: soft-warning reason <span>Similar skill changed from a{12} to b{12}\. Changes: <a href="https:\/\/github\.com\/acme\/skill-a\/compare\/a{40}\.\.\.b{40}"[^>]*>https:\/\/github\.com\/acme\/skill-a\/compare\/a{40}\.\.\.b{40}<\/a>/,
  );
  assert.match(
    html,
    /Similar skill: soft-warning reason <span>Similar skill changed from c{12} to d{12}\. Changes: <a href="https:\/\/github\.com\/acme\/skill-b\/compare\/c{40}\.\.\.d{40}"[^>]*>https:\/\/github\.com\/acme\/skill-b\/compare\/c{40}\.\.\.d{40}<\/a>/,
  );
  assert.match(
    html,
    /Similar tool: soft-warning reason Similar tool on server tools\.acme changed from sha256:1{12} to sha256:2{12}\. Changed fields: description, input schema\./,
  );
  const toolWarning = html.match(/<p>Similar tool:[\s\S]*?<\/p>/)?.[0];
  assert.ok(toolWarning);
  assert.doesNotMatch(toolWarning, /<a /);
  assert.doesNotMatch(html, /Allowed item changed from/);
});

test("keeps warning rendering when optional change details are absent", () => {
  const request = {
    requestId: "request-2",
    belt: "Another belt",
    items: [item("plain-warning", "skill", "Plain warning")],
  };
  const html = renderNodes(beltApprovalView(request, []).body);
  assert.match(html, /Plain warning: soft-warning reason/);
  assert.doesNotMatch(html, /Changes:|Changed fields:/);
});
