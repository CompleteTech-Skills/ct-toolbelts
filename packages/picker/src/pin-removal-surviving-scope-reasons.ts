import { resolve } from "node:path";
import {
  openPinStore,
  type PinAgent,
  type PinStore,
  type SavedPin,
} from "../../core/src/pin-store.ts";
import {
  previewPinEffectiveScope,
  type PinEffectiveScope,
} from "./pin-effective-scope.ts";
import {
  previewPinRemovalSequence,
  type PinRemovalSequenceInput,
  type PinRemovalSequenceStep,
} from "./pin-removal-sequence-preview.ts";

export type PinRemovalSurvivingScopeChange =
  | "unchanged"
  | "every-session-to-project"
  | "project-to-every-session"
  | "lost"
  | "gained";

export type PinRemovalSurvivingScopeContext = {
  agent: PinAgent;
  project: string | null;
  beforeScopes: PinEffectiveScope["remainingScopes"];
  afterScopes: PinEffectiveScope["remainingScopes"];
  change: PinRemovalSurvivingScopeChange;
};

export type PinRemovalSurvivingScopeStep = {
  sequence: PinRemovalSequenceStep;
  contexts: PinRemovalSurvivingScopeContext[];
};

export type PinRemovalSurvivingScopeReasons = {
  sequence: Awaited<ReturnType<typeof previewPinRemovalSequence>>;
  steps: PinRemovalSurvivingScopeStep[];
};

function memoryStore(pins: readonly SavedPin[]): PinStore {
  let contents = JSON.stringify({ format: 1, pins });
  return openPinStore({
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  });
}

function source(
  scopes: PinEffectiveScope["remainingScopes"],
): "none" | "every-session" | "project" | "both" {
  const everySession = scopes.some(({ kind }) => kind === "every-session");
  const project = scopes.some(({ kind }) => kind === "project");
  if (everySession && project) return "both";
  if (everySession) return "every-session";
  if (project) return "project";
  return "none";
}

function change(
  before: PinEffectiveScope["remainingScopes"],
  after: PinEffectiveScope["remainingScopes"],
): PinRemovalSurvivingScopeChange {
  const previous = source(before);
  const next = source(after);
  if (previous === next) return "unchanged";
  if (next === "none") return "lost";
  if (previous === "none") return "gained";
  if (
    (previous === "every-session" || previous === "both") &&
    next === "project"
  ) {
    return "every-session-to-project";
  }
  if (
    (previous === "project" || previous === "both") &&
    next === "every-session"
  ) {
    return "project-to-every-session";
  }
  return "unchanged";
}

function scopesFor(
  pins: readonly SavedPin[],
  belt: string,
  agent: PinAgent,
  project: string | null,
): PinEffectiveScope["remainingScopes"] {
  return pins
    .filter(
      (pin) =>
        pin.belt === belt &&
        pin.agent === agent &&
        (pin.project === null ||
          (project !== null &&
            (process.platform === "win32"
              ? resolve(pin.project).toLowerCase() ===
                resolve(project).toLowerCase()
              : resolve(pin.project) === resolve(project)))),
    )
    .map((pin) =>
      pin.project === null
        ? { kind: "every-session", project: null }
        : { kind: "project", project: pin.project },
    );
}

/** Explain the applicable pin scopes before and after each proposed removal. */
export async function previewPinRemovalSurvivingScopeReasons(
  input: PinRemovalSequenceInput,
): Promise<PinRemovalSurvivingScopeReasons> {
  const sequence = await previewPinRemovalSequence(input);
  let currentPins = await input.store.list();
  const steps: PinRemovalSurvivingScopeStep[] = [];

  for (const [index, selection] of input.removals.entries()) {
    const nextStore = memoryStore(currentPins);
    const contexts: PinRemovalSurvivingScopeContext[] = [];
    for (const session of sequence.sessions) {
      const beforeScopes = scopesFor(
        currentPins,
        input.belt,
        session.agent,
        session.project,
      );
      const effective = await previewPinEffectiveScope({
        pins: currentPins,
        agent: session.agent,
        project: session.project,
        removing: selection,
      });
      const afterScopes =
        effective.belts.find(({ belt }) => belt === input.belt)
          ?.remainingScopes ?? [];
      contexts.push({
        agent: session.agent,
        project: session.project,
        beforeScopes,
        afterScopes,
        change: change(beforeScopes, afterScopes),
      });
    }
    await nextStore.unpin(selection);
    currentPins = await nextStore.list();
    steps.push({ sequence: sequence.steps[index], contexts });
  }

  return { sequence, steps };
}
