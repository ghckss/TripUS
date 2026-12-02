import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildPlannerReport, type TraceRecord } from '../modules/ai-planning/debug/planner-report';
import { prunePlannerTraces } from '../modules/ai-planning/debug/planner-trace';

const [directory, operation] = process.argv.slice(2);
if (!directory) throw new Error('Usage: node dist/scripts/ai-planner-debug-report.js <trace-directory> [--prune]');
const root = resolve(directory);
if (operation === '--prune') {
  prunePlannerTraces(root, Number(process.env.AI_PLANNER_DEBUG_RETENTION_HOURS ?? 24));
} else {
  const records = readdirSync(root).filter((name) => (/^\d{4}-.*\.json$/.test(name) || name === 'limit.json')).sort()
    .map((name) => {
      const record = JSON.parse(readFileSync(join(root, name), 'utf8')) as TraceRecord;
      return { ...record, stage: record.stage ?? 'trace.limit' };
    });
  const report = buildPlannerReport(records);
  writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(join(root, 'report.json'));
}
