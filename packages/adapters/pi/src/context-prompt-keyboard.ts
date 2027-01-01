import type {
  ContextPromptFlow,
  ContextPromptRequest,
  ContextPromptState,
} from "../../../picker/src/context-prompt-flow.ts";

export type PiContextPromptKeyboardView = {
  agent: string;
  model: string;
  tokens: string;
  estimateLabel: string;
  problem: string | null;
  actions: readonly ["save", "not-sure", "close"];
};

export type PiContextPromptKeyboardState = {
  prompt: ContextPromptState;
  visible: boolean;
  view: PiContextPromptKeyboardView | null;
};

export type PiContextPromptKeyboard = {
  open(request: ContextPromptRequest): Promise<PiContextPromptKeyboardState>;
  edit(request?: ContextPromptRequest): Promise<PiContextPromptKeyboardState>;
  save(tokens: string): Promise<PiContextPromptKeyboardState>;
  notSure(): Promise<PiContextPromptKeyboardState>;
  close(): PiContextPromptKeyboardState | null;
};

const actions = ["save", "not-sure", "close"] as const;

function keyboardView(
  prompt: ContextPromptState,
  tokens: string,
  visible: boolean,
): PiContextPromptKeyboardView | null {
  if (!visible) return null;
  return {
    agent: prompt.key.agent,
    model: prompt.key.model,
    tokens,
    estimateLabel: prompt.freeSpaceLabel,
    problem: prompt.problem,
    actions,
  };
}

export function createPiContextPromptKeyboard(
  flow: ContextPromptFlow,
): PiContextPromptKeyboard {
  let prompt: ContextPromptState | undefined;
  let tokens = "";
  let visible = false;
  let generation = 0;
  let displayedGeneration = 0;
  let pending: Promise<unknown> = Promise.resolve();

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation);
    pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function current(): PiContextPromptKeyboardState {
    if (prompt === undefined) {
      throw new Error("Context keyboard must be opened before use");
    }
    return {
      prompt,
      visible,
      view: keyboardView(prompt, tokens, visible),
    };
  }

  function update(next: ContextPromptState, draft?: string) {
    prompt = next;
    visible = next.view !== null;
    tokens =
      draft ?? (next.saved.state === "set" ? String(next.saved.tokens) : "");
    return current();
  }

  function dismissed(next: ContextPromptState): PiContextPromptKeyboardState {
    return { prompt: next, visible: false, view: null };
  }

  function submit(
    action: "save-context-size" | "skip-context-size",
    value?: string,
  ) {
    // Capture the displayed form before joining the queue. An earlier open
    // or edit can finish before this operation gets to run.
    const owner = displayedGeneration;
    const editId = prompt?.view?.editId;
    return enqueue(async () => {
      if (prompt === undefined) {
        throw new Error("Context keyboard must be opened before use");
      }
      if (!visible || owner !== displayedGeneration) return current();
      const started = generation;
      const values = {
        action: [action],
        agent: [prompt.key.agent],
        model: [prompt.key.model],
        ...(editId === undefined ? {} : { editId: [editId] }),
        ...(value === undefined ? {} : { tokens: [value] }),
      };
      const next = flow.validate(values) ?? (await flow.handle(values));
      if (started !== generation) return current();
      const draft =
        next.view?.editId === editId ? value : next.view?.attempted?.value;
      return update(next, next.problem === null ? undefined : draft);
    });
  }

  return {
    open(request) {
      const started = ++generation;
      return enqueue(async () => {
        const next = await flow.open(request);
        if (started !== generation) return dismissed(next);
        displayedGeneration = started;
        return update(next);
      });
    },
    edit(request) {
      const started = ++generation;
      return enqueue(async () => {
        const next = await flow.edit(request);
        if (started !== generation) return dismissed(next);
        displayedGeneration = started;
        return update(next);
      });
    },
    save(value) {
      return submit("save-context-size", value);
    },
    notSure() {
      return submit("skip-context-size");
    },
    close() {
      generation += 1;
      if (prompt === undefined) return null;
      visible = false;
      return current();
    },
  };
}
