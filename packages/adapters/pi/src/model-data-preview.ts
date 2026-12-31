import type { ModelScreen } from "../../../picker/src/decision-model-view.ts";
import {
  createScreen,
  type ScreenAction,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export type ModelDataPreview = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(model: ModelScreen): void;
};

const INSPECT_ACTION = "inspect-example";
const RETURN_ACTION = "return-to-summary";
const JOB_ROW = "sample-job";
const OPTION_ROW_PREFIX = "sample-option:";

type Detail = { kind: "job" } | { kind: "option"; index: number };

function summaryNotices(model: ModelScreen): string[] {
  const notices = [
    `Decision model: ${model.on ? "On" : "Off"}`,
    `Receiver: ${model.receiver.name} (${model.receiver.host})`,
    model.hosted
      ? model.on
        ? "The job description and short list leave this computer for the hosted receiver."
        : "The hosted receiver is remote, but the model is off and no data leaves this computer."
      : "The model runs on this computer; model data does not leave this computer.",
    model.allowPrivate
      ? model.on
        ? "Private skills and belts are included."
        : "Private skills and belts would be included if the model is turned on."
      : "Private skills and belts are not included.",
  ];
  if (model.on) {
    notices.push(
      "You can turn off the decision model from its settings screen. Changing private inclusion requires turning it off and on again.",
    );
  } else {
    notices.push(
      "File contents, keys and the conversation are never included.",
    );
  }
  return notices;
}

function summaryView(model: ModelScreen): ScreenView {
  const rows: ScreenRow[] = [
    { id: JOB_ROW, text: `Sample job: ${model.example.job}`, selected: false },
    ...model.example.options.map((option, index) => ({
      id: `${OPTION_ROW_PREFIX}${index}`,
      text: `Sample ${option.kind}: ${option.name}`,
      detail: option.description,
      selected: false,
    })),
  ];
  const actions: ScreenAction[] =
    rows.length > 0
      ? [
          {
            id: INSPECT_ACTION,
            label: "Inspect selected example",
            enabled: true,
            confirm: false,
          },
        ]
      : [];
  const notices = summaryNotices(model);
  if (model.example.options.length === 0) notices.push("No sample options.");
  return { title: "Model data preview", query: "", notices, rows, actions };
}

function detailView(model: ModelScreen, detail: Detail): ScreenView {
  const notices = summaryNotices(model);
  if (detail.kind === "job") {
    notices.push("Sample job", model.example.job);
  } else {
    const option = model.example.options[detail.index];
    if (option === undefined) return summaryView(model);
    notices.push(
      `Sample ${option.kind}`,
      option.name,
      option.description ?? "No description supplied.",
    );
  }
  return {
    title: "Model data example",
    query: "",
    notices,
    rows: [],
    actions: [
      {
        id: RETURN_ACTION,
        label: "Return to summary",
        enabled: true,
        confirm: false,
      },
    ],
  };
}

export function modelDataPreviewView(model: ModelScreen): ScreenView {
  return summaryView(model);
}

export function createModelDataPreview(
  initialModel: ModelScreen,
): ModelDataPreview {
  let currentModel = initialModel;
  let detail: Detail | null = null;
  let screen = createScreen(summaryView(currentModel), onEvent);

  function onEvent(event: ScreenEvent): void {
    if (event.type === "close") return;
    if (event.type !== "action") return;
    if (detail !== null && event.actionId === RETURN_ACTION) {
      detail = null;
      screen.update(summaryView(currentModel));
      return;
    }
    if (
      detail === null &&
      event.actionId === INSPECT_ACTION &&
      event.rowId !== null
    ) {
      if (event.rowId === JOB_ROW) {
        detail = { kind: "job" };
      } else if (event.rowId.startsWith(OPTION_ROW_PREFIX)) {
        const index = Number(event.rowId.slice(OPTION_ROW_PREFIX.length));
        if (
          Number.isInteger(index) &&
          index >= 0 &&
          index < currentModel.example.options.length
        ) {
          detail = { kind: "option", index };
        }
      }
      if (detail !== null) screen.update(detailView(currentModel, detail));
    }
  }

  return {
    render(width: number): string[] {
      return screen.render(width);
    },
    handleInput(data: string): void {
      screen.handleInput(data);
    },
    refresh(nextModel: ModelScreen): void {
      currentModel = nextModel;
      detail = null;
      screen = createScreen(summaryView(currentModel), onEvent);
    },
  };
}
