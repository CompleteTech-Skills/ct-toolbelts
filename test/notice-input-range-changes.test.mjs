import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { toolInputRangeChangesSection } from "../packages/picker/src/notice-input-range-changes.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeNotice(
  previousVersion,
  currentVersion,
  {
    changedFields = ["inputSchema"],
    changesUrl = null,
    text = "lookup on server alpha changed.",
    name = "lookup",
    kind = "tool",
  } = {},
) {
  return {
    kind,
    name,
    server: "alpha",
    previousVersion,
    currentVersion,
    changesUrl,
    changedFields,
    text,
  };
}

function plainText(node) {
  if (node === null) return "";
  if (typeof node === "string") return node;
  return node.children.map(plainText).join(" ");
}

async function compare(before, after, options = {}) {
  const previousVersion = await toolFingerprint(before);
  const currentVersion = await toolFingerprint(after);
  return toolInputRangeChangesSection(
    makeNotice(previousVersion, currentVersion, options),
    before,
    after,
  );
}

test("reports zero bounds accurately for addition, change, and removal", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        offset: { type: "integer", minimum: 0 },
        delta: { type: "number", maximum: 10 },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        offset: { type: "integer", exclusiveMinimum: 0 },
        delta: { type: "number", maximum: 0 },
      },
    },
  };
  const text = plainText(await compare(before, after));
  assert.match(text, /delta: maximum 10 \(inclusive\) -> 0 \(inclusive\)/);
  assert.match(text, /offset: minimum 0 \(inclusive\) -> 0 \(exclusive\)/);
  assert.doesNotMatch(text, /compatible|safer|breaking|runtime/i);
});

test("treats zero and negative zero as unchanged bounds", async () => {
  const before = {
    name: "lookup",
    description: "before",
    inputSchema: {
      type: "object",
      properties: {
        bias: { type: "number", minimum: 0, maximum: 5 },
      },
    },
  };
  const after = {
    name: "lookup",
    description: "after",
    inputSchema: {
      type: "object",
      properties: {
        bias: { type: "number", minimum: -0, maximum: 5 },
      },
    },
  };
  const text = "Full warning for unchanged zero.";
  const section = await compare(before, after, { text });
  assert.equal(plainText(section), text);
});

test("handles negative lower and upper bounds including fractional values", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        temp: { type: "number", minimum: -10.5, maximum: -1 },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        temp: { type: "number", minimum: -20, maximum: 0 },
      },
    },
  };
  const text = plainText(await compare(before, after));
  assert.match(
    text,
    /temp: minimum -10\.5 \(inclusive\) -> -20 \(inclusive\); maximum -1 \(inclusive\) -> 0 \(inclusive\)/,
  );
});

test("shows simultaneous lower and upper changes and removed bounds", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 100 },
        score: { type: "number", exclusiveMinimum: -1, exclusiveMaximum: 1 },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 0, exclusiveMaximum: 50 },
        score: { type: "number" },
      },
    },
  };
  const text = plainText(await compare(before, after));
  assert.match(
    text,
    /limit: minimum 1 \(inclusive\) -> 0 \(inclusive\); maximum 100 \(inclusive\) -> 50 \(exclusive\)/,
  );
  assert.match(
    text,
    /score: minimum -1 \(exclusive\) -> none; maximum 1 \(exclusive\) -> none/,
  );
});

test("supports draft-04 boolean exclusiveMinimum and exclusiveMaximum", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        ratio: {
          type: "number",
          minimum: 0,
          exclusiveMinimum: false,
          maximum: 1,
          exclusiveMaximum: true,
        },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        ratio: {
          type: "number",
          minimum: 0,
          exclusiveMinimum: true,
          maximum: 1,
          exclusiveMaximum: false,
        },
      },
    },
  };
  const text = plainText(await compare(before, after));
  assert.match(
    text,
    /ratio: minimum 0 \(inclusive\) -> 0 \(exclusive\); maximum 1 \(exclusive\) -> 1 \(inclusive\)/,
  );
});

test("produces identical sorted output when properties are reordered", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        z_count: { type: "integer", minimum: 1 },
        a_limit: { type: "integer", maximum: 10 },
        unchanged: { type: "integer", minimum: 2, maximum: 5 },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        unchanged: { maximum: 5, type: "integer", minimum: 2 },
        a_limit: { type: "integer", maximum: 20 },
        z_count: { type: "integer", minimum: 2 },
      },
    },
  };
  const text = plainText(await compare(before, after));
  const aIndex = text.indexOf("a_limit:");
  const zIndex = text.indexOf("z_count:");
  assert.ok(aIndex >= 0 && zIndex > aIndex);
  assert.doesNotMatch(text, /unchanged:/);
});

test("preserves full warning when all numeric bounds are unchanged", async () => {
  const before = {
    name: "lookup",
    description: "before",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 10 },
      },
    },
  };
  const after = {
    name: "lookup",
    description: "after",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 10 },
      },
    },
  };
  const warning = "lookup on server alpha changed from old to new.";
  const section = await compare(before, after, {
    text: warning,
    changedFields: ["description"],
  });
  assert.equal(plainText(section), warning);
});

test("preserves full warning when evidence is incomplete or mismatched", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "integer", minimum: 1 } },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "integer", minimum: 2 } },
    },
  };
  const wrongAfter = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "integer", minimum: 99 } },
    },
  };
  const previousVersion = await toolFingerprint(before);
  const currentVersion = await toolFingerprint(after);
  const warning = "Full warning preserved for bad evidence.";
  const notice = makeNotice(previousVersion, currentVersion, { text: warning });

  assert.equal(
    plainText(await toolInputRangeChangesSection(notice, before, wrongAfter)),
    warning,
  );
  assert.equal(
    plainText(await toolInputRangeChangesSection(notice, wrongAfter, after)),
    warning,
  );
  assert.equal(
    plainText(await toolInputRangeChangesSection(notice, before, null)),
    warning,
  );
  assert.equal(
    plainText(
      await toolInputRangeChangesSection(
        makeNotice(previousVersion, currentVersion, {
          text: warning,
          name: "other",
        }),
        before,
        after,
      ),
    ),
    warning,
  );
  assert.equal(
    await toolInputRangeChangesSection(
      makeNotice(previousVersion, previousVersion, { text: warning }),
      before,
      before,
    ),
    null,
  );
  assert.equal(
    await toolInputRangeChangesSection(
      makeNotice(previousVersion, currentVersion, {
        text: warning,
        kind: "skill",
      }),
      before,
      after,
    ),
    null,
  );
});

test("preserves full warning for unsupported top-level or property composition", async () => {
  const warning = "Full warning preserved for unsupported composition.";
  for (const keyword of ["allOf", "anyOf", "oneOf", "not", "$ref", "if"]) {
    const topBefore = {
      name: "lookup",
      inputSchema: {
        type: "object",
        properties: { limit: { type: "integer", minimum: 1 } },
        [keyword]: keyword === "$ref" ? "#/defs/base" : [],
      },
    };
    const topAfter = {
      name: "lookup",
      inputSchema: {
        type: "object",
        properties: { limit: { type: "integer", minimum: 2 } },
      },
    };
    assert.equal(
      plainText(await compare(topBefore, topAfter, { text: warning })),
      warning,
    );

    const propBefore = {
      name: "lookup",
      inputSchema: {
        type: "object",
        properties: {
          limit: { type: "integer", minimum: 1 },
          extra: {
            type: "integer",
            [keyword]: keyword === "$ref" ? "#/defs/extra" : [],
          },
        },
      },
    };
    const propAfter = {
      name: "lookup",
      inputSchema: {
        type: "object",
        properties: {
          limit: { type: "integer", minimum: 2 },
          extra: { type: "integer" },
        },
      },
    };
    assert.equal(
      plainText(await compare(propBefore, propAfter, { text: warning })),
      warning,
    );
  }
});

test("preserves valid HTTPS notice link and ignores unsafe link schemes", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "integer", minimum: 1 } },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "integer", minimum: 5 } },
    },
  };
  const url = "https://example.com/changes/1...2";
  const linked = await compare(before, after, { changesUrl: url });
  const html = renderNodes([linked]);
  assert.match(html, /href="https:\/\/example\.com\/changes\/1\.\.\.2"/);
  assert.match(html, /limit: minimum 1 \(inclusive\) -&gt; 5 \(inclusive\)/);

  const unsafe = await compare(before, after, {
    changesUrl: "http://example.com/insecure",
  });
  const unsafeHtml = renderNodes([unsafe]);
  assert.doesNotMatch(unsafeHtml, /href=/);
});

test("skips non-numeric and mismatched numeric types without mutating inputs", async () => {
  const before = Object.freeze({
    name: "lookup",
    inputSchema: Object.freeze({
      type: "object",
      properties: Object.freeze({
        count: Object.freeze({ type: "integer", minimum: 1 }),
        label: Object.freeze({ type: "string", minLength: 1 }),
        value: Object.freeze({ type: "integer", maximum: 10 }),
      }),
    }),
  });
  const after = Object.freeze({
    name: "lookup",
    inputSchema: Object.freeze({
      type: "object",
      properties: Object.freeze({
        count: Object.freeze({ type: "integer", minimum: 2 }),
        label: Object.freeze({ type: "string", minLength: 3 }),
        value: Object.freeze({ type: "number", maximum: 20 }),
      }),
    }),
  });
  const text = plainText(await compare(before, after));
  assert.match(text, /count: minimum 1 \(inclusive\) -> 2 \(inclusive\)/);
  assert.doesNotMatch(text, /label:/);
  assert.doesNotMatch(text, /value:/);
});
