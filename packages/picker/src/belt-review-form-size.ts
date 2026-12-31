import { createHash, randomBytes } from "node:crypto";
import type { ChangedItem } from "../../core/src/update-notice.ts";
import { beltApprovalView, sortForApproval } from "./belt-approval.ts";
import type {
  ApprovalItem,
  ApprovalOrigin,
  ApprovalRequest,
} from "./belt-approval.ts";
import type { NoticeReviewBinding } from "./notice-review-binding.ts";
import { el } from "./picker-view.ts";
import type {
  ActionValues,
  PickerView,
  ViewElement,
  ViewNode,
} from "./picker-view.ts";

export const PICKER_FORM_LIMIT_BYTES = 64 * 1024;
export const COMPACT_APPROVE_ACTION = "approve-belt";
export const REFUSE_BELT_ACTION = "refuse-belt";
export const DEFAULT_REVIEW_TTL_MS = 15 * 60 * 1000;

const CHANGED_MESSAGE = "The list changed and must be read again.";
const EXPIRED_MESSAGE = "This review expired and must be read again.";
const MISSING_MESSAGE = "This review is not active and must be read again.";
const OVERSIZE_MESSAGE = "This form submission exceeds the size limit.";

type SnapshotOrigin =
  | { readonly kind: "skill"; readonly repo: string; readonly path: string }
  | { readonly kind: "tool"; readonly server: string }
  | null;

type SnapshotItem = {
  readonly id: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly version: string;
  readonly provider: string | null;
  readonly trust: string;
  readonly flags: readonly string[];
  readonly decision: {
    readonly outcome: ApprovalItem["decision"]["outcome"];
    readonly reason: string;
    readonly requiresHumanApproval: boolean;
  };
  readonly origin: SnapshotOrigin;
};

type RequestSnapshot = {
  readonly requestId: string;
  readonly belt: string;
  readonly items: readonly SnapshotItem[];
};

type StoredReview = {
  readonly token: string;
  readonly requestId: string;
  readonly canonical: string;
  readonly digest: string;
  readonly expiresAt: number;
};

export type CompactBeltReviewFailureReason =
  "missing" | "expired" | "changed" | "duplicate-id" | "oversize";

export type CompactBeltReviewReadResult =
  | { ok: true; approved: { id: string; version: string }[] }
  | { ok: false; reason: CompactBeltReviewFailureReason; message: string };

export type CompactBeltReviewRefusalResult =
  | { ok: true; refused: true; requestId: string }
  | { ok: false; message: string };

export type CompactBeltReviewOpenResult = {
  view: PickerView;
  snapshotToken: string | null;
  formBytes: number;
  legacyFormBytes: number;
};

export type CompactBeltReviewOptions = {
  ttlMs?: number;
  now?: () => number;
  maxFormBytes?: number;
  randomToken?: () => string;
};

export type CompactBeltReviewAdapter = {
  open(
    request: ApprovalRequest,
    choices?: readonly ViewNode[],
    details?: ReadonlyMap<string, ChangedItem> | NoticeReviewBinding,
  ): CompactBeltReviewOpenResult;
  read(
    values: ActionValues,
    current: ApprovalRequest,
  ): CompactBeltReviewReadResult;
  refuse(
    values: ActionValues,
    current: ApprovalRequest,
  ): CompactBeltReviewRefusalResult;
  invalidate(token: string): boolean;
  activeCount(): number;
};

function freezeOrigin(origin: ApprovalOrigin | undefined): SnapshotOrigin {
  if (origin === undefined) return null;
  if (origin.kind === "skill") {
    return Object.freeze({
      kind: "skill" as const,
      repo: origin.repo,
      path: origin.path,
    });
  }
  return Object.freeze({
    kind: "tool" as const,
    server: origin.server,
  });
}

function snapshotItem(item: ApprovalItem): SnapshotItem {
  return Object.freeze({
    id: item.id,
    kind: item.kind,
    name: item.name,
    version: item.version,
    provider: item.provider,
    trust: item.trust,
    flags: Object.freeze([...item.flags]),
    decision: Object.freeze({
      outcome: item.decision.outcome,
      reason: item.decision.reason,
      requiresHumanApproval: item.decision.requiresHumanApproval,
    }),
    origin: freezeOrigin(item.origin),
  });
}

function snapshotOf(request: ApprovalRequest): RequestSnapshot {
  return Object.freeze({
    requestId: request.requestId,
    belt: request.belt,
    items: Object.freeze(request.items.map(snapshotItem)),
  });
}

function canonicalOf(snapshot: RequestSnapshot): string {
  return JSON.stringify(snapshot);
}

function digestOf(canonical: string): string {
  return createHash("sha256").update(canonical).digest("hex");
}

function hasDuplicateIds(items: readonly { readonly id: string }[]): boolean {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) return true;
    seen.add(item.id);
  }
  return false;
}

/** Measure exact UTF-8 byte length of application/x-www-form-urlencoded values. */
export function measureFormBytes(values: ActionValues): number {
  const params = new URLSearchParams();
  for (const [key, list] of Object.entries(values)) {
    for (const value of list) {
      params.append(key, value);
    }
  }
  return Buffer.byteLength(params.toString(), "utf8");
}

/** Build the legacy approve-belt form values that repeat every ask item ID and version. */
export function legacyApprovalFormValues(
  request: ApprovalRequest,
): ActionValues {
  const { ask } = sortForApproval(request.items);
  return {
    action: [COMPACT_APPROVE_ACTION],
    request: [request.requestId],
    item: ask.map((item) => JSON.stringify([item.id, item.version])),
  };
}

/** Build the compact approve-belt form values bound to one snapshot token. */
export function compactApprovalFormValues(
  requestId: string,
  snapshotToken: string,
): ActionValues {
  return {
    action: [COMPACT_APPROVE_ACTION],
    request: [requestId],
    snapshot: [snapshotToken],
  };
}

function isHiddenInput(node: ViewNode, name: string): boolean {
  return (
    typeof node !== "string" &&
    node.tag === "input" &&
    node.attrs.type === "hidden" &&
    node.attrs.name === name
  );
}

function isApproveForm(node: ViewNode): node is ViewElement {
  return (
    typeof node !== "string" &&
    node.tag === "form" &&
    node.children.some(
      (child) =>
        typeof child !== "string" &&
        child.tag === "input" &&
        child.attrs.type === "hidden" &&
        child.attrs.name === "action" &&
        child.attrs.value === COMPACT_APPROVE_ACTION,
    )
  );
}

function rewriteApproveForm(
  form: ViewElement,
  snapshotToken: string,
): ViewElement {
  const nextChildren: ViewNode[] = [];
  let inserted = false;
  for (const child of form.children) {
    if (isHiddenInput(child, "item")) {
      if (!inserted) {
        nextChildren.push(
          el("input", {
            type: "hidden",
            name: "snapshot",
            value: snapshotToken,
          }),
        );
        inserted = true;
      }
      continue;
    }
    nextChildren.push(child);
    if (!inserted && isHiddenInput(child, "request")) {
      nextChildren.push(
        el("input", {
          type: "hidden",
          name: "snapshot",
          value: snapshotToken,
        }),
      );
      inserted = true;
    }
  }
  if (!inserted) {
    nextChildren.push(
      el("input", {
        type: "hidden",
        name: "snapshot",
        value: snapshotToken,
      }),
    );
  }
  return { ...form, children: nextChildren };
}

function fail(
  reason: CompactBeltReviewFailureReason,
  message: string,
): CompactBeltReviewReadResult {
  return { ok: false, reason, message };
}

/**
 * Create an in-memory adapter that keeps exact ordered belt review snapshots
 * server-side and binds compact approve-belt submissions to a single token.
 * No permissions are granted; successful reads return a proposal list only.
 */
export function createCompactBeltReviewAdapter(
  options: CompactBeltReviewOptions = {},
): CompactBeltReviewAdapter {
  const ttlMs = options.ttlMs ?? DEFAULT_REVIEW_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const maxFormBytes = options.maxFormBytes ?? PICKER_FORM_LIMIT_BYTES;
  const randomToken =
    options.randomToken ?? (() => randomBytes(24).toString("base64url"));
  const reviews = new Map<string, StoredReview>();

  function pruneExpired(): void {
    const currentTime = now();
    for (const [token, entry] of reviews) {
      if (currentTime >= entry.expiresAt) {
        reviews.delete(token);
      }
    }
  }

  function deleteForRequest(requestId: string): void {
    for (const [token, entry] of reviews) {
      if (entry.requestId === requestId) {
        reviews.delete(token);
      }
    }
  }

  return {
    open(request, choices = [], details = new Map()) {
      pruneExpired();
      const legacyFormBytes = measureFormBytes(
        legacyApprovalFormValues(request),
      );
      const baseView = beltApprovalView(request, choices, details);
      const { ask } = sortForApproval(request.items);

      if (ask.length === 0) {
        return {
          view: baseView,
          snapshotToken: null,
          formBytes: 0,
          legacyFormBytes,
        };
      }

      const snapshot = snapshotOf(request);
      const canonical = canonicalOf(snapshot);
      const digest = digestOf(canonical);
      let token = randomToken();
      while (reviews.has(token)) {
        token = randomToken();
      }
      reviews.set(token, {
        token,
        requestId: snapshot.requestId,
        canonical,
        digest,
        expiresAt: now() + ttlMs,
      });

      const body = baseView.body.map((node) =>
        isApproveForm(node) ? rewriteApproveForm(node, token) : node,
      );
      const formBytes = measureFormBytes(
        compactApprovalFormValues(request.requestId, token),
      );
      return {
        view: { ...baseView, body },
        snapshotToken: token,
        formBytes,
        legacyFormBytes,
      };
    },

    read(values, current) {
      const postedRequest = values.request;
      const postedSnapshot = values.snapshot;
      if (
        !Array.isArray(postedRequest) ||
        postedRequest.length !== 1 ||
        !Array.isArray(postedSnapshot) ||
        postedSnapshot.length !== 1 ||
        typeof postedSnapshot[0] !== "string"
      ) {
        return fail("missing", MISSING_MESSAGE);
      }
      if (Object.hasOwn(values, "item")) {
        reviews.delete(postedSnapshot[0]);
        return fail("changed", CHANGED_MESSAGE);
      }

      const token = postedSnapshot[0];
      const entry = reviews.get(token);
      if (entry === undefined) {
        return fail("missing", MISSING_MESSAGE);
      }

      if (now() >= entry.expiresAt) {
        reviews.delete(token);
        return fail("expired", EXPIRED_MESSAGE);
      }

      if (measureFormBytes(values) > maxFormBytes) {
        reviews.delete(token);
        return fail("oversize", OVERSIZE_MESSAGE);
      }

      if (
        postedRequest[0] !== current.requestId ||
        entry.requestId !== current.requestId
      ) {
        reviews.delete(token);
        return fail("changed", CHANGED_MESSAGE);
      }

      const currentSnapshot = snapshotOf(current);
      if (hasDuplicateIds(currentSnapshot.items)) {
        reviews.delete(token);
        return fail("duplicate-id", CHANGED_MESSAGE);
      }

      const currentCanonical = canonicalOf(currentSnapshot);
      const currentDigest = digestOf(currentCanonical);
      if (
        currentDigest !== entry.digest ||
        currentCanonical !== entry.canonical
      ) {
        reviews.delete(token);
        return fail("changed", CHANGED_MESSAGE);
      }

      const { ask } = sortForApproval(current.items);
      if (hasDuplicateIds(ask)) {
        reviews.delete(token);
        return fail("duplicate-id", CHANGED_MESSAGE);
      }

      reviews.delete(token);
      return {
        ok: true,
        approved: ask.map(({ id, version }) => ({ id, version })),
      };
    },

    refuse(values, current) {
      const postedRequest = values.request;
      if (
        !Array.isArray(postedRequest) ||
        postedRequest.length !== 1 ||
        postedRequest[0] !== current.requestId
      ) {
        return { ok: false, message: CHANGED_MESSAGE };
      }
      if (
        Object.hasOwn(values, "action") &&
        (!Array.isArray(values.action) ||
          values.action.length !== 1 ||
          values.action[0] !== REFUSE_BELT_ACTION)
      ) {
        return { ok: false, message: CHANGED_MESSAGE };
      }
      deleteForRequest(current.requestId);
      return { ok: true, refused: true, requestId: current.requestId };
    },

    invalidate(token) {
      return reviews.delete(token);
    },

    activeCount() {
      pruneExpired();
      return reviews.size;
    },
  };
}
