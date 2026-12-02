import { AsyncLocalStorage } from 'node:async_hooks';
import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { writeStructuredLog } from '../../../common/http/json-logger';

const MAX_EVENT_BYTES = 512 * 1024;
const MAX_RUN_BYTES = 8 * 1024 * 1024;
const MAX_ROOT_BYTES = 64 * 1024 * 1024;
const RUN_NAME = /^[0-9a-f-]{36}$/i;
const storage = new AsyncLocalStorage<{ directory: string; sequence: number; bytes: number; stopped: boolean }>();

export function plannerTraceEnabled(): boolean {
  const current = storage.getStore();
  return Boolean(current && !current.stopped);
}

/** Only diagnostic files are redacted. No redacted value is fed back into planning. */
export function redactTrace(value: unknown): unknown {
  if (typeof value === 'string') return value
    .replace(/\bsk-[\w-]+/g, '[REDACTED]')
    .replace(/\bBearer\s+[^\s"']+/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:key|token|signature|x-amz-signature|x-amz-credential)=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)\s*[=:]\s*)[^\s&,;"']+/gi, '$1[REDACTED]');
  if (Array.isArray(value)) return value.map(redactTrace);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .map(([key, item]) => [key, /^(?:.*api.?key|authorization|cookie|.*token|password|secret|encrypted_content)$/i.test(key) ? '[REDACTED]' : redactTrace(item)]));
  return value;
}

/** Never log or persist hidden reasoning, headers, credentials, or the full provider response. */
export function tracePlanner(stage: string, data: unknown): void {
  const current = storage.getStore();
  if (!current || current.stopped) return;
  try {
    const payload = typeof data === 'function' ? (data as () => unknown)() : data;
    let text = JSON.stringify({ stage, timestamp: new Date().toISOString(), data: redactTrace(payload) }, null, 2);
    if (Buffer.byteLength(text) > MAX_EVENT_BYTES) text = JSON.stringify({ stage, omitted: true, reason: 'event_size_limit', maxBytes: MAX_EVENT_BYTES });
    if (current.bytes + Buffer.byteLength(text) > MAX_RUN_BYTES) {
      writeFileSync(join(current.directory, 'limit.json'), JSON.stringify({ omitted: true, reason: 'run_size_limit', maxBytes: MAX_RUN_BYTES }), { mode: 0o600 });
      current.stopped = true;
      return;
    }
    const name = `${String(++current.sequence).padStart(4, '0')}-${stage.replace(/[^a-z0-9_.-]/gi, '_')}.json`;
    writeFileSync(join(current.directory, name), text, { mode: 0o600, flag: 'wx' });
    current.bytes += Buffer.byteLength(text);
  } catch {
    // Diagnostics must not change generation, matching, persistence, or fallback outcomes.
    current.stopped = true;
  }
}

/** Cleanup runs on activation; an explicit cleanup command can run while the API is idle. */
export function prunePlannerTraces(root: string, retentionHours: number): void {
  if (!Number.isInteger(retentionHours) || retentionHours < 1 || retentionHours > 168) throw new Error('Debug retention must be between 1 and 168 hours');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (lstatSync(root).isSymbolicLink()) throw new Error('Debug directory must not be a symlink');
  chmodSync(root, 0o700);
  const runs = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && RUN_NAME.test(entry.name))
    .map((entry) => {
      const directory = join(root, entry.name);
      const files = readdirSync(directory, { withFileTypes: true }).filter((file) => file.isFile());
      return { directory, modified: statSync(directory).mtimeMs, bytes: files.reduce((sum, file) => sum + statSync(join(directory, file.name)).size, 0) };
    }).sort((a, b) => a.modified - b.modified);
  let bytes = runs.reduce((sum, run) => sum + run.bytes, 0);
  for (const run of runs) {
    if (Date.now() - run.modified > retentionHours * 3_600_000 || bytes > MAX_ROOT_BYTES) {
      rmSync(run.directory, { recursive: true, force: true });
      bytes -= run.bytes;
    }
  }
}

export async function withPlannerTrace<T>(config: ConfigService, context: { generationId: string; tripId: string }, work: () => Promise<T>): Promise<T> {
  if (storage.getStore()) return work();
  const enabled = config.get<unknown>('AI_PLANNER_DEBUG_ENABLED');
  const stage = config.get<string>('DEPLOYMENT_STAGE') ?? (process.env.NODE_ENV === 'production' ? 'prod' : 'local');
  if (!(enabled === true || enabled === 'true') || !['local', 'dev', 'test'].includes(stage)) return work();
  const retention = Number(config.get<unknown>('AI_PLANNER_DEBUG_RETENTION_HOURS') ?? 24);
  if (!Number.isInteger(retention) || retention < 1 || retention > 168 || !RUN_NAME.test(context.generationId)) return work();
  let directory: string;
  try {
    const root = resolve(config.get<string>('AI_PLANNER_DEBUG_DIRECTORY') ?? '.data/ai-planner-debug');
    prunePlannerTraces(root, retention);
    directory = join(root, context.generationId);
    mkdirSync(directory, { mode: 0o700 });
  } catch {
    return work();
  }
  return storage.run({ directory, sequence: 0, bytes: 0, stopped: false }, async () => {
    writeStructuredLog('info', 'ai.planner.debug', { ...context, directory });
    tracePlanner('context', { ...context, stage, retentionHours: config.get<unknown>('AI_PLANNER_DEBUG_RETENTION_HOURS') ?? 24 });
    try {
      return await work();
    } catch (error) {
      tracePlanner('failure', { errorName: error instanceof Error ? error.name : 'UnknownError' });
      throw error;
    } finally {
      tracePlanner('end', { generationId: context.generationId });
    }
  });
}
