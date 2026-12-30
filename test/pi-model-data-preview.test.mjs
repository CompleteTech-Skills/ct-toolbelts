import assert from "node:assert/strict";
import test from "node:test";
import {
  createModelDataPreview,
  modelDataPreviewView,
} from "../packages/adapters/pi/src/model-data-preview.ts";

function model(overrides = {}) {
  return {
    receiver: { id: "jev", name: "Jev", host: "models.example.test" },
    on: true,
    allowPrivate: false,
    hosted: true,
    example: {
      job: "Find a sample helper for sorting notes.",
      options: [
        {
          kind: "skill",
          name: "sample-sort",
          description: "Sorts sample notes.",
        },
        {
          kind: "tool",
          name: "sample-search",
          description: "Searches sample entries.",
        },
      ],
    },
    usage: null,
    ...overrides,
  };
}

test("off model preview says no data leaves and shows receiver and every sample", () => {
  const view = modelDataPreviewView(model({ on: false }));
  const text = JSON.stringify(view);
  assert.match(text, /Jev/);
  assert.match(text, /models\.example\.test/);
  assert.match(text, /Off/);
  assert.match(text, /no data leaves this computer/);
  assert.match(text, /Find a sample helper for sorting notes\./);
  assert.match(text, /sample-sort/);
  assert.match(text, /sample-search/);
  assert.match(text, /Private skills and belts are not included/);
});

test("hosted public-only and private-inclusive examples have distinct visible states", () => {
  assert.match(
    JSON.stringify(modelDataPreviewView(model())),
    /Private skills and belts are not included/,
  );
  assert.match(
    JSON.stringify(modelDataPreviewView(model({ allowPrivate: true }))),
    /Private skills and belts are included/,
  );
  assert.match(
    JSON.stringify(modelDataPreviewView(model())),
    /leave this computer/,
  );
});

test("empty options have a clear empty state", () => {
  const view = modelDataPreviewView(
    model({ example: { job: "Sample job.", options: [] } }),
  );
  assert.equal(view.rows.length, 1);
  assert.match(view.rows[0].text, /Sample job/);
  assert.match(JSON.stringify(view), /No sample options/);
});

test("keyboard details return to summary and receiver refresh clears obsolete detail", () => {
  const screen = createModelDataPreview(model());
  screen.handleInput("\t");
  screen.handleInput("\t");
  screen.handleInput("\r");
  assert.match(screen.render(100).join("\n"), /Find a sample helper/);

  screen.refresh(
    model({
      receiver: { id: "local", name: "Local model", host: "this computer" },
      hosted: false,
      example: {
        job: "New sample job.",
        options: [{ kind: "belt", name: "sample-belt" }],
      },
    }),
  );
  const refreshed = screen.render(100).join("\n");
  assert.match(refreshed, /Local model/);
  assert.match(refreshed, /New sample job/);
  assert.doesNotMatch(refreshed, /Find a sample helper/);
  assert.doesNotMatch(refreshed, /models\.example\.test/);

  screen.handleInput("\t");
  screen.handleInput("\t");
  screen.handleInput("\r");
  const detail = screen.render(100).join("\n");
  assert.match(detail, /New sample job/);
  assert.match(detail, /Return to summary/);

  screen.handleInput("\r");
  screen.handleInput("\x1b[Z");
  screen.handleInput("\x1b[B");
  screen.handleInput("\x1b[B");
  screen.handleInput("\t");
  screen.handleInput("\r");
  const optionDetail = screen.render(100).join("\n");
  assert.match(optionDetail, /sample-belt/);
  assert.match(optionDetail, /Return to summary/);
});
