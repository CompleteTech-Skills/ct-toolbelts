import { buildSaveQuestion } from "./save-question.ts";
import type { SaveCandidate, SaveQuestion } from "./save-question.ts";
import type { SaveMemory, SaveReason } from "./save-question-timing.ts";
import type {
  ItemRef,
  NewSessionEvent,
  SessionEvent,
} from "./session-events.ts";

export type SessionEventStore = {
  record(event: NewSessionEvent): Promise<SessionEvent | null>;
  list(): readonly SessionEvent[];
};

export type SaveQuestionPresenter = (
  question: SaveQuestion,
  eligibleItems: readonly ItemRef[],
) =>
  | unknown
  | SaveQuestionPresentationFailure
  | Promise<unknown | SaveQuestionPresentationFailure>;

/** Return this only when the presenter knows the question was never displayed. */
export const SAVE_QUESTION_NOT_DISPLAYED = Object.freeze({
  status: "not-displayed",
} as const);

export type SaveQuestionPresentationFailure =
  typeof SAVE_QUESTION_NOT_DISPLAYED;

export type SaveAnswerHandler = (
  question: SaveQuestion,
  answer: unknown,
) => void | Promise<void>;

export type RoundSaveOutcome =
  | { status: "skipped"; reason: SaveReason }
  | { status: "not-displayed"; items: ItemRef[] }
  | { status: "presented"; items: ItemRef[]; optedOut: boolean };

export type RoundSaveCoordinatorOptions = {
  project: string;
  events: SessionEventStore;
  memory: SaveMemory;
  beltItems: () => readonly ItemRef[] | Promise<readonly ItemRef[]>;
  candidates: () =>
    readonly SaveCandidate[] | Promise<readonly SaveCandidate[]>;
  takenNames?: () => readonly string[] | Promise<readonly string[]>;
  job?: () => string | undefined | Promise<string | undefined>;
  afterRounds?: number;
  present: SaveQuestionPresenter;
  onAnswer?: SaveAnswerHandler;
};

export type RoundSaveCoordinator = SessionEventStore & {
  check(): Promise<RoundSaveOutcome>;
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function sameRefSet(a: readonly ItemRef[], b: readonly ItemRef[]): boolean {
  const left = new Set(a.map(refKey));
  const right = new Set(b.map(refKey));
  if (left.size !== right.size) return false;
  for (const key of left) {
    if (!right.has(key)) return false;
  }
  return true;
}

function isExplicitOptOut(answer: unknown): boolean {
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) {
    return false;
  }
  return (answer as Record<string, unknown>).choice === "never-in-project";
}

function matchCandidates(
  eligible: readonly ItemRef[],
  available: readonly SaveCandidate[],
): SaveCandidate[] {
  const byKey = new Map<string, SaveCandidate>();
  for (const candidate of available) {
    const key = refKey(candidate.ref);
    if (!byKey.has(key)) {
      byKey.set(key, candidate);
    }
  }
  const matched: SaveCandidate[] = [];
  const seen = new Set<string>();
  for (const ref of eligible) {
    const key = refKey(ref);
    if (seen.has(key)) continue;
    const candidate = byKey.get(key);
    if (!candidate) continue;
    seen.add(key);
    matched.push(candidate);
  }
  return matched;
}

/**
 * Coordinate completed round records with SaveMemory and an injectable
 * question presenter. Belt writes are left to the caller's onAnswer handler.
 */
export function createRoundSaveCoordinator(
  options: RoundSaveCoordinatorOptions,
): RoundSaveCoordinator {
  if (typeof options.project !== "string" || options.project.trim() === "") {
    throw new TypeError("Project must be a non-empty string");
  }

  let checkQueue: Promise<void> = Promise.resolve();
  let pendingPresentation:
    { question: SaveQuestion; items: ItemRef[] } | undefined;

  async function evaluate(): Promise<RoundSaveOutcome> {
    const events = options.events.list();
    const beltItems = await options.beltItems();
    const decision = await options.memory.shouldAsk({
      project: options.project,
      events,
      beltItems,
      ...(options.afterRounds !== undefined
        ? { afterRounds: options.afterRounds }
        : {}),
    });

    const retryPending =
      pendingPresentation !== undefined &&
      (decision.ask || decision.reason === "already-asked") &&
      sameRefSet(decision.items, pendingPresentation.items);
    if (!decision.ask && !retryPending) {
      if (decision.reason !== "memory-unreadable") {
        pendingPresentation = undefined;
      }
      return { status: "skipped", reason: decision.reason };
    }

    const available = await options.candidates();
    const matched = matchCandidates(decision.items, available);
    if (matched.length < 2 || matched.length !== decision.items.length) {
      return { status: "skipped", reason: "too-few" };
    }

    const takenNames = options.takenNames ? await options.takenNames() : [];
    const job = options.job ? await options.job() : undefined;

    // Recheck eligibility against current belt membership before claiming.
    // A belt arriving or changing while preparation was pending can cover
    // previously individual items or alter the remaining eligible set.
    const currentBeltItems = await options.beltItems();
    let currentDecision = decision;
    let currentMatched = matched;
    if (!sameRefSet(beltItems, currentBeltItems)) {
      currentDecision = await options.memory.shouldAsk({
        project: options.project,
        events,
        beltItems: currentBeltItems,
        ...(options.afterRounds !== undefined
          ? { afterRounds: options.afterRounds }
          : {}),
      });
      if (!currentDecision.ask) {
        return { status: "skipped", reason: currentDecision.reason };
      }
      const refreshedCandidates = await options.candidates();
      currentMatched = matchCandidates(
        currentDecision.items,
        refreshedCandidates,
      );
      if (
        currentMatched.length < 2 ||
        currentMatched.length !== currentDecision.items.length
      ) {
        return { status: "skipped", reason: "too-few" };
      }
    }

    const eligibleItems = currentMatched.map((candidate) => candidate.ref);

    let retrySameQuestion =
      pendingPresentation !== undefined &&
      currentDecision.reason === "already-asked" &&
      sameRefSet(eligibleItems, pendingPresentation.items);
    if (retrySameQuestion) {
      const retryDecision = await options.memory.shouldAsk({
        project: options.project,
        events,
        beltItems: currentBeltItems,
        ...(options.afterRounds !== undefined
          ? { afterRounds: options.afterRounds }
          : {}),
      });
      if (
        retryDecision.reason === "opted-out" ||
        retryDecision.reason === "memory-unreadable"
      ) {
        return { status: "skipped", reason: retryDecision.reason };
      }
      if (retryDecision.reason === "ask") {
        retrySameQuestion = false;
      } else if (retryDecision.reason !== "already-asked") {
        return { status: "skipped", reason: retryDecision.reason };
      }
    }
    const question =
      retrySameQuestion && pendingPresentation
        ? pendingPresentation.question
        : buildSaveQuestion({
            candidates: currentMatched,
            events,
            takenNames,
            ...(job !== undefined ? { job } : {}),
          });
    const previousPending = pendingPresentation;
    pendingPresentation = undefined;

    // Claim only after preparation succeeds. A failed lookup must leave this
    // eligible set available for a retry.
    if (options.memory.claimAsk) {
      const claim = await options.memory.claimAsk(
        options.project,
        eligibleItems,
      );
      if (
        !claim.claimed &&
        !(retrySameQuestion && claim.reason === "already-asked")
      ) {
        if (
          claim.reason === "memory-unreadable" &&
          previousPending !== undefined &&
          sameRefSet(previousPending.items, eligibleItems)
        ) {
          pendingPresentation = previousPending;
        }
        return { status: "skipped", reason: claim.reason };
      }
    } else if (!retrySameQuestion) {
      await options.memory.markAsked(options.project, eligibleItems);
    }

    const answer = await options.present(question, eligibleItems);
    if (answer === SAVE_QUESTION_NOT_DISPLAYED) {
      pendingPresentation = { question, items: eligibleItems };
      return { status: "not-displayed", items: eligibleItems };
    }
    pendingPresentation = undefined;
    const optedOut = isExplicitOptOut(answer);
    if (optedOut) {
      await options.memory.optOut(options.project);
    }
    if (options.onAnswer) {
      await options.onAnswer(question, answer);
    }

    return { status: "presented", items: eligibleItems, optedOut };
  }

  function check(): Promise<RoundSaveOutcome> {
    const task = checkQueue.then(() => evaluate());
    checkQueue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  return {
    async record(event: NewSessionEvent): Promise<SessionEvent | null> {
      const recorded = await options.events.record(event);
      if (recorded !== null && recorded.type === "round-end") {
        await check();
      }
      return recorded;
    },
    list(): readonly SessionEvent[] {
      return options.events.list();
    },
    check,
  };
}
