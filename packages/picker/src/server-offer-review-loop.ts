/** Self-contained picker action map connecting a reviewed import to server offer review. */

import type { Belt } from "../../core/src/belt-reader.ts";
import {
  planServerOffers,
  type KnownServer,
  type ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import {
  buildServerRefusalRemainder,
  type ExcludedServerEntry,
  type PendingServerOffer,
  type PreservedServerEntry,
  type ServerOfferAnswer,
  type SetupNeededServer,
} from "../../core/src/server-refusal-remainder.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
  type ImportPreviewResult,
} from "./import-review-screen.ts";
import type { PickerHandlers } from "./picker-server.ts";
import {
  PICKER_SCRIPT,
  PICKER_STYLE,
  actionForm,
  el,
  renderPage,
  renderUpdate,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferDetailsView,
  type ServerOfferChoice,
} from "./server-offer-details.ts";

export const SERVER_OFFER_LOOP_VIEW_IMPORT_ACTION = "server-offer-view-import";
export const SERVER_OFFER_LOOP_LOAD_IMPORT_ACTION = "server-offer-load-import";

export type ServerOfferReviewStage =
  "no-import" | "import-review" | "server-offers" | "cancelled";

export type ServerOfferReviewSummary = {
  readonly status: "proposed";
  readonly proposedOnly: true;
  readonly installed: false;
  readonly contacted: false;
  readonly executed: false;
  readonly agentSettingsChanged: false;
  readonly keysCollected: false;
  readonly permissionsGranted: false;
  readonly previewId: string;
  readonly revision: number;
  readonly beltName: string;
  readonly beltVersion: string;
  readonly choices: readonly ServerOfferChoice[];
  readonly hasUnanswered: boolean;
  readonly hasRefused: boolean;
  readonly preservedSkills: readonly string[];
  readonly presentServers: readonly PreservedServerEntry[];
  readonly excluded: readonly ExcludedServerEntry[];
  readonly pendingOffers: readonly PendingServerOffer[];
  readonly needsSetup: readonly SetupNeededServer[];
  readonly emptyRemainder: boolean;
  readonly remainder: Belt;
};

export type ServerOfferReviewCancellation = {
  readonly status: "cancelled";
  readonly message: string;
};

export type ServerOfferReviewLoopOutcome =
  | { readonly status: "pending" }
  | ServerOfferReviewSummary
  | ServerOfferReviewCancellation;

export type ServerOfferReviewLoopOptions = {
  /** Already-reviewed import preview. Opens directly on the separate server question. */
  readonly initialPreview?: ImportPreviewResult;
  /** Already-known servers used to separate present servers from missing offers. */
  readonly knownServers?: readonly KnownServer[];
  /** Optional local loader used when returning to or switching to another import preview. */
  readonly loadPreview?: (
    fixtureId: string,
  ) => ImportPreviewResult | Promise<ImportPreviewResult>;
  /** Optional callback invoked whenever valid proposed choices are summarized. */
  readonly onSummary?: (summary: ServerOfferReviewSummary) => void;
  /** Optional callback invoked at most once when the review is cancelled. */
  readonly onCancel?: () => void;
};

export type ServerOfferReviewActionLoop = PickerHandlers & {
  getOutcome(): ServerOfferReviewLoopOutcome;
  getStage(): ServerOfferReviewStage;
  getSummary(): ServerOfferReviewSummary | null;
  getCurrentPreviewId(): string | null;
  getRevision(): number;
  currentView(): PickerView;
};

const CANCELLED_MESSAGE =
  "Import cancelled. No servers were installed, executed, contacted, configured, or granted permissions.";

function singleNonblank(values: ActionValues, key: string): string | null {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return null;
  }
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return null;
  const value = entry[0];
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return value;
}

function hasField(values: ActionValues, key: string): boolean {
  return (
    values !== null &&
    typeof values === "object" &&
    !Array.isArray(values) &&
    Object.hasOwn(values, key)
  );
}

function noticeNodes(notice: string | null | undefined): ViewNode[] {
  if (typeof notice !== "string") return [];
  const trimmed = notice.trim();
  return trimmed.length > 0 ? [el("p", {}, trimmed)] : [];
}

function makePreviewId(revision: number, preview: ImportPreviewResult): string {
  return `${revision}:${importPreviewBinding(preview)}`;
}

function planForPreview(
  preview: ImportPreviewResult,
  knownServers: readonly KnownServer[],
): ServerPlan {
  const toolItems = preview.belt.items.filter((item) => item.kind === "tool");
  return planServerOffers(toolItems, knownServers);
}

function viewImportForm(): ViewNode {
  return actionForm(
    SERVER_OFFER_LOOP_VIEW_IMPORT_ACTION,
    {},
    el("button", { type: "submit" }, "Return to complete import"),
  );
}

function cancelForm(): ViewNode {
  return actionForm(
    IMPORT_REVIEW_CANCEL_ACTION,
    {},
    el("button", { type: "submit" }, "Cancel import"),
  );
}

function loadImportForm(): ViewNode {
  return actionForm(
    SERVER_OFFER_LOOP_LOAD_IMPORT_ACTION,
    {},
    el("label", { for: "server-offer-fixture-id" }, "Import fixture"),
    el("input", {
      id: "server-offer-fixture-id",
      name: "fixtureId",
      type: "text",
      required: true,
    }),
    el("button", { type: "submit" }, "Load import preview"),
  );
}

function toolListText(tools: readonly string[]): string {
  return tools.length === 0 ? "no listed tools" : tools.join(", ");
}

function renderSummarySection(summary: ServerOfferReviewSummary): ViewNode {
  const children: ViewNode[] = [
    el("h2", {}, "Proposed choices summary (inert)"),
    el(
      "p",
      {},
      "Summary only. Nothing was installed, executed, contacted, saved, or granted permission. No keys were collected and no agent settings were changed.",
    ),
    el(
      "p",
      {},
      `Preserved skills: ${summary.preservedSkills.length === 0 ? "none" : summary.preservedSkills.join(", ")}. Already-present servers: ${summary.presentServers.length === 0 ? "none" : summary.presentServers.map((s) => s.server).join(", ")}.`,
    ),
  ];

  children.push(
    el("h3", {}, "Excluded (refused or blocked)"),
    summary.excluded.length === 0
      ? el("p", {}, "None.")
      : el(
          "ul",
          {},
          ...summary.excluded.map((entry) =>
            el(
              "li",
              {},
              `${entry.server} (${entry.reason}): ${toolListText(entry.tools)}`,
            ),
          ),
        ),
  );

  children.push(
    el("h3", {}, "Waiting for an answer"),
    summary.pendingOffers.length === 0
      ? el("p", {}, "None.")
      : el(
          "ul",
          {},
          ...summary.pendingOffers.map((entry) =>
            el(
              "li",
              {},
              `${entry.server} (unanswered): ${toolListText(entry.tools)}`,
            ),
          ),
        ),
  );

  children.push(
    el("h3", {}, "Needs separate setup (not installed)"),
    summary.needsSetup.length === 0
      ? el("p", {}, "None.")
      : el(
          "ul",
          {},
          ...summary.needsSetup.map((entry) =>
            el(
              "li",
              {},
              `${entry.server} (needs-setup): ${toolListText(entry.tools)}`,
            ),
          ),
        ),
  );

  if (summary.emptyRemainder) {
    children.push(
      el(
        "p",
        {},
        "No belt items remain unaffected while all missing servers are refused, blocked, or unanswered.",
      ),
    );
  }

  return el("section", {}, ...children);
}

function noImportView(hasLoader: boolean, notice?: string | null): PickerView {
  const body: ViewNode[] = [
    ...noticeNodes(notice),
    el("h2", {}, "No reviewed import is loaded"),
    el(
      "p",
      {},
      "No servers are installed, executed, contacted, configured, or granted permissions.",
    ),
  ];
  if (hasLoader) {
    body.push(loadImportForm());
  }
  body.push(cancelForm());
  return {
    title: "Review missing servers",
    body,
    announcement:
      typeof notice === "string" && notice.trim().length > 0
        ? notice.trim()
        : "No reviewed import is loaded.",
  };
}

function cancelledView(
  cancellation: ServerOfferReviewCancellation,
  notice?: string | null,
): PickerView {
  return {
    title: "Review missing servers",
    body: [
      ...noticeNodes(notice),
      el("h2", {}, "Import cancelled"),
      el("p", {}, cancellation.message),
    ],
    announcement: notice ?? cancellation.message,
  };
}

/**
 * Create a self-contained picker action map connecting a reviewed import preview
 * to serverOfferDetailsView and readServerOfferChoices.
 *
 * The separate server question stays visible even after the belt has been
 * reviewed. People can return to the complete import before answering, keep
 * unanswered choices distinct from refusal, and receive an inert summary of
 * proposed choices and the unaffected remainder.
 */
export function createServerOfferReviewLoop(
  options: ServerOfferReviewLoopOptions = {},
): ServerOfferReviewActionLoop {
  const knownServers: readonly KnownServer[] = options.knownServers ?? [];
  const hasLoader = options.loadPreview !== undefined;

  let revision = 0;
  let loadGeneration = 0;
  let stage: ServerOfferReviewStage = "no-import";
  let currentPreview: ImportPreviewResult | null = null;
  let currentPlan: ServerPlan | null = null;
  let activePreviewId: string | null = null;
  let currentChoices: readonly ServerOfferChoice[] | undefined = undefined;
  let currentSummary: ServerOfferReviewSummary | null = null;
  let outcome: ServerOfferReviewLoopOutcome = { status: "pending" };
  let cancelNotified = false;

  function setPreview(
    preview: ImportPreviewResult,
    nextStage: "import-review" | "server-offers",
  ): void {
    revision += 1;
    currentPreview = preview;
    currentPlan = planForPreview(preview, knownServers);
    activePreviewId = makePreviewId(revision, preview);
    currentChoices = undefined;
    currentSummary = null;
    outcome = { status: "pending" };
    stage = nextStage;
  }

  function retirePreview(): void {
    revision += 1;
    currentPreview = null;
    currentPlan = null;
    activePreviewId = null;
    currentChoices = undefined;
    currentSummary = null;
  }

  function cancelSession(): ServerOfferReviewCancellation {
    const cancellation: ServerOfferReviewCancellation = {
      status: "cancelled",
      message: CANCELLED_MESSAGE,
    };
    loadGeneration += 1;
    retirePreview();
    stage = "cancelled";
    outcome = cancellation;
    if (!cancelNotified) {
      cancelNotified = true;
      options.onCancel?.();
    }
    return cancellation;
  }

  if (options.initialPreview !== undefined) {
    setPreview(options.initialPreview, "server-offers");
  }

  function buildCurrentView(notice?: string | null): PickerView {
    if (stage === "cancelled" && outcome.status === "cancelled") {
      return cancelledView(outcome, notice);
    }

    if (
      currentPreview === null ||
      currentPlan === null ||
      activePreviewId === null
    ) {
      return noImportView(hasLoader, notice);
    }

    if (stage === "import-review") {
      const reviewView = importReviewView(currentPreview, {
        previewId: activePreviewId,
        notice:
          notice ??
          "Review the complete import before answering each missing server question.",
      });
      const body: ViewNode[] = [...reviewView.body];
      if (hasLoader) {
        body.push(loadImportForm());
      }
      return {
        title: reviewView.title,
        body,
        announcement: reviewView.announcement,
      };
    }

    const detailsView = serverOfferDetailsView(currentPlan, {
      choices: currentChoices,
      notice,
    });
    const body: ViewNode[] = [
      el(
        "p",
        {},
        "The belt has already been reviewed, but each missing server still needs its own separate answer.",
      ),
      ...detailsView.body,
    ];
    if (currentSummary !== null) {
      body.push(renderSummarySection(currentSummary));
    }
    body.push(viewImportForm());
    if (hasLoader) {
      body.push(loadImportForm());
    }
    body.push(cancelForm());

    return {
      title: detailsView.title,
      body,
      announcement:
        typeof notice === "string" && notice.trim().length > 0
          ? notice.trim()
          : detailsView.announcement,
    };
  }

  function buildSummary(
    choices: readonly ServerOfferChoice[],
    hasUnanswered: boolean,
    hasRefused: boolean,
  ): ServerOfferReviewSummary {
    const preview = currentPreview!;
    const previewId = activePreviewId!;
    const answers = new Map<string, ServerOfferAnswer>(
      choices.map((choice) => [choice.server, choice.decision]),
    );
    const remainderResult = buildServerRefusalRemainder({
      belt: preview.belt,
      known: knownServers,
      answers,
    });

    return {
      status: "proposed",
      proposedOnly: true,
      installed: false,
      contacted: false,
      executed: false,
      agentSettingsChanged: false,
      keysCollected: false,
      permissionsGranted: false,
      previewId,
      revision,
      beltName: preview.belt.name,
      beltVersion: preview.belt.version,
      choices,
      hasUnanswered,
      hasRefused,
      preservedSkills: remainderResult.preservedSkills,
      presentServers: remainderResult.presentServers,
      excluded: remainderResult.excluded,
      pendingOffers: remainderResult.pendingOffers,
      needsSetup: remainderResult.needsSetup,
      emptyRemainder: remainderResult.emptyRemainder,
      remainder: remainderResult.remainder,
    };
  }

  const actions: PickerHandlers["actions"] = {
    [SERVER_OFFER_REVIEW_ACTION]: async (values) => {
      if (stage === "cancelled" && outcome.status === "cancelled") {
        return renderUpdate(
          cancelledView(
            outcome,
            "This import review has already been cancelled.",
          ),
        );
      }
      if (
        currentPreview === null ||
        currentPlan === null ||
        activePreviewId === null
      ) {
        return renderUpdate(
          noImportView(
            hasLoader,
            "Load and review an import before answering server questions.",
          ),
        );
      }
      if (stage !== "server-offers") {
        return renderUpdate(
          buildCurrentView(
            "Return to the server questions after reviewing the complete import.",
          ),
        );
      }

      if (hasField(values, "previewId")) {
        const submittedId = singleNonblank(values, "previewId");
        if (submittedId === null || submittedId !== activePreviewId) {
          return renderUpdate(
            buildCurrentView(
              "This submission no longer matches the current import preview. Review the offers again.",
            ),
          );
        }
      }

      const result = readServerOfferChoices(values, currentPlan);
      if (result.status === "invalid") {
        return renderUpdate(buildCurrentView(result.message));
      }

      currentChoices = result.choices;
      const summary = buildSummary(
        result.choices,
        result.hasUnanswered,
        result.hasRefused,
      );
      currentSummary = summary;
      outcome = summary;
      options.onSummary?.(summary);

      const noticeParts = ["Proposed choices recorded for review only."];
      if (summary.hasUnanswered) {
        noticeParts.push("Unanswered offers remain distinct from refusals.");
      }
      if (summary.hasRefused) {
        noticeParts.push("Unaffected items remain available in the remainder.");
      }

      return renderUpdate(buildCurrentView(noticeParts.join(" ")));
    },

    [SERVER_OFFER_LOOP_VIEW_IMPORT_ACTION]: async () => {
      if (stage === "cancelled" && outcome.status === "cancelled") {
        return renderUpdate(
          cancelledView(
            outcome,
            "This import review has already been cancelled.",
          ),
        );
      }
      if (currentPreview === null || activePreviewId === null) {
        return renderUpdate(
          noImportView(hasLoader, "No reviewed import is loaded."),
        );
      }
      stage = "import-review";
      return renderUpdate(buildCurrentView());
    },

    [SERVER_OFFER_LOOP_LOAD_IMPORT_ACTION]: async (values) => {
      if (stage === "cancelled" && outcome.status === "cancelled") {
        return renderUpdate(
          cancelledView(
            outcome,
            "This import review has already been cancelled.",
          ),
        );
      }
      const fixtureId = singleNonblank(values, "fixtureId");
      if (fixtureId === null) {
        return renderUpdate(buildCurrentView("Choose one import fixture."));
      }
      if (options.loadPreview === undefined) {
        return renderUpdate(
          buildCurrentView("No local import loader is configured."),
        );
      }

      loadGeneration += 1;
      const requestGeneration = loadGeneration;
      let nextPreview: ImportPreviewResult;
      try {
        nextPreview = await options.loadPreview(fixtureId);
      } catch {
        if (stage === "cancelled" || requestGeneration !== loadGeneration) {
          return renderUpdate(buildCurrentView());
        }
        return renderUpdate(
          buildCurrentView("The requested import preview could not be loaded."),
        );
      }

      if (stage === "cancelled" || requestGeneration !== loadGeneration) {
        return renderUpdate(buildCurrentView());
      }

      setPreview(nextPreview, "import-review");
      return renderUpdate(buildCurrentView());
    },

    [IMPORT_REVIEW_CONTINUE_ACTION]: async (values) => {
      if (stage === "cancelled" && outcome.status === "cancelled") {
        return renderUpdate(
          cancelledView(
            outcome,
            "This import review has already been cancelled.",
          ),
        );
      }
      if (currentPreview === null || activePreviewId === null) {
        return renderUpdate(
          noImportView(hasLoader, "Load an import preview before continuing."),
        );
      }

      const actionResult = readImportReviewAction(values, currentPreview, {
        previewId: activePreviewId,
      });
      if (actionResult.status === "cancelled") {
        const cancellation = cancelSession();
        return renderUpdate(cancelledView(cancellation));
      }
      if (actionResult.status === "refreshed") {
        return renderUpdate(buildCurrentView(actionResult.message));
      }

      stage = "server-offers";
      return renderUpdate(
        buildCurrentView(
          "Complete import reviewed. Answer each missing server separately below.",
        ),
      );
    },

    [IMPORT_REVIEW_CANCEL_ACTION]: async () => {
      if (stage === "cancelled" && outcome.status === "cancelled") {
        return renderUpdate(
          cancelledView(
            outcome,
            "This import review has already been cancelled.",
          ),
        );
      }
      const cancellation = cancelSession();
      return renderUpdate(cancelledView(cancellation));
    },
  };

  return {
    page: async () => renderPage(buildCurrentView()),
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions,
    getOutcome: () => outcome,
    getStage: () => stage,
    getSummary: () => currentSummary,
    getCurrentPreviewId: () => activePreviewId,
    getRevision: () => revision,
    currentView: () => buildCurrentView(),
  };
}
