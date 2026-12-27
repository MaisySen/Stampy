// Canonical ledger -> wallet_projection_outbox worker.
// Projects committed loyalty changes into Apple/Google Wallet, drains APNs
// wakes, and periodically cleans up dead wakes.
import { cleanupDeadAppleWakes } from './postgres/apple-wake-cleanup.mjs';

const DEFAULT_BATCH_SIZE = 25;
const DEFAULT_INTERVAL_MS = 5000;
const MAX_ATTEMPTS = 8;

export function createWalletOutboxWorker({
  pool,
  walletService = null,
  batchSize = DEFAULT_BATCH_SIZE,
  cleanupEveryCycles = 12,
  log = () => {},
} = {}) {
  if (typeof pool?.connect !== 'function' || typeof pool?.query !== 'function') {
    throw new Error('Wallet outbox worker requires a PostgreSQL pool.');
  }
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 200) {
    throw new Error('Invalid outbox batch size.');
  }

  let timer = null;
  let stopped = false;
  let inFlight = null;
  let cycles = 0;

  async function processOnce({ runCleanup = false } = {}) {
    if (stopped) {
      return Object.freeze({ claimed: 0, processed: 0, failed: 0, wakesSent: 0, deadWakesRemoved: 0 });
    }
    if (inFlight) return inFlight;

    inFlight = (async () => {
      let claimed = 0;
      let processed = 0;
      let failed = 0;
      let wakesSent = 0;
      let deadWakesRemoved = 0;

      const client = await pool.connect();
      let rows = [];
      try {
        await client.query('BEGIN');
        const selected = await client.query(
          `SELECT id, pass_id, source_version, event_type, change_message, attempts
           FROM stampies_loyalty.wallet_projection_outbox
           WHERE status = 'pending' OR (status = 'failed' AND attempts < $1)
           ORDER BY created_at ASC
           LIMIT $2
           FOR UPDATE SKIP LOCKED`,
          [MAX_ATTEMPTS, batchSize],
        );
        rows = selected.rows;
        claimed = rows.length;

        for (const row of rows) {
          try {
            if (walletService) {
              if (typeof walletService.committedAppleChange === 'function') {
                await walletService.committedAppleChange(row.pass_id);
              }
              if (typeof walletService.committedGoogleChange === 'function') {
                await walletService.committedGoogleChange(row.pass_id);
              }
            }
            await client.query(
              `UPDATE stampies_loyalty.wallet_projection_outbox
               SET status = 'processed', processed_at = now(), last_error = NULL
               WHERE id = $1`,
              [row.id],
            );
            processed += 1;
          } catch (err) {
            failed += 1;
            const safeMsg = String(err?.message || 'projection_failed').slice(0, 200);
            await client.query(
              `UPDATE stampies_loyalty.wallet_projection_outbox
               SET status = 'failed', attempts = attempts + 1, last_error = $2
               WHERE id = $1`,
              [row.id, safeMsg],
            );
          }
        }
        await client.query('COMMIT');
      } catch (err) {
        try { await client.query('ROLLBACK'); } catch { /* preserve original error */ }
        throw err;
      } finally {
        client.release();
      }

      if (walletService && typeof walletService.flushAppleWakes === 'function') {
        try {
          wakesSent = await walletService.flushAppleWakes();
        } catch {
          log('Wallet outbox APNs wake flush failed; will retry.');
        }
      }

      cycles += 1;
      if (runCleanup || (cleanupEveryCycles > 0 && cycles % cleanupEveryCycles === 0)) {
        try {
          const cleaned = await cleanupDeadAppleWakes({ pool, dryRun: false, limit: 100 });
          deadWakesRemoved = cleaned.removed;
        } catch {
          log('Wallet outbox dead-wake cleanup skipped.');
        }
      }

      if (claimed > 0 || wakesSent > 0 || deadWakesRemoved > 0) {
        log(`Wallet outbox cycle: processed=${processed}, failed=${failed}, wakes=${wakesSent}, deadRemoved=${deadWakesRemoved}`);
      }

      return Object.freeze({ claimed, processed, failed, wakesSent, deadWakesRemoved });
    })().finally(() => {
      inFlight = null;
    });

    return inFlight;
  }

  function start(intervalMs = DEFAULT_INTERVAL_MS) {
    if (timer || stopped) return;
    timer = setInterval(() => {
      void processOnce().catch(() => {});
    }, intervalMs);
    timer.unref?.();
  }

  async function stop() {
    if (stopped) return;
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (inFlight) {
      try { await inFlight; } catch { /* ignore on shutdown */ }
    }
  }

  return Object.freeze({
    processOnce,
    start,
    stop,
    get running() { return timer !== null; },
  });
}
