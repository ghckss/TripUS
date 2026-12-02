import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prunePlannerTraces, tracePlanner, withPlannerTrace } from './planner-trace';

const roots: string[] = [];
const temporary = () => { const root = mkdtempSync(join(tmpdir(), 'tripus-trace-test-')); roots.push(root); return root; };
afterEach(() => { roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })); });

describe('opt-in private diagnostic files', () => {
  it('does nothing by default or in prod, including avoiding payload evaluation', async () => {
    const root = temporary();
    const payload = vi.fn();
    for (const config of [new ConfigService({ AI_PLANNER_DEBUG_DIRECTORY: root }), new ConfigService({ DEPLOYMENT_STAGE: 'prod', AI_PLANNER_DEBUG_ENABLED: true, AI_PLANNER_DEBUG_DIRECTORY: root })]) {
      expect(await withPlannerTrace(config, { generationId: randomUUID(), tripId: 'trip' }, () => { tracePlanner('raw', payload); return Promise.resolve('result'); })).toBe('result');
    }
    expect(payload).not.toHaveBeenCalled();
    expect(readdirSync(root)).toEqual([]);
  });
  it('isolates concurrent generations and redacts credentials without exposing hidden reasoning', async () => {
    const root = temporary();
    const config = new ConfigService({ AI_PLANNER_DEBUG_ENABLED: true, AI_PLANNER_DEBUG_DIRECTORY: root });
    const ids = [randomUUID(), randomUUID()];
    await Promise.all(ids.map((generationId) => withPlannerTrace(config, { generationId, tripId: 'trip' }, () => {
      tracePlanner('request', { generationId, apiKey: 'secret', authorization: 'Bearer credential', nested: { password: 'password' }, text: 'sk-private-secret Bearer abc' });
      return Promise.resolve();
    })));
    for (const generationId of ids) {
      const directory = join(root, generationId);
      const file = readdirSync(directory).find((name) => name.includes('request'))!;
      const text = readFileSync(join(directory, file), 'utf8');
      expect(text).toContain(generationId);
      expect(text).not.toContain(ids.find((id) => id !== generationId));
      expect(text).not.toContain('sk-private');
      expect(text).not.toContain('Bearer abc');
      expect(text).toContain('[REDACTED]');
      expect(statSync(directory).mode & 0o777).toBe(0o700);
      expect(statSync(join(directory, file)).mode & 0o777).toBe(0o600);
    }
  });
  it('limits oversized events and removes expired runs without deleting unrelated files', async () => {
    const root = temporary();
    const generationId = randomUUID();
    await withPlannerTrace(new ConfigService({ AI_PLANNER_DEBUG_ENABLED: true, AI_PLANNER_DEBUG_DIRECTORY: root }), { generationId, tripId: 'trip' }, () => {
      tracePlanner('oversized', { text: 'x'.repeat(600 * 1024) });
      return Promise.resolve();
    });
    const directory = join(root, generationId);
    const file = readdirSync(directory).find((name) => name.includes('oversized'))!;
    expect(JSON.parse(readFileSync(join(directory, file), 'utf8')) as unknown).toMatchObject({ omitted: true, reason: 'event_size_limit' });
    writeFileSync(join(root, 'keep.txt'), 'keep');
    const old = new Date(Date.now() - 48 * 3_600_000);
    utimesSync(directory, old, old);
    prunePlannerTraces(root, 24);
    expect(readdirSync(root)).toEqual(['keep.txt']);
  });
  it('marks a full run instead of silently dropping the rest and never retries application work', async () => {
    const root = temporary();
    const generationId = randomUUID();
    await withPlannerTrace(new ConfigService({ AI_PLANNER_DEBUG_ENABLED: true, AI_PLANNER_DEBUG_DIRECTORY: root }), { generationId, tripId: 'trip' }, () => {
      for (let index = 0; index < 20; index++) tracePlanner('chunk', { text: 'x'.repeat(500 * 1024) });
      return Promise.resolve();
    });
    expect(JSON.parse(readFileSync(join(root, generationId, 'limit.json'), 'utf8')) as unknown).toMatchObject({ reason: 'run_size_limit' });
    const work = vi.fn(() => { throw new Error('application'); });
    await expect(withPlannerTrace(new ConfigService({ AI_PLANNER_DEBUG_ENABLED: true, AI_PLANNER_DEBUG_RETENTION_HOURS: -1 }), { generationId: randomUUID(), tripId: 'trip' }, work)).rejects.toThrow('application');
    expect(work).toHaveBeenCalledOnce();
  });

  it('never changes outcomes when a sink fails or a caller throws', async () => {
    const file = join(temporary(), 'not-directory');
    writeFileSync(file, 'not a directory');
    const config = new ConfigService({ AI_PLANNER_DEBUG_ENABLED: true, AI_PLANNER_DEBUG_DIRECTORY: file });
    await expect(withPlannerTrace(config, { generationId: randomUUID(), tripId: 'trip' }, () => Promise.resolve(42))).resolves.toBe(42);
    await expect(withPlannerTrace(config, { generationId: randomUUID(), tripId: 'trip' }, () => Promise.reject(new Error('original failure')))).rejects.toThrow('original failure');
  });
});
