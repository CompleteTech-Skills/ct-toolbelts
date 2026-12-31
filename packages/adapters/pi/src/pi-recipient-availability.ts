import { stripVTControlCharacters } from "node:util";
import type { LoadableItem } from "../../../core/src/unavailable-items.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  type RecipientChoice,
  type RecipientChoiceActionResult,
  type RecipientChoiceReview,
} from "../../../picker/src/recipient-choice-screen.ts";
import {
  createLongRowInspection,
  type LongRowInspection,
} from "./pi-long-row-inspection.ts";
import { createScreen, type ScreenRow, type ScreenView } from "./screen.ts";

export type PiRecipientAvailabilityResult<T extends LoadableItem> =
  | Extract<RecipientChoiceActionResult<T>, { status: "continue" }>
  | { status: "cancelled"; reviewId: string; items: [] };

export type PiRecipientAvailability<T extends LoadableItem> = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(review: RecipientChoiceReview<T>): void;
};

const labels: Record<RecipientChoice, string> = {
  "load-all": "Load all items",
  "load-rest": "Load remaining items",
  cancel: "Cancel import",
};

function clean(text: string): string {
  return stripVTControlCharacters(text).replace(
    /[\p{Cc}\p{Cf}\u2028\u2029]/gu,
    " ",
  );
}

function itemRow(
  item: LoadableItem,
  index: number,
  reason?: string,
): ScreenRow & { identity: string } {
  const status = reason === undefined ? "Available" : "Unavailable";
  const row = { id: `${status} ${index + 1}`, selected: false };
  const explanation = reason === undefined ? "" : ` · ${reason}`;
  if (item.kind === "skill") {
    return {
      ...row,
      text: clean(`${status} skill · ${item.name} · ${item.path}`),
      detail: clean(`${item.repo}${explanation}`),
      identity: clean(`Commit ${item.commit}`),
    };
  }

  const source = item.package ?? item.url ?? "Local server";
  const tools = item.tools.map((tool) => tool.name).join(", ");
  return {
    ...row,
    text: clean(`${status} server · ${item.server} · ${tools}`),
    detail: clean(`${source}${explanation}`),
    identity: clean(
      item.tools.map((tool) => `${tool.name} ${tool.fingerprint}`).join(" · "),
    ),
  };
}

/** Return one proposal or cancellation. The caller supplies a new review on refresh. */
export function createPiRecipientAvailability<T extends LoadableItem>(
  initial: RecipientChoiceReview<T>,
  emit: (result: PiRecipientAvailabilityResult<T>) => void,
): PiRecipientAvailability<T> {
  let finished = false;
  let inspector: LongRowInspection | undefined;

  function open(input: RecipientChoiceReview<T>, refreshed = false) {
    // Bind the rows, choices and submitted ID to the same owned snapshot.
    const review = structuredClone(input);
    const { available, unavailable, choices } = review.availability;
    const rows = [
      ...unavailable.map(({ item, message }, index) =>
        itemRow(item, index, message),
      ),
      ...available.map((item, index) => itemRow(item, index)),
    ];
    const view: ScreenView = {
      title: clean(
        `Check availability · ${review.beltName} ${review.beltVersion}`,
      ),
      query: "",
      notices: [
        ...(refreshed
          ? ["Availability changed. Review the items and choose again."]
          : []),
        `${unavailable.length} unavailable, ${available.length} available.`,
        "Nothing has loaded. Continuing proposes items for approval and safety checks.",
        ...(available.some(
          (item) => item.kind === "tool" && (item.package || item.url),
        )
          ? ["Servers with a package or URL may need separate setup."]
          : []),
        "Tab to items and press Space for full details. Tab again for choices.",
      ],
      rows,
      actions: choices.map((choice) => ({
        id: choice,
        label: labels[choice],
        enabled: true,
        confirm: choice !== "cancel",
      })),
    };

    const screen = createScreen(view, (event) => {
      if (event.type === "toggle") {
        const row = rows.find((entry) => entry.id === event.rowId);
        if (!row) return;
        const details = { ...row, detail: `${row.detail} · ${row.identity}` };
        inspector = createLongRowInspection(
          { ...view, rows: [details] },
          row.id,
          () => {
            inspector = undefined;
          },
        );
        return;
      }
      if (event.type !== "action" && event.type !== "close") return;
      const choice = event.type === "close" ? "cancel" : event.actionId;
      const result = readRecipientChoice(
        {
          action: [RECIPIENT_CHOICE_ACTION],
          reviewId: [review.reviewId],
          choice: [choice],
        },
        review,
      );
      if (result.status === "refreshed" || result.status === "needs-choice") {
        screen.update({ ...view, notices: [result.message, ...view.notices] });
        return;
      }
      finished = true;
      emit(
        result.status === "continue"
          ? result
          : {
              status: "cancelled",
              reviewId: review.reviewId,
              items: [],
            },
      );
    });
    return screen;
  }

  let screen = open(initial);
  return {
    render: (width) => (inspector ?? screen).render(width),
    handleInput(data) {
      if (!finished) (inspector ?? screen).handleInput(data);
    },
    refresh(next) {
      if (finished) return;
      // Discard focus and pending confirmation even when the same choices remain.
      screen = open(next, true);
      inspector = undefined;
    },
  };
}
