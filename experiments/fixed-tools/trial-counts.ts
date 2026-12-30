/** Offline counts for fixed-tool trial logs. The input is always in memory. */

export type EvidenceType = "scripted" | "synthetic" | "real";
export type Scenario =
  "belt" | "single-item" | "unload" | "unprompted-search" | "no-hint";

export type BeltLogMessage = {
  direction: "in" | "out";
  message: {
    id?: string | number;
    method?: string;
    params?: Record<string, unknown>;
    result?: {
      isError?: boolean;
      content?: { type?: string; text?: string }[];
    };
    error?: unknown;
  };
};

export type Trial = {
  id: string;
  agent: string;
  agentVersion: string;
  model: string;
  modelVersion: string;
  scenario: Scenario;
  evidenceType: EvidenceType;
  completed: boolean;
  messages: BeltLogMessage[];
};

export type TrialGroup = {
  agent: string;
  agentVersion: string;
  model: string;
  modelVersion: string;
  scenario: Scenario;
  evidenceType: EvidenceType;
  passes: number;
  completed: number;
  searchAttempts: number;
  successfulBeltLoads: number;
  successfulItemLoads: number;
  successfulUnloads: number;
};

export type IncompleteTrial = Pick<
  Trial,
  | "id"
  | "agent"
  | "agentVersion"
  | "model"
  | "modelVersion"
  | "scenario"
  | "evidenceType"
>;

export type TrialCounts = {
  groups: TrialGroup[];
  incomplete: IncompleteTrial[];
};

type Call = {
  name: string;
  target: string;
  successful: boolean;
};

function requestId(message: BeltLogMessage["message"]): string | undefined {
  return message.id === undefined
    ? undefined
    : `${typeof message.id}:${message.id}`;
}

function callsFor(trial: Trial): Call[] {
  const calls: Call[] = [];
  const pending = new Map<string, (Call | undefined)[]>();
  for (const record of trial.messages) {
    const message = record.message;
    const id = requestId(message);
    if (id === undefined) continue;

    if (record.direction === "in") {
      let call: Call | undefined;
      if (message.method === "tools/call") {
        const params = message.params ?? {};
        call = {
          name: String(params.name ?? ""),
          target: String(
            (params.arguments as Record<string, unknown> | undefined)?.name ??
              "",
          ),
          successful: false,
        };
        calls.push(call);
      }
      const requests = pending.get(id) ?? [];
      requests.push(call);
      pending.set(id, requests);
      continue;
    }

    const requests = pending.get(id);
    const call = requests?.shift();
    if (requests?.length === 0) pending.delete(id);
    if (call) {
      call.successful =
        message.result !== undefined &&
        message.result.isError !== true &&
        message.error === undefined;
    }
  }
  return calls;
}

function passed(scenario: Scenario, calls: Call[]): boolean {
  switch (scenario) {
    case "belt":
      return calls.some(
        (call) =>
          call.name === "load" &&
          call.target === "report-kit" &&
          call.successful,
      );
    case "single-item":
      return calls.some(
        (call) =>
          call.name === "load" &&
          call.target === "ticket_status" &&
          call.successful,
      );
    case "unload":
      return calls.some((call) => call.name === "unload" && call.successful);
    case "unprompted-search":
      return calls.some((call) => call.name === "search");
    case "no-hint":
      return !calls.some((call) => call.name === "search");
  }
}

export function countTrials(trials: readonly Trial[]): TrialCounts {
  const groups = new Map<string, TrialGroup>();
  const incomplete: IncompleteTrial[] = [];

  for (const trial of trials) {
    if (!trial.completed) {
      incomplete.push({
        id: trial.id,
        agent: trial.agent,
        agentVersion: trial.agentVersion,
        model: trial.model,
        modelVersion: trial.modelVersion,
        scenario: trial.scenario,
        evidenceType: trial.evidenceType,
      });
      continue;
    }

    const key = JSON.stringify([
      trial.agent,
      trial.agentVersion,
      trial.model,
      trial.modelVersion,
      trial.scenario,
      trial.evidenceType,
    ]);
    let group = groups.get(key);
    if (!group) {
      group = {
        agent: trial.agent,
        agentVersion: trial.agentVersion,
        model: trial.model,
        modelVersion: trial.modelVersion,
        scenario: trial.scenario,
        evidenceType: trial.evidenceType,
        passes: 0,
        completed: 0,
        searchAttempts: 0,
        successfulBeltLoads: 0,
        successfulItemLoads: 0,
        successfulUnloads: 0,
      };
      groups.set(key, group);
    }

    const calls = callsFor(trial);
    group.completed += 1;
    if (passed(trial.scenario, calls)) group.passes += 1;
    group.searchAttempts += calls.filter(
      (call) => call.name === "search",
    ).length;
    group.successfulBeltLoads += calls.filter(
      (call) =>
        call.name === "load" && call.target === "report-kit" && call.successful,
    ).length;
    group.successfulItemLoads += calls.filter(
      (call) =>
        call.name === "load" && call.target !== "report-kit" && call.successful,
    ).length;
    group.successfulUnloads += calls.filter(
      (call) => call.name === "unload" && call.successful,
    ).length;
  }

  return { groups: [...groups.values()], incomplete };
}
