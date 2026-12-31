import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import {
  compareNestedInputChanges,
  formatInputPath,
  nestedInputChangesSection,
} from "../packages/picker/src/notice-nested-input-changes.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function notice(
  previousVersion,
  currentVersion,
  { changedFields = ["inputSchema"], changesUrl = null, server = "alpha" } = {},
) {
  return {
    kind: "tool",
    name: "lookup",
    server,
    previousVersion,
    currentVersion,
    changesUrl,
    changedFields,
    text: "lookup changed.",
  };
}

function plainText(node) {
  if (typeof node === "string") return node;
  return node.children.map(plainText).join(" ");
}

async function makeNotice(before, after, options) {
  const previousVersion = await toolFingerprint(before);
  const currentVersion = await toolFingerprint(after);
  return notice(previousVersion, currentVersion, options);
}

test("explains nested added, removed, newly required, and changed leaf inputs", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        filter: {
          type: "object",
          properties: {
            query: { type: "string" },
            legacy: { type: "boolean" },
            limit: { type: "integer" },
          },
        },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        filter: {
          type: "object",
          properties: {
            query: { type: "string" },
            cursor: { type: "string" },
            limit: { type: "integer", minimum: 1 },
          },
          required: ["query"],
        },
      },
    },
  };
  const itemNotice = await makeNotice(before, after);
  const result = await compareNestedInputChanges(itemNotice, before, after);
  assert.equal(result.status, "detailed");
  assert.deepEqual(result.added, ["/filter/cursor"]);
  assert.deepEqual(result.removed, ["/filter/legacy"]);
  assert.deepEqual(result.becameRequired, ["/filter/query"]);
  assert.deepEqual(result.becameOptional, []);
  assert.deepEqual(result.changedDefinitions, ["/filter/limit"]);
  assert.deepEqual(result.unsupportedPaths, []);

  const section = await nestedInputChangesSection(itemNotice, before, after);
  const text = plainText(section);
  assert.match(text, /Added: \/filter\/cursor\./);
  assert.match(text, /Removed: \/filter\/legacy\./);
  assert.match(text, /Now required: \/filter\/query\./);
  assert.match(text, /Changed definition: \/filter\/limit\./);
  assert.doesNotMatch(text, /server behavior|behaves|compatible/i);
});

test("distinguishes repeated child names under different parents", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        source: {
          type: "object",
          properties: { id: { type: "string" } },
        },
        target: {
          type: "object",
          properties: { id: { type: "string" } },
        },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        source: {
          type: "object",
          properties: { id: { type: "string" }, tag: { type: "string" } },
        },
        target: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
      },
    },
  };
  const itemNotice = await makeNotice(before, after);
  const result = await compareNestedInputChanges(itemNotice, before, after);
  assert.equal(result.status, "detailed");
  assert.deepEqual(result.added, ["/source/tag"]);
  assert.deepEqual(result.becameRequired, ["/target/id"]);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.changedDefinitions, []);
});

test("keeps literal dots, slashes, and tildes unambiguous in paths", async () => {
  assert.equal(formatInputPath(["a.b", "c"]), "/a.b/c");
  assert.equal(formatInputPath(["a", "b.c"]), "/a/b.c");
  assert.equal(formatInputPath(["a/b"]), "/a~1b");
  assert.equal(formatInputPath(["a~b"]), "/a~0b");
  assert.equal(formatInputPath(["a~1b"]), "/a~01b");

  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        "a.b": { type: "object", properties: { c: { type: "string" } } },
        a: { type: "object", properties: { "b.c": { type: "string" } } },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        "a.b": { type: "object", properties: { c: { type: "number" } } },
        a: {
          type: "object",
          properties: { "b.c": { type: "string" } },
          required: ["b.c"],
        },
      },
    },
  };
  const itemNotice = await makeNotice(before, after);
  const result = await compareNestedInputChanges(itemNotice, before, after);
  assert.equal(result.status, "detailed");
  assert.deepEqual(result.changedDefinitions, ["/a.b/c"]);
  assert.deepEqual(result.becameRequired, ["/a/b.c"]);
  assert.notEqual(result.changedDefinitions[0], result.becameRequired[0]);
});

test("keeps escaped control characters distinct from literal escape text", async () => {
  const newlineName = "a\nb";
  const literalEscapeName = String.raw`a\u000ab`;
  const newlinePath = String.raw`/a\u000ab`;
  const literalEscapePath = String.raw`/a\\u000ab`;

  assert.equal(formatInputPath([newlineName]), newlinePath);
  assert.equal(formatInputPath([literalEscapeName]), literalEscapePath);
  assert.notEqual(newlinePath, literalEscapePath);

  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        [newlineName]: { type: "string" },
        [literalEscapeName]: { type: "string" },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        [newlineName]: { type: "number" },
        [literalEscapeName]: { type: "number" },
      },
    },
  };
  const itemNotice = await makeNotice(before, after);
  const result = await compareNestedInputChanges(itemNotice, before, after);

  assert.equal(result.status, "detailed");
  assert.deepEqual(result.changedDefinitions, [literalEscapePath, newlinePath]);
});

test("reports required-only edits without marking the property definition changed", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        options: {
          type: "object",
          properties: {
            mode: { type: "string" },
            strict: { type: "boolean" },
          },
          required: ["strict"],
        },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        options: {
          type: "object",
          properties: {
            mode: { type: "string" },
            strict: { type: "boolean" },
          },
          required: ["mode"],
        },
      },
    },
  };
  const itemNotice = await makeNotice(before, after);
  const result = await compareNestedInputChanges(itemNotice, before, after);
  assert.equal(result.status, "detailed");
  assert.deepEqual(result.becameRequired, ["/options/mode"]);
  assert.deepEqual(result.becameOptional, ["/options/strict"]);
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.changedDefinitions, []);
});

test("ignores reordered properties and reordered required lists", async () => {
  const before = {
    name: "lookup",
    description: "v1",
    inputSchema: {
      type: "object",
      properties: {
        first: { type: "string" },
        second: {
          type: "object",
          properties: { z: { type: "number" }, a: { type: "string" } },
          required: ["z", "a"],
        },
      },
      required: ["first", "second"],
    },
  };
  const after = {
    name: "lookup",
    description: "v2",
    inputSchema: {
      required: ["second", "first"],
      properties: {
        second: {
          required: ["a", "z"],
          properties: { a: { type: "string" }, z: { type: "number" } },
          type: "object",
        },
        first: { type: "string" },
      },
      type: "object",
    },
  };
  const itemNotice = await makeNotice(before, after, {
    changedFields: ["description"],
  });
  const result = await compareNestedInputChanges(itemNotice, before, after);
  assert.equal(result.status, "fallback");
  assert.match(
    plainText(await nestedInputChangesSection(itemNotice, before, after)),
    /Changed fields: description\./,
  );
});

test("skips unchanged sibling branches even if they use unsupported keywords", async () => {
  const unchangedComplex = {
    type: "object",
    properties: { x: { type: "string" } },
    additionalProperties: false,
  };
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        untouched: unchangedComplex,
        edited: { type: "object", properties: { name: { type: "string" } } },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        untouched: {
          additionalProperties: false,
          properties: { x: { type: "string" } },
          type: "object",
        },
        edited: {
          type: "object",
          properties: {
            name: { type: "string" },
            email: { type: "string" },
          },
        },
      },
    },
  };
  const itemNotice = await makeNotice(before, after);
  const result = await compareNestedInputChanges(itemNotice, before, after);
  assert.equal(result.status, "detailed");
  assert.deepEqual(result.added, ["/edited/email"]);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.unsupportedPaths, []);
  assert.doesNotMatch(
    plainText(await nestedInputChangesSection(itemNotice, before, after)),
    /untouched/,
  );
});

test("falls back when definitions are missing or fail version binding", async () => {
  const before = {
    name: "lookup",
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
  };
  const after = {
    name: "lookup",
    inputSchema: { type: "object", properties: { id: { type: "number" } } },
  };
  const changesUrl = "https://github.com/example-org/tools/compare/v1...v2";
  const itemNotice = await makeNotice(before, after, { changesUrl });

  const missingAfter = await compareNestedInputChanges(itemNotice, before);
  assert.equal(missingAfter.status, "fallback");
  assert.equal(missingAfter.previousVersion, itemNotice.previousVersion);
  assert.equal(missingAfter.currentVersion, itemNotice.currentVersion);
  assert.equal(missingAfter.changesUrl, changesUrl);

  const missingBefore = await compareNestedInputChanges(
    itemNotice,
    null,
    after,
  );
  assert.equal(missingBefore.status, "fallback");

  const wrongAfter = {
    name: "lookup",
    inputSchema: { type: "object", properties: { other: { type: "boolean" } } },
  };
  const mismatched = await compareNestedInputChanges(
    itemNotice,
    before,
    wrongAfter,
  );
  assert.equal(mismatched.status, "fallback");

  const wrongName = await compareNestedInputChanges(
    itemNotice,
    { ...before, name: "other" },
    after,
  );
  assert.equal(wrongName.status, "fallback");

  const section = await nestedInputChangesSection(itemNotice, before);
  const html = renderNodes([section]);
  assert.ok(html.includes(itemNotice.previousVersion));
  assert.ok(html.includes(itemNotice.currentVersion));
  assert.ok(html.includes(`href="${changesUrl}"`));
  assert.match(html, /Changed fields: inputSchema\./);
});

test("falls back for unsupported root schema and marks changed unsupported nested objects", async () => {
  const rootBefore = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      allOf: [],
    },
  };
  const rootAfter = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { type: "number" } },
      allOf: [],
    },
  };
  const rootNotice = await makeNotice(rootBefore, rootAfter);
  const rootResult = await compareNestedInputChanges(
    rootNotice,
    rootBefore,
    rootAfter,
  );
  assert.equal(rootResult.status, "fallback");

  const nestedBefore = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        supported: { type: "object", properties: { a: { type: "string" } } },
        dynamic: {
          type: "object",
          properties: { b: { type: "string" } },
          additionalProperties: true,
        },
      },
    },
  };
  const nestedAfter = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        supported: {
          type: "object",
          properties: { a: { type: "string" }, c: { type: "boolean" } },
        },
        dynamic: {
          type: "object",
          properties: { b: { type: "number" } },
          additionalProperties: false,
        },
      },
    },
  };
  const nestedNotice = await makeNotice(nestedBefore, nestedAfter);
  const nestedResult = await compareNestedInputChanges(
    nestedNotice,
    nestedBefore,
    nestedAfter,
  );
  assert.equal(nestedResult.status, "detailed");
  assert.deepEqual(nestedResult.added, ["/supported/c"]);
  assert.deepEqual(nestedResult.unsupportedPaths, ["/dynamic"]);

  const text = plainText(
    await nestedInputChangesSection(nestedNotice, nestedBefore, nestedAfter),
  );
  assert.match(text, /Added: \/supported\/c\./);
  assert.match(
    text,
    /Changed definition \(unsupported nested schema\): \/dynamic\./,
  );
});

test("preserves both versions and comparison link in detailed output and rejects invalid notices", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        meta: { type: "object", properties: { region: { type: "string" } } },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        meta: {
          type: "object",
          properties: {
            region: { type: "string" },
            zone: { type: "string" },
          },
        },
      },
    },
  };
  const changesUrl = "https://github.com/example-org/tools/compare/abc...def";
  const itemNotice = await makeNotice(before, after, { changesUrl });
  const section = await nestedInputChangesSection(itemNotice, before, after);
  const html = renderNodes([section]);

  assert.match(html, /tool: lookup on server alpha/);
  assert.ok(html.includes(itemNotice.previousVersion));
  assert.ok(html.includes(itemNotice.currentVersion));
  assert.ok(html.includes(`href="${changesUrl}"`));
  assert.ok(html.includes('rel="noopener noreferrer"'));
  assert.match(html, /Added: \/meta\/zone\./);

  const skillNotice = {
    ...itemNotice,
    kind: "skill",
    server: null,
  };
  assert.equal(
    await compareNestedInputChanges(skillNotice, before, after),
    null,
  );
  assert.equal(
    await nestedInputChangesSection(skillNotice, before, after),
    null,
  );
});
