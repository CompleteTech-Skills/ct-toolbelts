/** Read-only picker preview of the tools left after server offer choices. */

import {
  buildServerRefusalRemainder,
  type ExcludedServerEntry,
  type PendingServerOffer,
  type ServerOfferAnswer,
  type SetupNeededServer,
} from "../../core/src/server-refusal-remainder.ts";
import type { Belt } from "../../core/src/belt-reader.ts";
import {
  planServerOffers,
  type KnownServer,
} from "../../core/src/missing-server-offer.ts";
import {
  readServerOfferChoices,
  serverOfferDetailsView,
  type ServerOfferChoice,
} from "./server-offer-details.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type PreviewTool = {
  readonly itemIndex: number;
  readonly server: string;
  readonly tool: string;
};

export type ServerOfferRemainderPreview = {
  readonly status: "proposed";
  readonly proposedOnly: true;
  readonly choices: readonly ServerOfferChoice[];
  readonly available: readonly PreviewTool[];
  readonly excluded: readonly ExcludedServerEntry[];
  readonly pending: readonly PendingServerOffer[];
  readonly needsSetup: readonly SetupNeededServer[];
  readonly emptyRemainder: boolean;
  readonly remainder: Belt;
  readonly view: PickerView;
};

export type InvalidServerOfferRemainderPreview = {
  readonly status: "invalid";
  readonly proposedOnly: true;
  readonly choices: readonly ServerOfferChoice[];
  readonly message: string;
  readonly view: PickerView;
};

export type ServerOfferRemainderPreviewResult =
  ServerOfferRemainderPreview | InvalidServerOfferRemainderPreview;

export type ServerOfferRemainderPreviewOptions = {
  readonly belt: Belt;
  readonly known: readonly KnownServer[];
  readonly values: ActionValues;
};

function previewSection(
  title: string,
  rows: readonly ViewNode[],
  empty: string,
) {
  return el(
    "section",
    {},
    el("h2", {}, title),
    rows.length === 0
      ? el("p", {}, empty)
      : el("ul", {}, ...rows.map((row) => el("li", {}, row))),
  );
}

function toolRow(tool: PreviewTool): ViewNode {
  return el(
    "span",
    {},
    el("strong", {}, tool.server),
    ": ",
    el("code", {}, tool.tool),
  );
}

function codeTools(tools: readonly string[]): ViewNode[] {
  const result: ViewNode[] = [];
  tools.forEach((tool, index) => {
    if (index > 0) result.push(", ");
    result.push(el("code", {}, tool));
  });
  return result;
}

/** Interpret proposed offer choices and show the resulting belt remainder without side effects. */
export function serverOfferRemainderPreview(
  options: ServerOfferRemainderPreviewOptions,
): ServerOfferRemainderPreviewResult {
  const toolItems = options.belt.items.filter((item) => item.kind === "tool");
  const plan = planServerOffers(toolItems, options.known);
  const choiceResult = readServerOfferChoices(options.values, plan);
  if (choiceResult.status === "invalid") {
    return {
      status: "invalid",
      proposedOnly: true,
      choices: choiceResult.choices,
      message: choiceResult.message,
      view: choiceResult.view,
    };
  }

  const answers = new Map<string, ServerOfferAnswer>(
    choiceResult.choices.map((choice) => [choice.server, choice.decision]),
  );
  const result = buildServerRefusalRemainder({
    belt: options.belt,
    known: options.known,
    answers,
  });
  const available: PreviewTool[] = result.presentServers.flatMap((entry) =>
    entry.tools.map((tool) => ({
      itemIndex: entry.itemIndex,
      server: entry.server,
      tool,
    })),
  );

  const details = serverOfferDetailsView(plan, {
    choices: choiceResult.choices,
    notice:
      "Preview only. No server is installed, started, contacted, or saved.",
  });
  const body: ViewNode[] = [...details.body];
  body.push(
    previewSection(
      "Available tools",
      available.map(toolRow),
      "No tools remain available in this preview; skills are listed separately.",
    ),
    previewSection(
      "Excluded tools",
      result.excluded.map((entry) =>
        el(
          "span",
          {},
          el("strong", {}, entry.server),
          ` (${entry.reason}): `,
          ...codeTools(entry.tools),
          ` — ${entry.message}`,
        ),
      ),
      "No tools are excluded.",
    ),
    previewSection(
      "Waiting for an answer",
      result.pendingOffers.map((entry) =>
        el(
          "span",
          {},
          el("strong", {}, entry.server),
          ": ",
          ...codeTools(entry.tools),
          ` — ${entry.message}`,
        ),
      ),
      "No offers are waiting for an answer.",
    ),
    previewSection(
      "Needs setup",
      result.needsSetup.map((entry) =>
        el(
          "span",
          {},
          el("strong", {}, entry.server),
          ": ",
          ...codeTools(entry.tools),
          ` — ${entry.message}`,
        ),
      ),
      "No tools are waiting for setup.",
    ),
  );
  if (result.emptyRemainder) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Empty remainder"),
        el(
          "p",
          {},
          "Declining or withholding every remaining server leaves no belt items to load.",
        ),
      ),
    );
  }

  return {
    status: "proposed",
    proposedOnly: true,
    choices: choiceResult.choices,
    available,
    excluded: result.excluded,
    pending: result.pendingOffers,
    needsSetup: result.needsSetup,
    emptyRemainder: result.emptyRemainder,
    remainder: result.remainder,
    view: {
      title: "Preview server offer remainder",
      body,
      announcement: result.emptyRemainder
        ? "Preview has no remaining belt items."
        : `${available.length} individual tools remain available; ${result.excluded.length} servers are excluded; ${result.pendingOffers.length} offers await an answer; ${result.needsSetup.length} servers need setup.`,
    },
  };
}
