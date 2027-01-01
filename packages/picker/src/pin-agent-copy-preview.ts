import { isAbsolute, resolve } from "node:path";
import {
  openPinStore,
  type PinAgent,
  type PinStore,
  type SavedPin,
} from "../../core/src/pin-store.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

const agents: readonly PinAgent[] = [
  "claude-code",
  "codex",
  "antigravity",
  "pi",
];

export type PinAgentCopyPreviewTarget = {
  belt: string;
  madeIn: PinAgent;
  project: string | null;
  scope: "project" | "every-session";
};

export type PinAgentCopyAgentReview = {
  agent: PinAgent;
  exactPinSaved: boolean;
  effectivelyAvailable: boolean;
  via: "project" | "every-session" | null;
  affectedProjects: string[];
};

export type PinAgentCopyPreview = PickerView & {
  agents: Readonly<Record<PinAgent, PinAgentCopyAgentReview>>;
};

function sameProject(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function memoryStore(pins: readonly SavedPin[]): PinStore {
  const contents = JSON.stringify({ format: 1, pins });
  return openPinStore({
    async read() {
      return contents;
    },
    async replace() {
      throw new Error("Pin copy preview is read-only");
    },
  });
}

function normalizeTarget(
  input: PinAgentCopyPreviewTarget,
): PinAgentCopyPreviewTarget {
  const invalidTarget = "Pin agent copy preview target is invalid";
  if (input === null || typeof input !== "object") {
    throw new TypeError(invalidTarget);
  }
  const { belt, madeIn, project, scope } = input;
  if (
    typeof belt !== "string" ||
    !agents.includes(madeIn) ||
    (project !== null &&
      (typeof project !== "string" ||
        project.includes("\0") ||
        !isAbsolute(project))) ||
    (scope !== "project" && scope !== "every-session")
  ) {
    throw new TypeError(invalidTarget);
  }
  return {
    belt,
    madeIn,
    project: project === null ? null : resolve(project),
    scope,
  };
}

function scopeDescription(target: PinAgentCopyPreviewTarget): string {
  return target.scope === "every-session"
    ? "every session"
    : target.project === null
      ? "this project (unavailable)"
      : `this project (${target.project})`;
}

function statusText(review: PinAgentCopyAgentReview): string {
  if (review.exactPinSaved) return "Identical pin already saved.";
  if (review.effectivelyAvailable && review.via === "every-session") {
    return "Already available through an every-session pin; this exact project pin is not saved.";
  }
  if (review.effectivelyAvailable) return "Identical pin already saved.";
  return "Not currently available for this scope.";
}

/** Compare the proposed pin with a fresh snapshot and return a review view only. */
export async function pinAgentCopyPreview(
  store: PinStore,
  input: PinAgentCopyPreviewTarget,
): Promise<PinAgentCopyPreview> {
  const target = normalizeTarget(input);
  const selectedProject = target.scope === "project" ? target.project : null;
  const pins = await store.list();
  const snapshot = memoryStore(pins);
  const reviews = {} as Record<PinAgent, PinAgentCopyAgentReview>;

  for (const agent of agents) {
    const exactPinSaved =
      !(target.scope === "project" && target.project === null) &&
      pins.some(
        (pin) =>
          pin.belt === target.belt &&
          pin.agent === agent &&
          sameProject(pin.project, selectedProject),
      );
    const available = await snapshot.forSession(agent, selectedProject);
    const effectivelyAvailable = available.includes(target.belt);
    const via: PinAgentCopyAgentReview["via"] = !effectivelyAvailable
      ? null
      : exactPinSaved
        ? target.scope
        : "every-session";
    const affectedProjects =
      target.scope === "every-session"
        ? [
            ...new Set(
              pins
                .filter((pin) => pin.agent === agent && pin.project !== null)
                .map((pin) => pin.project!),
            ),
          ].filter((project) => !sameProject(project, target.project))
        : [];
    reviews[agent] = {
      agent,
      exactPinSaved,
      effectivelyAvailable,
      via,
      affectedProjects,
    };
  }

  const body: ViewNode[] = [
    el(
      "p",
      {},
      `Review pin for ${target.belt} — ${scopeDescription(target)}. No pin has been saved.`,
    ),
    el("h2", {}, "Current availability by agent"),
  ];
  for (const agent of agents) {
    const review = reviews[agent];
    body.push(
      el(
        "section",
        {},
        el("h3", {}, agent),
        el("p", {}, statusText(review)),
        ...(review.affectedProjects.length > 0
          ? [
              el(
                "p",
                {},
                "Other known projects affected by an every-session choice: ",
                review.affectedProjects.join(", "),
              ),
            ]
          : []),
      ),
    );
  }
  if (target.scope === "every-session") {
    body.push(
      el(
        "p",
        {},
        "An every-session choice also applies to projectless sessions and projects not listed in current pins.",
      ),
    );
  }
  body.push(el("h2", {}, "Additional agents"));
  body.push(
    el(
      "fieldset",
      {},
      el("legend", {}, "Choose agents for an additional copy"),
      ...agents
        .filter((agent) => agent !== target.madeIn)
        .map((agent) =>
          el(
            "label",
            {},
            el("input", { type: "checkbox", name: "alsoIn", value: agent }),
            ` ${agent}`,
          ),
        ),
    ),
  );
  return {
    title: "Review pin for additional agents",
    body,
    announcement: "Pin scope review. No pin has been saved.",
    agents: reviews,
  };
}
