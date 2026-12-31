/** Read-only terminal review of hypothetical refusals for missing servers. */

import type { Belt } from "../../../core/src/belt-reader.ts";
import {
  planServerOffers,
  type KnownServer,
  type ServerOffer,
} from "../../../core/src/missing-server-offer.ts";
import {
  serverOfferFieldName,
  SERVER_OFFER_REVIEW_ACTION,
  type ServerOfferChoice,
} from "../../../picker/src/server-offer-details.ts";
import {
  serverOfferRemainderPreview,
  type ServerOfferRemainderPreviewResult,
} from "../../../picker/src/server-offer-remainder-preview.ts";
import {
  createScreen,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export type PiServerRemainderInput = {
  readonly belt: Belt;
  readonly known: readonly KnownServer[];
};

type Comparison = {
  readonly selectedServer: string;
  readonly preview: Extract<
    ServerOfferRemainderPreviewResult,
    { status: "proposed" }
  >;
};

export type PiServerRemainderReview = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(input: PiServerRemainderInput): void;
  view(): {
    readonly page: "inventory" | "preview" | "comparison";
    readonly rows: readonly ScreenRow[];
    readonly actions: ScreenView["actions"];
    readonly lines: readonly string[];
    readonly preview: ServerOfferRemainderPreviewResult | null;
    readonly comparison: {
      readonly first: Comparison;
      readonly second: Comparison;
    } | null;
  };
};

type Page = "inventory" | "preview" | "comparison";
const PREVIEW = "preview-refusal";
const SAVE = "save-comparison";
const COMPARE = "compare-refusal";
const BACK = "return-to-inventory";

function clean(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function origin(offer: ServerOffer): string {
  return offer.kind === "runs-program"
    ? `package ${offer.package} version ${offer.version}`
    : `address ${offer.url}`;
}

function offerLine(offer: ServerOffer): string {
  return `${clean(offer.server)} — ${clean(origin(offer))} — tools: ${offer.tools.map(clean).join(", ") || "none"}`;
}

function previewLines(
  result: Extract<ServerOfferRemainderPreviewResult, { status: "proposed" }>,
): string[] {
  const lines = [
    "Hypothetical refusal only. No server is installed, started, or contacted.",
    "Remaining belt items:",
  ];
  for (const item of result.remainder.items) {
    if (item.kind === "skill")
      lines.push(
        `Skill ${clean(item.name)} (${clean(item.repo)} ${clean(item.path)})`,
      );
    else {
      const details =
        item.package !== undefined
          ? `package ${item.package}`
          : `address ${item.url ?? "not provided"}`;
      lines.push(
        `Server ${clean(item.server)} — ${clean(details)} — tools: ${item.tools.map((tool) => clean(tool.name)).join(", ") || "none"}`,
      );
    }
  }
  for (const pending of result.pending)
    lines.push(
      `Still unanswered: ${clean(pending.server)} — tools: ${pending.tools.map(clean).join(", ")}`,
    );
  if (result.emptyRemainder)
    lines.push("No belt items remain; nothing can load.");
  return lines;
}

/** Keyboard preview and comparison; it never accepts an offer or performs setup. */
export function createPiServerRemainderReview(
  initial: PiServerRemainderInput,
): PiServerRemainderReview {
  let input = initial;
  let page: Page = "inventory";
  let selectedServer: string | null = null;
  let current: Comparison | null = null;
  let saved: Comparison | null = null;
  let comparison: { first: Comparison; second: Comparison } | null = null;

  const offers = () =>
    planServerOffers(
      input.belt.items.filter((item) => item.kind === "tool"),
      input.known,
    ).offers;
  function previewFor(server: string): Comparison["preview"] {
    const index = offers().findIndex((offer) => offer.server === server);
    if (index < 0)
      throw new Error("Selected server offer is no longer available.");
    const choices = offers().map((offer, offerIndex) => ({
      index: offerIndex,
      server: offer.server,
      kind: offer.kind,
      decision: offer.server === server ? "refuse" : "unanswered",
    })) satisfies ServerOfferChoice[];
    const values = {
      action: [SERVER_OFFER_REVIEW_ACTION],
      ...Object.fromEntries(
        choices
          .filter((choice) => choice.decision !== "unanswered")
          .map((choice) => [
            serverOfferFieldName(choice.index),
            [choice.decision],
          ]),
      ),
    };
    const result = serverOfferRemainderPreview({
      belt: input.belt,
      known: input.known,
      values,
    });
    if (result.status !== "proposed") throw new Error(result.message);
    return result;
  }

  function makeView(): ScreenView {
    const planned = offers();
    const rows: ScreenRow[] =
      page === "inventory"
        ? planned.map((offer) => ({
            id: `offer:${offer.server}`,
            text: offerLine(offer),
            selected: selectedServer === offer.server,
          }))
        : [];
    const notices: string[] = [];
    if (page === "inventory")
      notices.push(
        "Select a missing server to inspect a hypothetical refusal. Every other offer stays unanswered.",
      );
    const describedPreview = (entry: Comparison): string[] => {
      const decisions = new Map(
        entry.preview.choices.map((choice) => [choice.server, choice.decision]),
      );
      return [
        ...previewLines(entry.preview),
        "Offer details and separate choices:",
        ...offers().map(
          (offer) =>
            `${offerLine(offer)} — ${decisions.get(offer.server) ?? "unanswered"}`,
        ),
      ];
    };
    if (page === "preview" && current !== null)
      notices.push(...describedPreview(current));
    if (page === "comparison" && comparison !== null) {
      notices.push(
        "Comparison of two separate hypothetical refusals. Each unanswered offer remains unanswered.",
      );
      notices.push(
        `First refusal (${clean(comparison.first.selectedServer)}):`,
      );
      notices.push(...describedPreview(comparison.first));
      notices.push(
        `Second refusal (${clean(comparison.second.selectedServer)}):`,
      );
      notices.push(...describedPreview(comparison.second));
    }
    const actions =
      page === "inventory"
        ? [
            {
              id: PREVIEW,
              label: "Preview refusal of selected server",
              enabled: selectedServer !== null,
              confirm: false,
            },
            {
              id: COMPARE,
              label: "Compare refusal with saved preview",
              enabled: selectedServer !== null && saved !== null,
              confirm: false,
            },
          ]
        : page === "preview"
          ? [
              {
                id: SAVE,
                label: "Save preview for comparison",
                enabled: current !== null,
                confirm: false,
              },
              {
                id: BACK,
                label: "Return to inventory",
                enabled: true,
                confirm: false,
              },
            ]
          : [
              {
                id: BACK,
                label: "Return to inventory",
                enabled: true,
                confirm: false,
              },
            ];
    return {
      title:
        page === "inventory"
          ? "Missing server inventory"
          : page === "preview"
            ? "Refusal remainder preview"
            : "Compare refusal remainders",
      query: "",
      notices,
      rows,
      actions,
    };
  }

  let screen: ReturnType<typeof createScreen>;
  function update(): void {
    screen.update(makeView());
  }
  screen = createScreen(makeView(), (event: ScreenEvent) => {
    if (event.type === "close") return;
    if (event.type === "toggle" && page === "inventory") {
      const server = event.rowId?.slice("offer:".length);
      selectedServer = selectedServer === server ? null : (server ?? null);
      update();
      return;
    }
    if (event.type !== "action") return;
    if (event.actionId === PREVIEW && selectedServer !== null) {
      current = { selectedServer, preview: previewFor(selectedServer) };
      page = "preview";
    } else if (event.actionId === SAVE && current !== null) {
      saved = current;
      current = null;
      page = "inventory";
    } else if (
      event.actionId === COMPARE &&
      selectedServer !== null &&
      saved !== null
    ) {
      comparison = {
        first: saved,
        second: { selectedServer, preview: previewFor(selectedServer) },
      };
      page = "comparison";
    } else if (event.actionId === BACK) {
      current = null;
      comparison = null;
      page = "inventory";
    }
    update();
  });

  return {
    render: (width) => screen.render(width),
    handleInput: (data) => screen.handleInput(data),
    refresh(next) {
      input = next;
      page = "inventory";
      selectedServer = null;
      current = null;
      saved = null;
      comparison = null;
      update();
    },
    view() {
      const view = makeView();
      const activePreview =
        page === "preview" ? (current?.preview ?? null) : null;
      return {
        page,
        rows: view.rows,
        actions: view.actions,
        lines: [...view.notices],
        preview: activePreview,
        comparison,
      };
    },
  };
}
