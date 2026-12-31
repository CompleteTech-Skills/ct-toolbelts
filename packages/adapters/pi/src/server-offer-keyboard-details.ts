/** Keyboard review of missing servers in an already reviewed import. */
import type { ServerPlan } from "../../../core/src/missing-server-offer.ts";
import {
  captureServerOfferReturnState,
  openServerOfferChoiceScreen,
  type ServerOfferReturnState,
} from "../../../picker/src/server-offer-choice-return.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
  type ServerOfferChoice,
  type ServerOfferDecision,
} from "../../../picker/src/server-offer-details.ts";
import {
  serverOfferRemainderPreview,
  type ServerOfferRemainderPreview,
} from "../../../picker/src/server-offer-remainder-preview.ts";
import {
  createLongRowInspection,
  type LongRowInspection,
} from "./pi-long-row-inspection.ts";
import {
  createScreen,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";
import type { PiServerRemainderInput } from "./server-remainder-review.ts";

export type ServerOfferKeyboardIntent =
  | {
      type: "review";
      proposedOnly: true;
      choices: readonly ServerOfferChoice[];
    }
  | { type: "cancel" };

export type ServerOfferKeyboardDetails = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(input: PiServerRemainderInput): void;
};

type OfferRow = ScreenRow & {
  toggle?: { index: number; decision: "add" | "refuse" };
};

const status = {
  unanswered: "Unanswered",
  refuse: "Refused in preview",
  add: "Needs separate setup",
} satisfies Record<ServerOfferDecision, string>;

function countLabel(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function reviewRows(
  plan: ServerPlan,
  preview: ServerOfferRemainderPreview,
): OfferRow[] {
  const rows: OfferRow[] = [];
  function detail(id: string, text: string, value: string) {
    rows.push({ id, text, detail: value, selected: false });
  }

  for (const { index, server, decision } of preview.choices) {
    const offer = plan.offers[index];
    const field = serverOfferFieldName(index);
    detail(field, `Offer ${index + 1} · ${server}`, status[decision]);
    if (offer.kind === "runs-program") {
      detail(`${field}-package`, `Package · ${server}`, offer.package);
      detail(`${field}-version`, `Version · ${server}`, offer.version);
      detail(
        `${field}-command`,
        `Would run locally · ${server}`,
        offer.command.join(" "),
      );
    } else {
      detail(`${field}-host`, `Would contact · ${server}`, offer.host);
      detail(`${field}-address`, `HTTPS address · ${server}`, offer.url);
    }
    detail(
      `${field}-tools`,
      `Affected tools · ${server}`,
      offer.tools.join(", ") || "None listed",
    );
    rows.push(
      {
        id: `${field}-refuse`,
        text: `Simulate refusal of ${server}`,
        selected: decision === "refuse",
        toggle: { index, decision: "refuse" },
      },
      {
        id: `${field}-add`,
        text: `Propose adding ${server}`,
        selected: decision === "add",
        toggle: { index, decision: "add" },
      },
    );
  }

  for (const entry of preview.excluded) {
    if (entry.reason !== "refused")
      detail(
        `blocked-${entry.itemIndex}`,
        `Blocked · ${entry.server}`,
        entry.message,
      );
  }
  detail(
    "remainder",
    "Remaining belt",
    preview.emptyRemainder
      ? "No belt items remain."
      : `${countLabel(preview.skills.length, "skill")}, ${countLabel(preview.available.length, "tool")}`,
  );
  for (const skill of preview.skills) {
    detail(
      `skill-${skill.itemIndex}`,
      `Skill · ${skill.name}`,
      `${skill.repo}/${skill.path} at ${skill.commit}`,
    );
  }
  for (const { itemIndex, server, tool } of preview.available) {
    detail(`present-${itemIndex}-${tool}`, `Already present · ${server}`, tool);
  }
  return rows;
}

// The picker preview calls readServerOfferChoices. Omit unanswered fields
// exactly as the page does, and use only the resulting parsed choices.
function previewFor(
  input: PiServerRemainderInput,
  choices: readonly ServerOfferChoice[],
): ServerOfferRemainderPreview {
  const values: Record<string, string[]> = {
    action: [SERVER_OFFER_REVIEW_ACTION],
  };
  for (const { index, decision } of choices) {
    if (decision !== "unanswered")
      values[serverOfferFieldName(index)] = [decision];
  }
  const result = serverOfferRemainderPreview({ ...input, values });
  if (result.status === "invalid") throw new Error(result.message);
  return result;
}

export function createServerOfferKeyboardDetails(
  initial: PiServerRemainderInput,
  emit: (intent: ServerOfferKeyboardIntent) => void,
): ServerOfferKeyboardDetails {
  let finished = false;
  let reader: LongRowInspection | undefined;

  function open(next: PiServerRemainderInput, state?: ServerOfferReturnState) {
    // Bind drafts to the reviewed input even if the caller edits its belt in place.
    const input = structuredClone({ belt: next.belt, known: next.known });
    const { plan, choices } = openServerOfferChoiceScreen({ ...input, state });
    let preview = previewFor(input, choices);

    function view() {
      return {
        title: `Review missing servers · ${input.belt.name} ${input.belt.version}`,
        query: "",
        notices: [
          ...(state
            ? ["Review the refreshed offers. Changed offers need a new answer."]
            : []),
          "Review only. Nothing is installed, started, contacted or saved.",
          "Tab to rows. Space reads details or toggles a proposal. Toggle again to leave it unanswered.",
          ...(choices.length === 0 ? ["No missing servers to offer."] : []),
        ],
        rows: reviewRows(plan, preview),
        actions: [
          {
            id: SERVER_OFFER_REVIEW_ACTION,
            label: "Return proposed choices",
            enabled: choices.length > 0,
            confirm: true,
          },
        ],
      } satisfies ScreenView;
    }

    let current = view();
    const screen = createScreen(current, (event: ScreenEvent) => {
      if (event.type === "close") {
        finished = true;
        emit({ type: "cancel" });
      } else if (
        event.type === "action" &&
        event.actionId === SERVER_OFFER_REVIEW_ACTION
      ) {
        finished = true;
        emit({ type: "review", proposedOnly: true, choices: preview.choices });
      } else if (event.type === "toggle") {
        const row = current.rows.find((row) => row.id === event.rowId);
        if (!row) return;
        if (!row.toggle) {
          reader = createLongRowInspection(current, row.id, () => {
            reader = undefined;
          });
          return;
        }
        const { index, decision } = row.toggle;
        const choice = preview.choices[index];
        preview = previewFor(
          input,
          preview.choices.with(index, {
            ...choice,
            decision: choice.decision === decision ? "unanswered" : decision,
          }),
        );
        current = view();
        screen.update(current);
      }
    });
    return {
      screen,
      snapshot: () =>
        captureServerOfferReturnState(plan, preview.choices, input.belt),
    };
  }

  let review = open(initial);
  return {
    render: (width) => (reader ?? review.screen).render(width),
    handleInput(data) {
      if (!finished) (reader ?? review.screen).handleInput(data);
    },
    refresh(next) {
      if (finished) return;
      // Discard the old reader, focus and pending confirmation together.
      review = open(next, review.snapshot());
      reader = undefined;
    },
  };
}
