import test from "node:test";
import assert from "node:assert/strict";
import { createSkillDescriptionToFileIndex } from "../packages/picker/src/skill-description-to-file-index.ts";

function fixture() {
  const body = "INSTRUCTION_BODY_MUST_NEVER_APPEAR";
  const skill = {
    kind: "skill",
    name: "sample",
    shown: "skill sample: A synthetic description",
    folder: {
      path: "/unused/and-never-read",
      identity: {
        repository: "example-org/synthetic-skills",
        folder: "skills/sample",
        commit: "0123456789abcdef0123456789abcdef01234567",
      },
      files: [
        "SKILL.md",
        "assets/a shared name.txt",
        'assets/guide "quoted".md',
        "examples/a shared name.txt",
        "nested/deeper/last file.txt",
      ],
    },
    body,
  };
  let loaded = true;
  let current = skill;
  const picker = createSkillDescriptionToFileIndex(
    (name) => (name === "sample" ? current : undefined),
    (name) => name === "sample" && loaded,
  );
  return {
    picker,
    setLoaded(value) {
      loaded = value;
    },
    remove() {
      current = undefined;
    },
    body,
  };
}

test("description and file pages use metadata only and expose exact selections", () => {
  const { picker, body } = fixture();
  const description = picker.open("sample");
  assert.equal(description.kind, "description");
  assert.equal(description.summary, "skill sample: A synthetic description");
  assert.doesNotMatch(JSON.stringify(description), new RegExp(body));

  const root = picker.browse("sample");
  assert.equal(root.kind, "files");
  assert.deepEqual(
    root.entries.map(({ kind, label, path }) => ({ kind, label, path })),
    [
      { kind: "folder", label: "assets", path: "assets" },
      { kind: "folder", label: "examples", path: "examples" },
      { kind: "folder", label: "nested", path: "nested" },
      { kind: "file", label: "SKILL.md", path: "SKILL.md" },
    ],
  );
  assert.doesNotMatch(root.announcement, new RegExp(body));

  const assets = picker.browse("sample", "assets");
  assert.match(assets.entries[0].label, /assets\/a shared name\.txt/);
  assert.equal(assets.entries[1].label, 'guide "quoted".md');
  assert.equal(
    picker.select("sample", 'assets/guide "quoted".md'),
    'assets/guide "quoted".md',
  );
  assert.equal(
    picker.browse("sample", "nested/deeper").entries[0].path,
    "nested/deeper/last file.txt",
  );
  assert.equal(picker.back("sample").kind, "description");
});

test("navigation and selection stop working when the loaded skill is removed", () => {
  const { picker, setLoaded, remove } = fixture();
  picker.open("sample");
  setLoaded(false);
  for (const action of [
    () => picker.browse("sample"),
    () => picker.browse("sample", "assets"),
    () => picker.back("sample"),
    () => picker.select("sample", "SKILL.md"),
  ])
    assert.throws(action, /sample is not loaded/);

  setLoaded(true);
  remove();
  assert.throws(() => picker.browse("sample"), /sample is not loaded/);
});

test("rejects unshipped and traversing paths without changing loading state", () => {
  const { picker } = fixture();
  assert.throws(
    () => picker.browse("sample", "../assets"),
    /Invalid skill folder/,
  );
  assert.throws(() => picker.browse("sample", "missing"), /not shipped/);
  assert.throws(() => picker.select("sample", "../outside"), /not shipped/);
  assert.equal(picker.open("sample").kind, "description");
});
