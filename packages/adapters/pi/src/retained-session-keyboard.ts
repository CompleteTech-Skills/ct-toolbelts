import {
  findRetained,
  type ItemInSession,
  type NewSessionSupport,
  type RetainedItem,
} from "../../../picker/src/retained-items.ts";
import {
  createScreen,
  type ScreenAction,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export type RetainedSessionIntent = { type: "new-session" } | { type: "close" };

export type RetainedSessionScreen = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(items: readonly ItemInSession[], newSession: NewSessionSupport): void;
};

const RETAINED_ROW_PREFIX = "retained:";
const NEW_SESSION_ACTION = "new-session";

function retainedRows(items: readonly RetainedItem[]): ScreenRow[] {
  return items.map((item) => ({
    id: `${RETAINED_ROW_PREFIX}${item.id}`,
    text: `${item.kind}: ${item.name}`,
    detail: `about ${item.tokens} tokens (estimate) | unloaded, still in context | ${item.id}`,
    selected: false,
  }));
}

export function retainedSessionScreenView(
  items: readonly ItemInSession[],
  newSession: NewSessionSupport,
): ScreenView {
  const retained = findRetained(items);
  const notices = [
    "These unloaded items still use context and count in the load score until a new session starts.",
  ];
  if (!newSession.supported) {
    notices.push(newSession.reason);
    notices.push("Start a new session in your agent.");
  }
  const actions: ScreenAction[] =
    retained.length > 0 && newSession.supported
      ? [
          {
            id: NEW_SESSION_ACTION,
            label: "Start a new session",
            enabled: true,
            confirm: true,
          },
        ]
      : [];
  return {
    title: "Still in the conversation",
    query: "",
    notices: retained.length > 0 ? notices : [],
    rows: retainedRows(retained),
    actions,
  };
}

export function resolveRetainedSessionEvent(
  event: ScreenEvent,
  items: readonly ItemInSession[],
  newSession: NewSessionSupport,
): RetainedSessionIntent | null {
  if (event.type === "close") return { type: "close" };
  if (
    event.type !== "action" ||
    event.actionId !== NEW_SESSION_ACTION ||
    !newSession.supported ||
    findRetained(items).length === 0
  ) {
    return null;
  }
  return { type: "new-session" };
}

export function createRetainedSessionScreen(
  initialItems: readonly ItemInSession[],
  initialNewSession: NewSessionSupport,
  emit: (intent: RetainedSessionIntent) => void,
): RetainedSessionScreen {
  let items = [...initialItems];
  let newSession = initialNewSession;
  const screen = createScreen(
    retainedSessionScreenView(items, newSession),
    (event) => {
      const intent = resolveRetainedSessionEvent(event, items, newSession);
      if (intent !== null) emit(intent);
    },
  );
  return {
    render: (width) => screen.render(width),
    handleInput: (data) => screen.handleInput(data),
    refresh(nextItems, nextNewSession) {
      const nextView = retainedSessionScreenView(nextItems, nextNewSession);
      items = [...nextItems];
      newSession = nextNewSession;
      screen.update(nextView);
    },
  };
}
