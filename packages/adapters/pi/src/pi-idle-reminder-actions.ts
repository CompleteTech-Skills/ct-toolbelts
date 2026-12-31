import type { ActionValues } from "../../../picker/src/picker-view.ts";
import {
  startReminderIdleDelivery,
  type ReminderIdleDeliveryOptions,
} from "../../../picker/src/reminder-idle-delivery.ts";
import {
  repoPage,
  type ReminderMessage,
} from "../../../picker/src/star-reminder-view.ts";
import { createScreen, type ScreenView } from "./screen.ts";

export type PiIdleReminderScreen = Pick<
  ReturnType<typeof createScreen>,
  "render" | "handleInput"
>;

export type PiIdleReminderOptions = Omit<
  ReminderIdleDeliveryOptions,
  "show"
> & {
  /** Mount in the Pi terminal only. A null screen dismisses the reminder. */
  onScreenChange(screen: PiIdleReminderScreen | null): void | Promise<void>;
  openDestination(url: string): void | Promise<void>;
};

function reminderView(title: string, message: ReminderMessage): ScreenView {
  return {
    title,
    query: "",
    notices: [message.text],
    rows: [
      {
        id: "repository",
        text: message.repo,
        detail: "Opens separately on GitHub",
        selected: false,
      },
    ],
    actions: [
      { id: "star", label: title, enabled: true, confirm: false },
      { id: "not-now", label: "Not now", enabled: true, confirm: false },
      {
        id: "never",
        label: "Don't ask again",
        enabled: true,
        confirm: false,
      },
    ],
  };
}

/** The host signals work resumption with markWorkStarted and disposes on exit. */
export function startPiIdleReminderActions(options: PiIdleReminderOptions) {
  const { onScreenChange, openDestination, getMessage, onError } = options;
  let active: PiIdleReminderScreen | null = null;

  function report(error: unknown): void {
    try {
      onError?.(error);
    } catch {
      // An optional reminder must not interrupt the session.
    }
  }

  function dismiss(values?: ActionValues): void {
    if (!active) return;
    active = null;
    // The host may dispose synchronously when it unmounts the screen.
    if (values) void delivery.handleAnswer(values).catch(report);
    try {
      void Promise.resolve(onScreenChange(null)).catch(report);
    } catch (error) {
      report(error);
    }
  }

  const delivery = startReminderIdleDelivery({
    ...options,
    async getMessage() {
      // Keep the destination and both answers bound to the same snapshot.
      const message = await getMessage();
      return message && { ...message };
    },
    async show(view, message) {
      const destination = repoPage(message.repo);
      let opening = false;
      async function open(): Promise<void> {
        if (opening) return;
        opening = true;
        try {
          await openDestination(destination);
        } catch (error) {
          report(error);
        } finally {
          opening = false;
        }
      }

      const keyboard = createScreen(
        reminderView(view.title, message),
        (event) => {
          if (event.type === "close") {
            dismiss();
          } else if (event.type === "action") {
            if (event.actionId === "star") {
              void open();
            } else {
              dismiss({ message: [message.id], answer: [event.actionId] });
            }
          }
        },
      );

      // A host may retain an old screen across dismissal or replacement.
      const screen: PiIdleReminderScreen = {
        render: (width) => (active === screen ? keyboard.render(width) : []),
        handleInput(data) {
          if (active === screen) keyboard.handleInput(data);
        },
      };
      active = screen;
      try {
        await onScreenChange(screen);
      } catch (error) {
        if (active === screen) dismiss();
        throw error;
      }
    },
  });

  return {
    subscribed: delivery.subscribed,
    ...(!delivery.subscribed && { reason: delivery.reason }),
    markWorkStarted() {
      delivery.markWorkStarted();
      dismiss();
    },
    dispose() {
      const disposed = delivery.dispose();
      dismiss();
      return disposed;
    },
  };
}
