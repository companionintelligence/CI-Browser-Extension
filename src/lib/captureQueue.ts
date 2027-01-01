/**
 * Durable retry queue for live captures.
 *
 * Live captures have no second chance. History, bookmark, and download sync all
 * re-derive their work list from the browser on every `ci-auto-sync` tick, so a
 * failed upload there is retried for free — the item is simply not marked
 * synced. A live capture (a saved highlight, a recorded visit, a scrape) exists
 * only in the moment its event fires: before this queue, any POST failure
 * (offline, server restarting, session expired mid-session) dropped it for good.
 *
 * Failed captures land here and are re-sent on the next auto-sync tick. The
 * queue is bounded by QUEUE_LIMITS: entries older than the age limit go first,
 * then the oldest past the count or byte cap (oldest dropped first, matching the
 * trimming policy in @/lib/syncedItems). Only a server rejection of a record
 * counts toward MAX_CAPTURE_ATTEMPTS, so one permanently rejected record cannot
 * wedge the queue behind it. An outage does not count, so its captures wait out
 * the outage up to the age limit.
 */

import type { BrowserActivity } from "@/services/browserActivity";

export const CAPTURE_QUEUE_KEY = "captureRetryQueue";

export interface QueueLimits {
  maxAgeMs: number;
  maxEntries: number;
  maxBytes: number;
}

/**
 * Every queue limit lives here. An outage can run for hours, so captures are
 * kept for a day. The byte cap is under the 50 MB that unlimitedStorage allows
 * (wxt.config.ts); Chrome's default storage.local quota is 10 MB.
 */
export const QUEUE_LIMITS: QueueLimits = {
  maxAgeMs: 24 * 60 * 60 * 1000,
  maxEntries: 2_000,
  maxBytes: 50 * 1024 * 1024,
};

/** After this many server rejections an entry is dropped rather than retried forever. */
export const MAX_CAPTURE_ATTEMPTS = 5;

/** Statuses that mean "try again later", not "this record is bad". */
const NOT_A_REJECTION = new Set([401, 403, 408, 429]);

export interface QueuedCapture {
  /** Stable identity so an acknowledged drain removes only its own snapshot. */
  id?: string;
  activity: BrowserActivity;
  /** Server rejections so far; entries start at 0. */
  attempts: number;
  /** When the capture was first queued, in ms since the epoch. */
  queuedAt: number;
}

export interface DrainResult {
  sent: number;
  requeued: number;
  dropped: number;
}

export interface BoundResult {
  entries: QueuedCapture[];
  droppedByAge: number;
  droppedByCount: number;
  droppedByBytes: number;
}

export async function getQueuedCaptures(): Promise<QueuedCapture[]> {
  const result = await browser.storage.local.get(CAPTURE_QUEUE_KEY);
  const queued = result[CAPTURE_QUEUE_KEY] as QueuedCapture[] | undefined;

  if (!Array.isArray(queued)) {
    return [];
  }

  // Entries queued before queuedAt existed start their age now.
  const now = Date.now();

  return queued.map((entry) =>
    typeof entry.queuedAt === "number" ? entry : { ...entry, queuedAt: now },
  );
}

/** UTF-8 size of an entry as stored, so the byte cap follows the real payload. */
function storedBytes(entry: QueuedCapture): number {
  return new Blob([JSON.stringify(entry)]).size;
}

/**
 * Trim the queue to its limits, oldest first. Entries are ordered by queuedAt;
 * anything past the age limit goes, then the oldest past the count cap, then
 * the oldest past the byte cap.
 */
export function boundQueue(
  entries: QueuedCapture[],
  now: number,
  limits: QueueLimits = QUEUE_LIMITS,
): BoundResult {
  const ordered = [...entries].sort((a, b) => a.queuedAt - b.queuedAt);
  const fresh = ordered.filter(
    (entry) => now - entry.queuedAt <= limits.maxAgeMs,
  );
  const counted = fresh.slice(-limits.maxEntries);

  // Keep the newest entries whose combined stored size fits under the cap.
  let total = 0;
  let firstKept = counted.length;
  for (let i = counted.length - 1; i >= 0; i--) {
    total += storedBytes(counted[i]);
    if (total > limits.maxBytes) {
      break;
    }

    firstKept = i;
  }

  const kept = counted.slice(firstKept);

  return {
    entries: kept,
    droppedByAge: ordered.length - fresh.length,
    droppedByCount: fresh.length - counted.length,
    droppedByBytes: counted.length - kept.length,
  };
}

/** Keep the queue inside its limits, warning once per trim with counts only. */
async function writeQueue(entries: QueuedCapture[]): Promise<QueuedCapture[]> {
  const bounded = boundQueue(entries, Date.now());
  const dropped =
    bounded.droppedByAge + bounded.droppedByCount + bounded.droppedByBytes;

  if (dropped > 0) {
    // Counts only: a queued capture can carry a page's URL and text.
    console.warn(
      `Capture queue trimmed ${dropped} entries: ${bounded.droppedByAge} past the age limit, ${bounded.droppedByCount} over the count cap, ${bounded.droppedByBytes} over the size cap.`,
    );
  }

  await browser.storage.local.set({ [CAPTURE_QUEUE_KEY]: bounded.entries });

  return bounded.entries;
}

// Browser storage has no compare-and-swap. Serialize each read/modify/write so
// a capture arriving during a drain cannot be overwritten by its completion.
let mutationTail: Promise<void> = Promise.resolve();
function mutateQueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = mutationTail.then(operation, operation);
  mutationTail = result.then(
    () => undefined,
    () => undefined,
  );

  return result;
}

function captureId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Queue captures whose upload failed, for the next drain to retry. */
export async function enqueueCaptures(
  activities: BrowserActivity[],
  attempts = 0,
): Promise<void> {
  if (activities.length === 0) {
    return;
  }

  await mutateQueue(async () => {
    const existing = await getQueuedCaptures();
    const queuedAt = Date.now();
    await writeQueue([
      ...existing,
      ...activities.map((activity) => ({
        id: captureId(),
        activity,
        attempts,
        queuedAt,
      })),
    ]);
  });
}

/**
 * Whether a failed send means the server rejected the record itself. The upload
 * error names its status ("failed: HTTP 422"). Outages (5xx, network errors),
 * expired sessions (401, 403), and rate limits (408, 429) are not the record's
 * fault, so they do not count toward MAX_CAPTURE_ATTEMPTS.
 */
function isRecordRejection(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const status = message.match(/HTTP (\d{3})\b/);
  if (!status) {
    return false;
  }

  const code = Number(status[1]);

  return code >= 400 && code < 500 && !NOT_A_REJECTION.has(code);
}

/**
 * Re-send a snapshot. Entries stay on disk until the server acknowledges them;
 * worker termination mid-request therefore leaves them available on restart.
 * A receipt can acknowledge only part of a batch. Server-rejected entries count
 * toward MAX_CAPTURE_ATTEMPTS; outages leave that count untouched.
 */
export async function drainCaptureQueue(
  send: (
    activities: BrowserActivity[],
  ) => Promise<void | { acceptedIndices: number[]; rejectedIndices: number[] }>,
): Promise<DrainResult> {
  // A live capture arriving during another send still needs its own drain,
  // including when auto-sync is disabled.
  while (drainInFlight) {
    await drainInFlight;
  }

  const inFlight = drainCaptureQueueOnce(send);
  drainInFlight = inFlight;
  try {
    return await inFlight;
  } finally {
    if (drainInFlight === inFlight) {
      drainInFlight = null;
    }
  }
}

let drainInFlight: Promise<DrainResult> | null = null;

async function drainCaptureQueueOnce(
  send: (
    activities: BrowserActivity[],
  ) => Promise<void | { acceptedIndices: number[]; rejectedIndices: number[] }>,
): Promise<DrainResult> {
  const { queued, trimmed } = await mutateQueue(async () => {
    const entries = await getQueuedCaptures();
    if (entries.length === 0) {
      return { queued: entries, trimmed: 0 };
    }

    // Migrate entries saved before queue IDs existed before the network call.
    const identified = entries.map((entry) => ({
      ...entry,
      id: entry.id ?? captureId(),
    }));
    // The queue can expire while the worker is asleep. Send exactly the
    // persisted survivors, in the order used for receipt indices.
    let queued = await writeQueue(identified);
    // The storage commit itself can cross the age cutoff. The queue is
    // oldest-first and each pass removes at least one expired record.
    while (queued.length) {
      const now = Date.now();
      if (now - queued[0].queuedAt <= QUEUE_LIMITS.maxAgeMs) {
        break;
      }

      queued = await writeQueue(
        queued.filter((entry) => now - entry.queuedAt <= QUEUE_LIMITS.maxAgeMs),
      );
    }

    return { queued, trimmed: identified.length - queued.length };
  });
  if (queued.length === 0) {
    return { sent: 0, requeued: 0, dropped: trimmed };
  }

  const positions = new Map(queued.map((entry, index) => [entry.id, index]));
  try {
    const receipt = await send(queued.map((entry) => entry.activity));
    const acknowledged =
      receipt && typeof receipt === "object" ? receipt : null;
    const accepted = new Set<number>(
      acknowledged?.acceptedIndices ?? queued.map((_, index) => index),
    );
    const rejected = new Set<number>(acknowledged?.rejectedIndices ?? []);
    if (
      [...accepted, ...rejected].some(
        (index) =>
          !Number.isSafeInteger(index) || index < 0 || index >= queued.length,
      ) ||
      [...accepted].some((index) => rejected.has(index)) ||
      accepted.size + rejected.size !== queued.length
    ) {
      throw new Error("Capture upload returned an invalid acknowledgment");
    }

    const result = await mutateQueue(async () => {
      let dropped = 0;
      const current = await getQueuedCaptures();
      const remaining = current.flatMap((entry) => {
        const index = positions.get(entry.id);
        if (index === undefined) {
          return [entry];
        }

        if (accepted.has(index)) {
          return [];
        }

        const attempted = { ...entry, attempts: entry.attempts + 1 };
        if (attempted.attempts >= MAX_CAPTURE_ATTEMPTS) {
          dropped++;

          return [];
        }

        return [attempted];
      });
      const saved = await writeQueue(remaining);
      const requeued = saved.filter((entry) => positions.has(entry.id)).length;

      return {
        sent: accepted.size,
        requeued,
        dropped: rejected.size - requeued,
        exhausted: dropped,
      };
    });

    if (result.exhausted > 0) {
      console.warn(
        `Capture retry drain discarded ${result.exhausted} server-rejected capture(s) after ${MAX_CAPTURE_ATTEMPTS} attempts.`,
      );
    }

    return {
      sent: result.sent,
      requeued: result.requeued,
      dropped: trimmed + result.dropped,
    };
  } catch (error) {
    const countRejection = isRecordRejection(error);
    const result = await mutateQueue(async () => {
      const current = await getQueuedCaptures();
      const remaining = current.flatMap((entry) => {
        if (!positions.has(entry.id)) {
          return [entry];
        }

        const attempted = countRejection
          ? { ...entry, attempts: entry.attempts + 1 }
          : entry;
        if (attempted.attempts >= MAX_CAPTURE_ATTEMPTS) {
          return [];
        }

        return [attempted];
      });
      // A separate enqueue can trim this batch while the request is in flight.
      const saved = await writeQueue(remaining);
      const requeued = saved.filter((entry) => positions.has(entry.id)).length;

      return { sent: 0, requeued, dropped: queued.length - requeued };
    });
    console.warn(
      `Capture retry drain failed; ${result.requeued} queued, ${result.dropped} dropped:`,
      error,
    );

    return { ...result, dropped: trimmed + result.dropped };
  }
}
