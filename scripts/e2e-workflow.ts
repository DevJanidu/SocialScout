import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppRuntime } from '../src/core/container';

/**
 * Real end-to-end run against the live PostgreSQL SocialScout database (public schema)
 * with real Overture Maps data. No mocks. Usage: npx tsx scripts/e2e-workflow.ts [scenario]
 *  scenario: full (default) | pause | endday | restart
 */
async function main() {
  const scenario = process.argv[2] ?? 'full';
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socialscout-e2e-'));
  const mk = () =>
    createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      seedDefaultCampaign: true,
      migrateLegacySqlite: false,
    });

  let rt = await mk();
  console.log('[boot] status =', (await rt.workSession.getSnapshot()).status, '(must be idle/ready, no work started)');
  const idleTasks = await rt.dbCtx.pool.query(`SELECT count(*)::int c FROM task_queue WHERE status='running'`);
  console.log('[boot] running tasks =', idleTasks.rows[0].c);

  await rt.workSession.updateConfig({ maxBusinessesPerDay: 6, perSliceLimit: 3, maxSlices: 2, maxAuditsPerDay: 6 });

  const watch = async (until: (s: Awaited<ReturnType<typeof rt.workSession.getSnapshot>>) => boolean, maxMs = 900_000) => {
    const t0 = Date.now();
    let last = '';
    for (;;) {
      const s = await rt.workSession.getSnapshot();
      const line = `${s.status} | ${s.statusMessage} | ${s.overallProgress}% | stage=${s.currentStage} | task=${s.currentTask ?? '-'} | ${JSON.stringify(s.counters)}`;
      if (line !== last) console.log(`[${Math.round((Date.now() - t0) / 1000)}s]`, line);
      last = line;
      if (until(s)) return s;
      if (Date.now() - t0 > maxMs) throw new Error('timeout');
      await new Promise((r) => setTimeout(r, 2000));
    }
  };

  const terminal = (s: { status: string }) => ['completed', 'blocked', 'error'].includes(s.status);

  if (scenario === 'full') {
    await rt.workSession.start();
    const fin = await watch(terminal);
    console.log('[final]', fin.status, fin.statusMessage);
    console.log('[stages]', JSON.stringify(fin.stages.map((s) => `${s.id}:${s.status}:${s.detail}`), null, 1));
  } else if (scenario === 'pause') {
    await rt.workSession.start();
    await watch((s) => s.currentStage === 'discovery' || s.currentStage === 'verification' || terminal(s));
    await rt.workSession.pause();
    const before = (await rt.dbCtx.pool.query(`SELECT count(*)::int c FROM task_queue WHERE session_id IS NOT NULL AND status='completed'`)).rows[0].c;
    await new Promise((r) => setTimeout(r, 15_000));
    const paused = await rt.workSession.getSnapshot();
    const after = (await rt.dbCtx.pool.query(`SELECT count(*)::int c FROM task_queue WHERE session_id IS NOT NULL AND status='completed'`)).rows[0].c;
    const running = (await rt.dbCtx.pool.query(`SELECT count(*)::int c FROM task_queue WHERE status='running'`)).rows[0].c;
    console.log(`[pause] status=${paused.status} completedBefore=${before} completedAfter15s=${after} runningTasks=${running}`);
    await rt.workSession.resume();
    const fin = await watch(terminal);
    const dup = await rt.dbCtx.pool.query(`SELECT idempotency_key, count(*) FROM task_queue WHERE session_id=$1 GROUP BY 1 HAVING count(*)>1`, [fin.sessionId]);
    console.log('[resume] final=', fin.status, 'duplicateTaskKeys=', dup.rowCount);
  } else if (scenario === 'endday') {
    await rt.workSession.start();
    await watch((s) => s.currentStage === 'verification' || s.currentStage === 'audit' || terminal(s));
    await rt.workSession.endDay();
    const fin = await watch(terminal);
    const rep = await rt.workSession.listReports(1);
    console.log('[endday] final=', fin.status, 'partialReportSaved=', Boolean(rep[0] && (rep[0].report as { partial?: boolean }).partial), rep[0]?.summaryText);
  } else if (scenario === 'restart') {
    await rt.workSession.start();
    await watch((s) => s.currentStage === 'discovery' || s.currentStage === 'verification');
    const sid = (await rt.workSession.getSnapshot()).sessionId;
    console.log('[restart] simulating crash (no graceful shutdown of session) session=', sid);
    // Simulate abrupt close: abort runner, leave DB status as running
    await rt.workSession.shutdown();
    await rt.dbCtx.close();
    rt = await mk();
    const s = await rt.workSession.getSnapshot();
    console.log('[restart] after reboot status=', s.status, 'canResumePrevious=', s.canResumePrevious, 'activeTasks=', s.activeTasks);
    await rt.workSession.resume();
    const fin = await watch(terminal);
    const dup = await rt.dbCtx.pool.query(`SELECT idempotency_key, count(*) FROM task_queue WHERE session_id=$1 GROUP BY 1 HAVING count(*)>1`, [sid]);
    const dupBiz = await rt.dbCtx.pool.query(`SELECT dedupe_key, count(*) FROM businesses GROUP BY 1 HAVING count(*)>1`);
    console.log('[restart] final=', fin.status, 'duplicateTaskKeys=', dup.rowCount, 'duplicateBusinesses=', dupBiz.rowCount);
  }

  const counts = await rt.dbCtx.checkHealth();
  console.log('[db] counts', JSON.stringify(counts.recordCounts));
  const sample = await rt.dbCtx.pool.query(
    `SELECT b.name, b.country, b.city, b.industry, b.website_url, b.discovery_source, b.source_reference, b.verification_status, b.verification_confidence, l.score
     FROM businesses b LEFT JOIN leads l ON l.business_id=b.id ORDER BY b.discovered_at DESC LIMIT 8`
  );
  console.table(sample.rows);
  const tasks = await rt.dbCtx.pool.query(
    `SELECT task_type, status, records_processed rec, results_produced res, left(coalesce(zero_records_reason,''),90) zero_reason FROM task_queue WHERE session_id IS NOT NULL ORDER BY created_at DESC LIMIT 15`
  );
  console.table(tasks.rows);
  const rep = await rt.workSession.listReports(1);
  console.log('[report]', JSON.stringify(rep[0] ? { ...rep[0], report: undefined } : null, null, 1));
  await rt.shutdown();
  process.exit(0);
}

main().catch((e) => {
  console.error('E2E FAILED:', e);
  process.exit(1);
});
