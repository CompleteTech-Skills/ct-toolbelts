import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { toolSchemaComparisonSection } from "../packages/picker/src/notice-tool-schema-comparison.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeNotice(
  previousVersion,
  currentVersion,
  changedFields = ["inputSchema"],
) {
  return {
    kind: "tool",
    name: "lookup",
    server: "alpha",
    previousVersion,
    currentVersion,
    changesUrl: null,
    changedFields,
    text: "lookup changed.",
  };
}

function listItems(node) {
  if (typeof node === "string") return [];
  if (node.tag === "li") return [node.children.join(" ")];
  return node.children.flatMap(listItems);
}

function renderedRows(section) {
  return Array.from(
    renderNodes([section]).matchAll(/<li>(.*?)<\/li>/gs),
    ([, text]) => text.replaceAll("&quot;", '"').replace(/[ \t\n\f\r]+/g, " "),
  );
}

function plainText(node) {
  if (typeof node === "string") return node;
  return node.children.map(plainText).join(" ");
}

async function compare(before, after, changedFields = ["inputSchema"]) {
  const previousVersion = await toolFingerprint(before);
  const currentVersion = await toolFingerprint(after);
  return toolSchemaComparisonSection(
    makeNotice(previousVersion, currentVersion, changedFields),
    before,
    after,
  );
}

async function addedInputRows(properties, required) {
  const before = { name: "lookup", inputSchema: { type: "object" } };
  const after = {
    name: "lookup",
    inputSchema: { type: "object", properties, required },
  };
  return renderedRows(await compare(before, after));
}

test("distinguishes newly added required fields from newly added optional fields", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        scope: { type: "string" },
        note: { type: "string" },
        tenant: { type: "string" },
      },
      required: ["tenant", "scope"],
    },
  };

  const section = await compare(before, after);
  assert.deepEqual(listItems(section), [
    "Added: note, scope, tenant.",
    "Added required: scope, tenant.",
  ]);
});

test("distinguishes one required key containing a comma from two required keys", async () => {
  const before = { name: "lookup", inputSchema: { type: "object" } };
  const properties = { state: {}, "city, state": {}, city: {} };
  async function rows(required) {
    return listItems(
      await compare(before, {
        name: "lookup",
        inputSchema: { type: "object", properties, required },
      }),
    );
  }

  const single = await rows(["city, state"]);
  const pair = await rows(["state", "city"]);
  const added = 'Added: "city", "city, state", "state".';
  assert.deepEqual(single, [added, 'Added required: "city, state".']);
  assert.deepEqual(pair, [added, 'Added required: "city", "state".']);
});

test("quotes both addition rows whether the zero-width space is optional or required", async () => {
  const properties = { id: {}, "id\u200b": {} };
  const added = 'Added: "id", "id\\u200b".';
  assert.deepEqual(
    [
      await addedInputRows(properties, ["id"]),
      await addedInputRows(properties, ["id\u200b"]),
    ],
    [
      [added, 'Added required: "id".'],
      [added, 'Added required: "id\\u200b".'],
    ],
  );
});

test("distinguishes a zero-width space from a literal escape in quoted additions", async () => {
  const properties = { "id\u200b": {}, "id\\u200b": {} };
  const added = 'Added: "id\\\\u200b", "id\\u200b".';
  assert.deepEqual(await addedInputRows(properties, ["id\u200b"]), [
    added,
    'Added required: "id\\u200b".',
  ]);
  assert.deepEqual(await addedInputRows(properties, ["id\\u200b"]), [
    added,
    'Added required: "id\\\\u200b".',
  ]);
});

test("keeps digits on the correct side of right-to-left letters in both addition rows", async () => {
  const properties = { "1\u05d0": {}, "\u05d01": {} };
  const added = 'Added: "1\\u05d0", "\\u05d01".';
  assert.deepEqual(
    [
      await addedInputRows(properties, ["1\u05d0"]),
      await addedInputRows(properties, ["\u05d01"]),
    ],
    [
      [added, 'Added required: "1\\u05d0".'],
      [added, 'Added required: "\\u05d01".'],
    ],
  );
});

test("escapes right-to-left output keys including presentation forms and supplementary letters", async () => {
  const before = {
    name: "lookup",
    outputSchema: {
      type: "object",
      properties: { "old\ufe8d": {}, "1\u{1e900}": {}, "\u{1e900}1": {} },
      required: ["1\u{1e900}"],
    },
  };
  const after = {
    name: "lookup",
    outputSchema: {
      type: "object",
      properties: {
        id: {},
        "id\u00e9\u0627": {},
        "1\u{1e900}": {},
        "\u{1e900}1": { type: "string" },
      },
      required: ["id", "\u{1e900}1"],
    },
  };
  assert.deepEqual(
    renderedRows(await compare(before, after, ["outputSchema"])),
    [
      'Added: "id", "id\\u00e9\\u0627".',
      'Added required: "id".',
      'Removed: "old\\ufe8d".',
      'Now required: "\\ud83a\\udd001".',
      'Now optional: "1\\ud83a\\udd00".',
      'Changed definition: "\\ud83a\\udd001".',
    ],
  );
});

test("keeps canonically equivalent required keys distinct", async () => {
  const properties = { "caf\u00e9": {}, "cafe\u0301": {} };
  const added = 'Added: "cafe\\u0301", "caf\u00e9".';
  assert.deepEqual(await addedInputRows(properties, ["caf\u00e9"]), [
    added,
    'Added required: "caf\u00e9".',
  ]);
  assert.deepEqual(await addedInputRows(properties, ["cafe\u0301"]), [
    added,
    'Added required: "cafe\\u0301".',
  ]);
});

test("distinguishes required keys after HTML collapses repeated spaces", async () => {
  const properties = { "user id": {}, "user  id": {} };
  const added = 'Added: "user\\u0020\\u0020id", "user id".';
  assert.deepEqual(
    [
      await addedInputRows(properties, ["user id"]),
      await addedInputRows(properties, ["user  id"]),
    ],
    [
      [added, 'Added required: "user id".'],
      [added, 'Added required: "user\\u0020\\u0020id".'],
    ],
  );
});

test("shows invisible controls, whitespace and variation selectors in output changes", async () => {
  const before = {
    name: "lookup",
    outputSchema: {
      type: "object",
      properties: {
        "old\u0085\ufff9": {},
        "user\u00a0id": {},
        "flag\u202e": {},
      },
      required: ["flag\u202e"],
    },
  };
  const after = {
    name: "lookup",
    outputSchema: {
      type: "object",
      properties: {
        "tag\u{e0100}": {},
        "user\u00a0id": { type: "string" },
        "flag\u202e": {},
      },
      required: ["tag\u{e0100}", "user\u00a0id"],
    },
  };
  assert.deepEqual(
    renderedRows(await compare(before, after, ["outputSchema"])),
    [
      'Added: "tag\\udb40\\udd00".',
      'Added required: "tag\\udb40\\udd00".',
      'Removed: "old\\u0085\\ufff9".',
      'Now required: "user\\u00a0id".',
      'Now optional: "flag\\u202e".',
      'Changed definition: "user\\u00a0id".',
    ],
  );
});

test("keeps space runs distinct from literal escapes in other output change rows", async () => {
  const before = {
    name: "lookup",
    outputSchema: {
      type: "object",
      properties: {
        "  ": {},
        "\\u0020\\u0020": {},
        "a   b  c": {},
        "old  id": {},
      },
      required: ["old  id"],
    },
  };
  const after = {
    name: "lookup",
    outputSchema: {
      type: "object",
      properties: { "a   b  c": { type: "string" }, "old  id": {} },
      required: ["a   b  c"],
    },
  };
  const section = await compare(before, after, ["outputSchema"]);
  assert.deepEqual(renderedRows(section), [
    'Removed: "\\u0020\\u0020", "\\\\u0020\\\\u0020".',
    'Now required: "a\\u0020\\u0020\\u0020b\\u0020\\u0020c".',
    'Now optional: "old\\u0020\\u0020id".',
    'Changed definition: "a\\u0020\\u0020\\u0020b\\u0020\\u0020c".',
  ]);
});

test("escapes quotes in added output keys even without a comma", async () => {
  const before = { name: "lookup", outputSchema: { type: "object" } };
  const after = {
    name: "lookup",
    outputSchema: {
      type: "object",
      properties: { id: {}, 'say "hi"': {} },
      required: ['say "hi"'],
    },
  };
  assert.deepEqual(listItems(await compare(before, after, ["outputSchema"])), [
    'Added: "id", "say \\"hi\\"".',
    'Added required: "say \\"hi\\"".',
  ]);
});

test("preserves whitespace and escapes in optional additions", async () => {
  const before = { name: "lookup", inputSchema: { type: "object" } };
  for (const key of [
    " id",
    "id ",
    "line\nbreak",
    "line\\nbreak",
    "user's id",
  ]) {
    const after = {
      name: "lookup",
      inputSchema: { type: "object", properties: { [key]: {} } },
    };
    assert.deepEqual(listItems(await compare(before, after)), [
      `Added: ${JSON.stringify(key)}.`,
    ]);
  }
});

test("preserves key boundaries in removal, requirement and definition rows", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { "old, key": {}, "city, state": {}, "": {} },
      required: [""],
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { "city, state": { type: "string" }, "": {} },
      required: ["city, state"],
    },
  };
  assert.deepEqual(listItems(await compare(before, after)), [
    'Removed: "old, key".',
    'Now required: "city, state".',
    'Now optional: "".',
    'Changed definition: "city, state".',
  ]);
});

test("separates newly added required inputs from existing optional inputs becoming required", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        existing_optional: { type: "string" },
        existing_required: { type: "string" },
        dropped_required: { type: "string" },
        dropped_optional: { type: "integer" },
      },
      required: ["existing_required", "dropped_required"],
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        existing_optional: { type: "string" },
        existing_required: { type: "string" },
        new_required: { type: "string" },
        new_optional: { type: "boolean" },
      },
      required: ["existing_optional", "new_required"],
    },
  };

  const section = await compare(before, after);
  assert.deepEqual(listItems(section), [
    "Added: new_optional, new_required.",
    "Added required: new_required.",
    "Removed: dropped_optional, dropped_required.",
    "Now required: existing_optional.",
    "Now optional: existing_required.",
  ]);
});

test("sorts added and added required names regardless of property or required order", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { keep: { type: "string" } },
    },
  };
  const afterA = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        zeta: { type: "string" },
        alpha: { type: "string" },
        middle: { type: "string" },
        keep: { type: "string" },
      },
      required: ["zeta", "alpha"],
    },
  };
  const afterB = {
    name: "lookup",
    inputSchema: {
      required: ["alpha", "zeta"],
      properties: {
        keep: { type: "string" },
        middle: { type: "string" },
        alpha: { type: "string" },
        zeta: { type: "string" },
      },
      type: "object",
    },
  };

  const itemsA = listItems(await compare(before, afterA));
  const itemsB = listItems(await compare(before, afterB));
  assert.deepEqual(itemsA, [
    "Added: alpha, middle, zeta.",
    "Added required: alpha, zeta.",
  ]);
  assert.deepEqual(itemsB, itemsA);
});

test("falls back when snapshots cannot be verified or use an unsupported shape", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, token: { type: "string" } },
      required: ["token"],
    },
  };
  const previousVersion = await toolFingerprint(before);
  const currentVersion = await toolFingerprint(after);
  const tampered = {
    ...after,
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, other: { type: "string" } },
      required: ["other"],
    },
  };

  const mismatchBefore = await toolSchemaComparisonSection(
    makeNotice(previousVersion, currentVersion),
    tampered,
    after,
  );
  const mismatchAfter = await toolSchemaComparisonSection(
    makeNotice(previousVersion, currentVersion),
    before,
    tampered,
  );
  assert.match(plainText(mismatchBefore), /Changed fields: inputSchema/);
  assert.match(plainText(mismatchAfter), /Changed fields: inputSchema/);
  assert.doesNotMatch(plainText(mismatchBefore), /Added required:/);
  assert.doesNotMatch(plainText(mismatchAfter), /Added required:/);

  const unsupportedBefore = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      additionalProperties: false,
    },
  };
  const unsupportedAfter = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, token: { type: "string" } },
      required: ["token"],
      additionalProperties: false,
    },
  };
  const unsupportedText = plainText(
    await compare(unsupportedBefore, unsupportedAfter),
  );
  assert.match(unsupportedText, /Changed fields: inputSchema/);
  assert.doesNotMatch(unsupportedText, /Added required:/);
});

test("omits Added required when only optional fields are added", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, tag: { type: "string" } },
      required: ["id"],
    },
  };

  const section = await compare(before, after);
  assert.deepEqual(listItems(section), ["Added: tag."]);
});
