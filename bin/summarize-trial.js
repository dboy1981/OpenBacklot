// Usage: node bin/summarize-trial.js older.json newer.json
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export function summarizeTrial(files) {
  const projects = new Map();
  for (const file of files) {
    if (file?.schemaVersion !== 1 || file.scope !== 'all_project_plans' || !/^[a-f0-9]{24}$/.test(file.batchId) || !Array.isArray(file.runs)) throw Error('文件不是受支持的整批试点摘要');
    projects.set(file.batchId,file);
  }
  const batches = [...projects.values()];
  const rows = batches.flatMap(p => p.runs);
  const eligible = rows.filter(r => r.template === 'delivery' && r.started);
  const good = eligible.filter(r => r.state === 'completed' && r.final?.state === 'accepted' && r.final.qc === 'pass' &&
    r.blindReview === 'pass' && r.degradedShots === 0);
  const autonomous = good.filter(r => r.selfReported.requiredInterventions === 0);
  const uniqueFinals = new Map(good.map(r => [r.final.sampleId,r.final.seconds]));
  const durations = [...uniqueFinals.values()];
  const minutes = durations.every(v => Number.isFinite(v) && v > 0) ? durations.reduce((sum,v) => sum + v,0) / 60 : null;
  const unassigned = batches.reduce((sum,p) => sum + p.unassignedGenerations,0);
  const billable = rows.filter(r => r.started || r.generations.records || r.selfReported.paidAmount != null || r.selfReported.inputTokens != null || r.selfReported.outputTokens != null);
  const knownTokens = billable.filter(r => Number.isSafeInteger(r.selfReported.inputTokens) && Number.isSafeInteger(r.selfReported.outputTokens));
  const tokenSum = knownTokens.reduce((sum,r) => sum + r.selfReported.inputTokens + r.selfReported.outputTokens,0);
  const paid = billable.filter(r => Number.isFinite(r.selfReported.paidAmount) && r.selfReported.currency);
  const byUnit = new Map();
  for (const r of paid) {
    const {currency,paidAmount} = r.selfReported;
    byUnit.set(currency,(byUnit.get(currency) ?? 0) + paidAmount);
  }
  return { projects:batches.length, allPlans:rows.length, startedDeliveryPlans:eligible.length,
    runningOrPaused:eligible.filter(r => ['running','paused'].includes(r.state)).length, cancelled:eligible.filter(r => r.state === 'cancelled').length,
    qualifiedDeliveryPlans:good.length, confirmedZeroInterventionQualified:autonomous.length,
    confirmedZeroInterventionShare:eligible.length ? autonomous.length / eligible.length : null,
    unknownInterventions:eligible.filter(r => r.selfReported.requiredInterventions == null).length,
    qualifiedMinutes:minutes, unassignedGenerations:unassigned, accountingPlans:billable.length,
    knownTokenPlans:knownTokens.length, knownTokens:knownTokens.length ? tokenSum : null,
    tokensPerQualifiedMinute:minutes > 0 && !unassigned && knownTokens.length === billable.length ? tokenSum / minutes : null,
    knownCostPlans:paid.length, knownPaidByUnit:Object.fromEntries(byUnit),
    paidPerQualifiedMinuteByUnit:minutes > 0 && !unassigned && paid.length === billable.length
      ? Object.fromEntries([...byUnit].map(([unit,amount]) => [unit,amount/minutes])) : null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!process.argv[2]) throw Error('请指定本地摘要 JSON 文件。同一作品的新版放在旧版后面。');
    console.log(JSON.stringify(summarizeTrial(process.argv.slice(2).map(p => JSON.parse(fs.readFileSync(p,'utf8')))),null,2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
