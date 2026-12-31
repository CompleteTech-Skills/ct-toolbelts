import { applyProjectHint, planProjectHint } from "./search-guidance.ts";

export interface ProjectHintTextStore {
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
}

export type ProjectHintOfferPlan = Extract<
  ReturnType<typeof planProjectHint>,
  { status: "offer" }
>;

export type ProjectHintOffer = {
  status: "offer";
  line: string;
  preview: string;
  current: string | null;
  plan: ProjectHintOfferPlan;
};

export type ProjectHintReviewStart =
  | ProjectHintOffer
  | { status: "present"; current: string | null }
  | { status: "read-failed"; stage: "preview"; error: unknown };

export type ProjectHintReviewResult =
  | { status: "written"; line: string; result: string }
  | { status: "declined"; line: string; current: string | null }
  | { status: "changed"; offer: ProjectHintOffer }
  | { status: "present"; current: string | null }
  | {
      status: "read-failed";
      stage: "recheck";
      error: unknown;
      offer: ProjectHintOffer;
    }
  | {
      status: "write-failed";
      error: unknown;
      offer: ProjectHintOffer;
    };

function toOffer(
  current: string | null,
  plan: ProjectHintOfferPlan,
): ProjectHintOffer {
  return {
    status: "offer",
    line: plan.line,
    preview: plan.result,
    current,
    plan,
  };
}

export async function startProjectHintReview(
  store: ProjectHintTextStore,
): Promise<ProjectHintReviewStart> {
  let current: string | null;
  try {
    current = await store.read();
  } catch (error) {
    return { status: "read-failed", stage: "preview", error };
  }

  const plan = planProjectHint(current);
  if (plan.status === "present") {
    return { status: "present", current };
  }

  return toOffer(current, plan);
}

export async function decideProjectHintReview(o: {
  store: ProjectHintTextStore;
  offer: ProjectHintOffer;
  answer: unknown;
}): Promise<ProjectHintReviewResult> {
  const progress: { phase: "idle" | "read" | "write"; latest: string | null } =
    {
      phase: "idle",
      latest: null,
    };

  let outcome: "written" | "not-written" | "changed";
  try {
    outcome = await applyProjectHint({
      answer: o.answer,
      plan: o.offer.plan,
      current: o.offer.current,
      async read() {
        progress.phase = "read";
        const value = await o.store.read();
        progress.latest = value;
        return value;
      },
      async write(text) {
        progress.phase = "write";
        await o.store.write(text);
      },
    });
  } catch (error) {
    if (progress.phase === "write") {
      return { status: "write-failed", error, offer: o.offer };
    }
    return {
      status: "read-failed",
      stage: "recheck",
      error,
      offer: o.offer,
    };
  }

  if (outcome === "written") {
    return {
      status: "written",
      line: o.offer.line,
      result: o.offer.preview,
    };
  }

  if (outcome === "not-written") {
    return {
      status: "declined",
      line: o.offer.line,
      current: o.offer.current,
    };
  }

  const nextPlan = planProjectHint(progress.latest);
  if (nextPlan.status === "present") {
    return { status: "present", current: progress.latest };
  }

  return { status: "changed", offer: toOffer(progress.latest, nextPlan) };
}
