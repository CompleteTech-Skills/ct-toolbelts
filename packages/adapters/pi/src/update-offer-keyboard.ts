import type { Belt } from "../../../core/src/belt-reader.ts";
import type { BeltUpdateOffer } from "../../../core/src/belt-update-offer.ts";
import { answerBeltUpdate } from "../../../core/src/belt-update-offer.ts";
import {
  updateBeltAnswer,
  UPDATE_BELT_ACTION,
} from "../../../picker/src/update-belt-screen.ts";
import { createScreen, type ScreenEvent, type ScreenView } from "./screen.ts";

export type UpdateOfferKeyboardAnswer = {
  offer: BeltUpdateOffer;
  answer: unknown;
};

export type UpdateOfferKeyboard = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(offer: BeltUpdateOffer): void;
  setNameMessage(message: string): void;
};

const EDIT_NAME_ACTION = "edit-new-name";
const SAVE_NEW_ACTION = "save-as-new";
const UPDATE_ACTION = "update";
const NOT_NOW_ACTION = "not-now";

function makeView(
  offer: BeltUpdateOffer,
  editingName: boolean,
  name: string,
  message = "",
): ScreenView {
  const notices = [
    `Original belt: ${offer.entry.name}`,
    `Current version: ${offer.entry.version}`,
    `Proposed version: ${offer.nextVersion}`,
    ...(offer.gained.length
      ? [`Gains: ${offer.gained.join(", ")}`]
      : ["Gains: none"]),
    ...(offer.conflicts.length
      ? [`Conflicts: ${offer.conflicts.join(", ")}`]
      : ["Conflicts: none"]),
    ...(message ? [message] : []),
  ];
  return {
    title: editingName ? "Save belt as new" : "Update offer",
    query: editingName ? name : "",
    notices,
    rows: [],
    actions: editingName
      ? [
          {
            id: SAVE_NEW_ACTION,
            label: `Save as new: ${name || "(enter a name)"}`,
            enabled: name.length > 0,
            confirm: false,
          },
        ]
      : [
          {
            id: UPDATE_ACTION,
            label: "Update belt",
            enabled: true,
            confirm: false,
          },
          {
            id: EDIT_NAME_ACTION,
            label: "Save as new",
            enabled: true,
            confirm: false,
          },
          {
            id: NOT_NOW_ACTION,
            label: "Not now",
            enabled: true,
            confirm: false,
          },
        ],
  };
}

/** Keyboard review of a loaded belt's update offer, using the page answer contract. */
export function createUpdateOfferKeyboard(
  initialOffer: BeltUpdateOffer,
  emit: (selection: UpdateOfferKeyboardAnswer) => void,
): UpdateOfferKeyboard {
  let offer = initialOffer;
  let editingName = false;
  let name = "";
  let message = "";

  function answer(choice: string): void {
    const values = {
      action: [UPDATE_BELT_ACTION],
      choice: [choice],
      name: [name],
    };
    emit({ offer, answer: updateBeltAnswer(offer, values) });
  }

  const screen = createScreen(
    makeView(offer, editingName, name),
    (event: ScreenEvent) => {
      if (event.type === "close") {
        if (editingName) {
          editingName = false;
          message = "Name editing cancelled. Review the offer before choosing.";
          screen.update(makeView(offer, editingName, name, message));
        } else {
          answer("not-now");
        }
        return;
      }
      if (event.type === "query" && editingName) {
        name = event.text;
        screen.update(makeView(offer, true, name, message));
        return;
      }
      if (event.type === "query-input" && editingName) {
        name = event.text;
        screen.update(makeView(offer, true, name, message));
        return;
      }
      if (event.type !== "action") return;
      if (!editingName && event.actionId === UPDATE_ACTION) {
        answer("update");
      } else if (!editingName && event.actionId === EDIT_NAME_ACTION) {
        editingName = true;
        message = "Type a name, then press Tab twice and Enter to save.";
        screen.update(makeView(offer, true, name, message));
        screen.focusQuery();
      } else if (!editingName && event.actionId === NOT_NOW_ACTION) {
        answer("not-now");
      } else if (editingName && event.actionId === SAVE_NEW_ACTION) {
        answer("save-as-new");
      }
    },
  );

  return {
    render: (width) => screen.render(width),
    handleInput: (data) => screen.handleInput(data),
    refresh(nextOffer) {
      offer = nextOffer;
      editingName = false;
      message = "The offer changed. Review it again before choosing.";
      screen.update(makeView(offer, false, name, message));
      screen.focusQuery();
    },
    setNameMessage(nextMessage) {
      message = nextMessage;
      screen.update(makeView(offer, editingName, name, message));
    },
  };
}

/** Apply a keyboard selection through the same core path used by the page. */
export function applyUpdateOfferKeyboardAnswer(
  offer: BeltUpdateOffer,
  belt: Belt,
  answer: unknown,
  library: Parameters<typeof answerBeltUpdate>[0]["library"],
) {
  return answerBeltUpdate({ offer, belt, answer, library });
}
