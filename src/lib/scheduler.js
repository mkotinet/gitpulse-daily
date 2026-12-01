import { getKSTTimeParts, getTargetEditionDateKST } from "./kst.js";

/**
 * Evaluate a single scheduler tick against KST 23:55 (fallback check) and 00:00 (publish).
 */
export async function evaluateTick(now, snapshotService, state) {
  const kst = getKSTTimeParts(now);

  // 23:55 KST: Ensure upcoming midnight edition exists (API fallback if Mac is asleep)
  if (kst.hour === 23 && kst.minute >= 55) {
    const targetDate = getTargetEditionDateKST(now);
    if (state.lastFallbackDate !== targetDate) {
      state.lastFallbackDate = targetDate;
      await snapshotService.runFallbackIfMissing(targetDate);
    }
  }

  // 00:00 KST: Publish today's edition promptly
  if (kst.hour === 0 && kst.minute <= 5) {
    if (state.lastPublishDate !== kst.date) {
      state.lastPublishDate = kst.date;
      await snapshotService.publishEdition(kst.date);
    }
  }
}

/**
 * Start a lightweight 30-second KST scheduler loop.
 */
export function startScheduler(snapshotService, options = {}) {
  const intervalMs = options.intervalMs ?? 30_000;
  const state = { lastFallbackDate: "", lastPublishDate: "" };

  const timer = setInterval(() => {
    evaluateTick(new Date(), snapshotService, state).catch((err) => {
      console.error(`[scheduler] Tick failed: ${err.message}`);
    });
  }, intervalMs);

  if (typeof timer.unref === "function") timer.unref();
  return () => clearInterval(timer);
}
