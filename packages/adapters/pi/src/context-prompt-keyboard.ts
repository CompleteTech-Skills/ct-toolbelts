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

  return {
    async open(request) {
      return update(await flow.open(request));
    },
    async edit(request) {
      return update(await flow.edit(request));
    },
    async save(value) {
      const active = prompt;
      if (active === undefined) {
        throw new Error("Context keyboard must be opened before use");
      }
      if (!visible) return current();
      const next = await flow.handle({
        action: ["save-context-size"],
        agent: [active.key.agent],
        model: [active.key.model],
        tokens: [value],
      });
      return update(next, next.problem === null ? undefined : value);
    },
    async notSure() {
      const active = prompt;
      if (active === undefined) {
        throw new Error("Context keyboard must be opened before use");
      }
      if (!visible) return current();
      return update(
        await flow.handle({
          action: ["skip-context-size"],
          agent: [active.key.agent],
          model: [active.key.model],
        }),
      );
    },
    close() {
      if (prompt === undefined) return null;
      visible = false;
      return current();
    },
  };
}
