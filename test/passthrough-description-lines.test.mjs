import test from "node:test";
import assert from "node:assert/strict";
import { createPassThrough } from "../packages/server/src/pass-through.ts";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";

test("loaded tool summaries keep descriptions on one line and preserve definitions", async () => {
  const schema = {
    type: "object",
    properties: {
      message: {
        type: "string",
        description: "Nested\tparameter\r\ndescription",
      },
    },
  };
  const definitions = {
    alpha: [
      {
        name: "shared",
        description: "  Café\ttools\r\nwith  two paragraphs.\n第二行  ",
        inputSchema: schema,
      },
      { name: "absent", inputSchema: { type: "object" } },
      { name: "blank", description: " \t\r\n ", inputSchema: {} },
    ],
    beta: [
      {
        name: "shared",
        description: "Beta\nserver description",
        inputSchema: {
          type: "object",
          properties: { id: { type: "integer" } },
        },
      },
    ],
  };
  const reviewed = [];
  const pass = createPassThrough({
    connect: async (server) => ({
      listTools: async () => definitions[server],
      callTool: async () => ({ content: [] }),
      onToolsChanged() {},
    }),
    review: async (server, definition, fingerprint) => {
      reviewed.push({ server, definition, fingerprint });
      return server === "beta" ? "warn" : "load";
    },
    approve: async () => true,
  });

  const alpha = await pass.load("alpha", [
    ...(await Promise.all(
      definitions.alpha.map(async (definition) => ({
        name: definition.name,
        fingerprint: await toolFingerprint(definition),
      })),
    )),
  ]);
  const beta = await pass.load("beta", [
    {
      name: "shared",
      fingerprint: await toolFingerprint(definitions.beta[0]),
    },
  ]);

  assert.deepEqual(
    alpha.items.map(({ name, shown }) => [name, shown]),
    [
      [
        "alpha/shared",
        `shared input schema: ${JSON.stringify(schema)}\nDescription: Café tools with two paragraphs. 第二行`,
      ],
      ["alpha/absent", 'absent input schema: {"type":"object"}'],
      ["alpha/blank", "blank input schema: {}"],
    ],
  );
  assert.equal(
    beta.items[0].shown,
    `Warning: shared input schema: ${JSON.stringify(definitions.beta[0].inputSchema)}\nDescription: Beta server description`,
  );
  assert.equal(reviewed.length, 4);
  for (const { server, definition, fingerprint } of reviewed) {
    const original = definitions[server].find((item) => item === definition);
    assert.ok(original, "review receives the original definition object");
    assert.equal(fingerprint, await toolFingerprint(original));
  }
  assert.equal(
    definitions.alpha[0].description,
    "  Café\ttools\r\nwith  two paragraphs.\n第二行  ",
  );
  assert.equal(
    definitions.alpha[0].inputSchema.properties.message.description,
    "Nested\tparameter\r\ndescription",
  );
});
