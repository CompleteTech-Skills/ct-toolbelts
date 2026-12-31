import assert from "node:assert/strict";
import test from "node:test";
import { createBeltDraft } from "../packages/core/src/belt-draft.ts";
import {
  answerSaveQuestion,
  buildSaveQuestion,
} from "../packages/core/src/save-question.ts";

const fingerprint = (digit) => `sha256:${digit.repeat(64)}`;

const tool = (name, digit) => ({
  kind: "tool",
  server: "shared-server",
  package: "npm:@example/shared-server@1.2.3",
  tools: [{ name, fingerprint: fingerprint(digit) }],
});

const skill = {
  kind: "skill",
  name: "accessibility-review",
  repo: "github.com/example/review-skills",
  path: "skills/accessibility-review",
  commit: "a".repeat(40),
};

const candidate = (kind, id, item, need) => ({
  ref: { kind, id },
  item,
  foundOn: "synthetic",
  need,
});

test("removing one shared-server tool keeps save candidates isolated across refusal and retry", async () => {
  const originalBelt = {
    format_version: 1,
    name: "web-review",
    version: "1.0.0",
    items: [skill],
  };
  const originalSnapshot = structuredClone(originalBelt);
  const draft = createBeltDraft({
    needs: ["review accessibility", "check links", "audit forms"],
    start: {
      id: "saved:web-review",
      belt: originalBelt,
      matched: ["review accessibility"],
      missing: ["check links", "audit forms"],
    },
  });

  const checkLinks = candidate(
    "tool",
    "shared-server/check_links",
    tool("check_links", "1"),
    "check links",
  );
  const auditForms = candidate(
    "tool",
    "shared-server/audit_forms",
    tool("audit_forms", "2"),
    "audit forms",
  );
  const independentSkill = candidate(
    "skill",
    "forms-skill",
    {
      kind: "skill",
      name: "form-review",
      repo: "github.com/example/form-skills",
      path: "skills/form-review",
      commit: "b".repeat(40),
    },
    "audit forms",
  );
  const addedOnly = (...items) => items.map(({ ref, item }) => ({ ref, item }));

  assert.deepEqual(draft.missing(), ["check links", "audit forms"]);
  assert.deepEqual(draft.added(), []);

  assert.deepEqual(
    await draft.add(checkLinks, async () => ({ status: "loaded" })),
    {
      status: "added",
    },
  );
  assert.deepEqual(draft.missing(), ["audit forms"]);
  assert.deepEqual(draft.added(), addedOnly(checkLinks));

  assert.deepEqual(
    await draft.add(auditForms, async () => ({ status: "loaded" })),
    {
      status: "added",
    },
  );
  assert.deepEqual(draft.missing(), []);
  assert.deepEqual(draft.added(), addedOnly(checkLinks, auditForms));

  assert.deepEqual(
    await draft.add(independentSkill, async () => ({ status: "loaded" })),
    { status: "added" },
  );
  assert.deepEqual(draft.missing(), []);
  assert.deepEqual(
    draft.added(),
    addedOnly(checkLinks, auditForms, independentSkill),
  );

  assert.equal(draft.remove({ ...checkLinks.ref }), true);
  assert.deepEqual(draft.missing(), ["check links"]);
  assert.deepEqual(draft.added(), addedOnly(auditForms, independentSkill));

  assert.deepEqual(
    await draft.add(checkLinks, async () => ({
      status: "refused",
      message: "synthetic refusal",
    })),
    { status: "refused", message: "synthetic refusal" },
  );
  assert.deepEqual(draft.missing(), ["check links"]);
  const intermediateCandidates = draft.added();
  assert.deepEqual(
    intermediateCandidates,
    addedOnly(auditForms, independentSkill),
  );

  const question = buildSaveQuestion({
    candidates: intermediateCandidates,
    events: [],
    job: "web review",
    takenNames: [],
  });
  assert.deepEqual(
    question.items.map(({ ref }) => ref),
    [auditForms.ref, independentSkill.ref],
  );
  const survivingTool = question.items.find(
    ({ ref }) => ref.id === auditForms.ref.id,
  );
  assert.ok(survivingTool);
  assert.deepEqual(survivingTool.item, auditForms.item);
  assert.ok(question.items.every(({ ref }) => ref.id !== checkLinks.ref.id));

  const sink = [];
  assert.deepEqual(
    await answerSaveQuestion(
      question,
      {
        choice: "save",
        name: "web-review-tools",
        selected: [auditForms.ref],
      },
      async (text, origin) => {
        sink.push({ text, origin });
        return { status: "stored", entry: { id: "saved:web-review-tools" } };
      },
    ),
    { status: "saved", id: "saved:web-review-tools" },
  );
  assert.equal(sink.length, 1);
  assert.equal(sink[0].origin, "saved");
  const saved = JSON.parse(sink[0].text);
  assert.deepEqual(saved.items, [auditForms.item]);
  assert.equal(saved.items[0].package, "npm:@example/shared-server@1.2.3");
  assert.deepEqual(saved.items[0].tools, [
    { name: "audit_forms", fingerprint: fingerprint("2") },
  ]);

  assert.deepEqual(
    await draft.add(checkLinks, async () => ({ status: "loaded" })),
    {
      status: "added",
    },
  );
  assert.deepEqual(draft.missing(), []);
  assert.deepEqual(
    draft.added(),
    addedOnly(auditForms, independentSkill, checkLinks),
  );
  assert.deepEqual(originalBelt, originalSnapshot);
});
