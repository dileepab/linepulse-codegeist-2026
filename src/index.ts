import Resolver from '@forge/resolver';
import {
  DEMO_SHOCKS,
  GSD_DEMO_SHOCKS_BY_LINE,
  computeGsdMetrics,
  createDemoPo,
  createLineDemoPo,
  type Currency,
  type ProductionLine,
  type ProductionOrder,
  type ShockEvent,
} from './domain';
import {
  buildHandoverBriefData,
  commitLineRebalance,
  evaluateScenario,
  mergeShockLists,
  postHandoverComment,
  rovoApplyRebalance,
  rovoGetHandoverBrief,
  rovoGetPoStatus,
  rovoPostIssuePlan,
  rovoSimulateShock,
  todayUtcDate,
} from './forge/agentActions';
import { resetEnterpriseDemo, seedEnterpriseDemo } from './forge/demoSeeder';
import { handleJiraIssueTrigger, processDisruptionIssue, type JiraIssueEventPayload } from './forge/eventTriggers';
import { getJiraIssue, listJiraProjects, searchOpenProjectIssues } from './forge/jiraContext';
import { extractAdfText, parseJiraIssueToShocks } from './forge/shockParser';
import {
  ensureShockBuckets,
  loadPlantState,
  recomputeLineShocks,
  savePlantState,
  shockKey,
  type PlantState,
} from './forge/storage';

const resolver = new Resolver();

function buildDashboardPayload(state: PlantState, projects: Awaited<ReturnType<typeof listJiraProjects>>) {
  const evalResult = evaluateScenario(state, { todayDate: todayUtcDate() });

  return {
    projects,
    selectedProjectKey: state.selectedProjectKey,
    activeLineId: evalResult.line.id,
    currency: state.currency,
    lines: state.lines.map((l) => ({ id: l.id, name: l.name, dataSource: l.dataSource })),
    activeLine: evalResult.line,
    shocks: evalResult.shocks,
    po: state.po,
    payroll: state.payroll,
    seeded: state.seeded,
    recentEvents: state.recentEvents,
    baseline: {
      capacity: evalResult.capacity,
      sim: evalResult.plan.before.sim,
      economics: evalResult.beforeEcon,
      poRisk: evalResult.beforePoRisk,
    },
    naiveFix: {
      capacity: evalResult.plan.naiveFix.capacity,
      sim: evalResult.plan.naiveFix.sim,
      economics: evalResult.naiveEcon,
      poRisk: evalResult.naivePoRisk,
    },
    rebalancePreview: {
      plan: evalResult.plan,
      afterEconomics: evalResult.afterEcon,
      economicsDiff: evalResult.econDiff,
      economicsDiffVsNaive: evalResult.econDiffVsNaive,
      afterPoRisk: evalResult.afterPoRisk,
    },
    gsdBaseline: computeGsdMetrics(evalResult.line, evalResult.effective.presentOperatorIds),
    gsdAfter: computeGsdMetrics(evalResult.plan.after.line, evalResult.effective.presentOperatorIds),
    sampleShocks: GSD_DEMO_SHOCKS_BY_LINE[evalResult.line.id] ?? DEMO_SHOCKS,
    handoverBrief: buildHandoverBriefData(state, { lineId: evalResult.line.id, currency: state.currency }),
  };
}

resolver.define('getDashboardState', async ({ context }) => {
  const state = await loadPlantState();
  const projects = await listJiraProjects();
  const contextProjectKey = (context as { extension?: { project?: { key?: string } } })?.extension?.project?.key;
  if (!state.selectedProjectKey && contextProjectKey) {
    state.selectedProjectKey = contextProjectKey;
    await savePlantState(state);
  } else if (!state.selectedProjectKey && projects[0]) {
    state.selectedProjectKey = projects[0].key;
    await savePlantState(state);
  }
  return buildDashboardPayload(state, projects);
});

resolver.define<{ projectKey: string }>('selectProject', async ({ payload }) => {
  const state = await loadPlantState();
  state.selectedProjectKey = payload.projectKey;
  await savePlantState(state);
  const projects = await listJiraProjects();
  return buildDashboardPayload(state, projects);
});

resolver.define<{ lineId: string; withSampleShocks?: boolean }>('selectLine', async ({ payload }) => {
  const state = await loadPlantState();
  if (state.lines.some((l) => l.id === payload.lineId)) {
    state.activeLineId = payload.lineId;
    if (!state.poCutoffCustom) {
      const nextPo =
        createLineDemoPo(payload.lineId, state.po.cutoffDate) ??
        { ...createDemoPo(todayUtcDate(), 3), cutoffDate: state.po.cutoffDate };
      state.po = nextPo;
    }
    if (payload.withSampleShocks) {
      ensureShockBuckets(state);
      const samples = GSD_DEMO_SHOCKS_BY_LINE[payload.lineId] ?? DEMO_SHOCKS;
      state.manualShocksByLine![payload.lineId] = samples.map((s) => ({ ...s }));
      recomputeLineShocks(state, payload.lineId);
    }
    await savePlantState(state);
  }
  const projects = await listJiraProjects();
  return buildDashboardPayload(state, projects);
});

resolver.define<{ currency: Currency }>('setCurrency', async ({ payload }) => {
  const state = await loadPlantState();
  state.currency = payload.currency;
  await savePlantState(state);
  const projects = await listJiraProjects();
  return buildDashboardPayload(state, projects);
});

resolver.define<{ projectKey: string; lineId?: string }>('seedDemoScenario', async ({ payload }) => {
  const projectKey = payload?.projectKey;
  if (!projectKey) {
    throw new Error('Select a Jira project before seeding demo data.');
  }
  const state = await seedEnterpriseDemo(projectKey, todayUtcDate(), payload?.lineId);
  const projects = await listJiraProjects();
  return buildDashboardPayload(state, projects);
});

resolver.define('resetDemoScenario', async () => {
  const state = await resetEnterpriseDemo(true);
  const projects = await listJiraProjects();
  return buildDashboardPayload(state, projects);
});

resolver.define<{
  lineId?: string;
  shocks?: ShockEvent[];
  operationSmvOverrides?: Record<string, number>;
  wipCap?: number;
  po?: Partial<ProductionOrder>;
}>('runCustomSimulation', async ({ payload }) => {
  const state = await loadPlantState();
  const targetId = payload.lineId ?? state.activeLineId;
  const idx = state.lines.findIndex((l) => l.id === targetId);
  if (idx === -1) {
    throw new Error(`Unknown line "${targetId}"`);
  }

  const line: ProductionLine = state.lines[idx]!;
  if (payload.operationSmvOverrides) {
    line.style = {
      ...line.style,
      operations: line.style.operations.map((op) => {
        const nextSmv = payload.operationSmvOverrides?.[op.id];
        return typeof nextSmv === 'number' && Number.isFinite(nextSmv) && nextSmv > 0
          ? { ...op, smvMin: nextSmv }
          : op;
      }),
    };
  }
  if (typeof payload.wipCap === 'number' && Number.isFinite(payload.wipCap) && payload.wipCap >= 1) {
    line.wipCap = Math.round(payload.wipCap);
  }
  if (payload.shocks) {
    ensureShockBuckets(state);
    const desiredKeys = new Set(payload.shocks.map(shockKey));
    const issueBucket = state.issueShocksByLine![line.id]!;
    const coveredByIssues = new Set<string>();
    for (const [k, list] of Object.entries(issueBucket)) {
      const kept = list.filter((s) => desiredKeys.has(shockKey(s)));
      if (kept.length === 0) {
        delete issueBucket[k];
      } else {
        issueBucket[k] = kept;
        for (const s of kept) {
          coveredByIssues.add(shockKey(s));
        }
      }
    }
    state.manualShocksByLine![line.id] = payload.shocks.filter((s) => !coveredByIssues.has(shockKey(s)));
    recomputeLineShocks(state, line.id);
  }
  if (payload.po) {
    if (payload.po.cutoffDate && payload.po.cutoffDate !== state.po.cutoffDate) {
      state.poCutoffCustom = true;
    }
    state.po = { ...state.po, ...payload.po };
  }
  state.activeLineId = line.id;
  await savePlantState(state);

  const projects = await listJiraProjects();
  return buildDashboardPayload(state, projects);
});

resolver.define<{ issueKey?: string; lineId?: string }>('applyRebalance', async ({ payload, context }) => {
  const state = await loadPlantState();
  const contextIssueKey = (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key;
  const committed = await commitLineRebalance(state, {
    lineId: payload?.lineId,
    issueKey: payload?.issueKey ?? contextIssueKey,
    reason: 'Applied by floor supervisor from LinePulse dashboard.',
  });
  const projects = await listJiraProjects();
  return buildDashboardPayload(committed.state, projects);
});

resolver.define<{ issueKey?: string }>('getIssuePanelContext', async ({ payload, context }) => {
  const state = await loadPlantState();
  const issueKey =
    payload?.issueKey ?? (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key;
  const projects = await listJiraProjects();
  const dashboard = buildDashboardPayload(state, projects);
  if (!issueKey) {
    return { ...dashboard, issueContext: null };
  }

  const issue = await getJiraIssue(issueKey);
  const parsed = parseJiraIssueToShocks(
    {
      summary: issue.fields.summary,
      description: issue.fields.description,
      labels: issue.fields.labels,
    },
    state.lines,
    state.activeLineId
  );
  const combinedShocks = mergeShockLists(state.shocksByLine[parsed.lineId] ?? [], parsed.shocks);
  const preview = evaluateScenario(state, {
    lineId: parsed.lineId,
    shocks: combinedShocks,
    todayDate: todayUtcDate(),
  });
  const labels = issue.fields.labels ?? [];
  const isPoIssue = labels.includes('linepulse-po') || issue.fields.summary.includes('[PO-');

  return {
    ...dashboard,
    issueContext: {
      issueKey: issue.key,
      summary: issue.fields.summary,
      labels,
      statusName: issue.fields.status?.name ?? 'Open',
      isPoIssue,
      isDisruption: parsed.isDisruption,
      lineId: preview.line.id,
      lineName: preview.line.name,
      parsedShocks: parsed.shocks,
      combinedShocks,
      beforeOutputPerHour: preview.plan.before.sim.outputPerHour,
      naiveOutputPerHour: preview.plan.naiveFix.sim.outputPerHour,
      afterOutputPerHour: preview.plan.after.sim.outputPerHour,
      beforeWaitPct: preview.plan.before.sim.operatorWaitPct,
      naiveWaitPct: preview.plan.naiveFix.sim.operatorWaitPct,
      afterWaitPct: preview.plan.after.sim.operatorWaitPct,
      beforeBottleneck: preview.plan.before.sim.bottleneckOperationId,
      naiveBottleneck: preview.plan.naiveFix.sim.bottleneckOperationId,
      afterBottleneck: preview.plan.after.sim.bottleneckOperationId,
      beforePoRisk: preview.beforePoRisk.status,
      naivePoRisk: preview.naivePoRisk.status,
      afterPoRisk: preview.afterPoRisk.status,
      gainVsNaivePct: preview.plan.outputGainVsNaivePct,
      extraPieces: preview.econDiff.extraPieces,
      extraRevenueUsd: preview.econDiff.extraRevenueUSD,
      moves: preview.plan.moves,
    },
  };
});

resolver.define<{ issueKey?: string }>('postIssuePlan', async ({ payload, context }) => {
  const issueKey =
    payload?.issueKey ?? (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key;
  if (!issueKey) {
    throw new Error('No active Jira issue key found.');
  }
  const result = await rovoPostIssuePlan({ issueKey });
  const state = await loadPlantState();
  const projects = await listJiraProjects();
  return {
    ...buildDashboardPayload(state, projects),
    actionNotice: `Posted deterministic plan for ${issueKey} -> ${result.commentedIssueKeys.join(', ')}`,
  };
});

resolver.define<{ issueKey?: string; lineId?: string; currency?: string }>(
  'postHandoverToJira',
  async ({ payload, context }) => {
    const state = await loadPlantState();
    const issueKey =
      payload?.issueKey ?? (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key;
    const posted = await postHandoverComment(state, {
      issueKey,
      lineId: payload?.lineId,
      currency: payload?.currency,
    });
    const projects = await listJiraProjects();
    return {
      ...buildDashboardPayload(state, projects),
      actionNotice: `Shift Handover & Bonus Sheet posted to ${posted.targetIssueKey}.`,
    };
  }
);

resolver.define<{ projectKey?: string }>('syncJiraIssues', async ({ payload }) => {
  let state = await loadPlantState();
  const projectKey = payload?.projectKey ?? state.selectedProjectKey;
  if (!projectKey) {
    throw new Error('Select a Jira project first.');
  }
  state.selectedProjectKey = projectKey;
  const issues = await searchOpenProjectIssues(projectKey);
  const today = todayUtcDate();
  const openKeys = new Set(issues.map((i) => i.key));
  for (const issue of issues) {
    const result = await processDisruptionIssue(
      state,
      {
        key: issue.key,
        summary: issue.fields.summary,
        description: extractAdfText(issue.fields.description),
        labels: issue.fields.labels,
        projectKey,
        isDone: false,
      },
      today
    );
    state = result.state;
  }

  ensureShockBuckets(state);
  const trackedKeys = new Set<string>();
  for (const byIssue of Object.values(state.issueShocksByLine ?? {})) {
    for (const k of Object.keys(byIssue)) {
      if (!openKeys.has(k)) {
        trackedKeys.add(k);
      }
    }
  }
  for (const trackedKey of trackedKeys) {
    let summary = trackedKey;
    let shouldClear = false;
    try {
      const fetched = await getJiraIssue(trackedKey);
      summary = fetched.fields.summary || trackedKey;
      shouldClear =
        fetched.fields.status?.statusCategory?.key === 'done' ||
        fetched.fields.status?.name?.toLowerCase() === 'done';
    } catch {
      shouldClear = true;
    }
    if (shouldClear) {
      const cleared = await processDisruptionIssue(
        state,
        { key: trackedKey, summary, isDone: true },
        today
      );
      state = cleared.state;
    }
  }
  const projects = await listJiraProjects();
  return buildDashboardPayload(state, projects);
});

export const handler = resolver.getDefinitions();

export async function onJiraIssueEvent(event: JiraIssueEventPayload): Promise<void> {
  await handleJiraIssueTrigger(event);
}

export {
  rovoGetPoStatus,
  rovoSimulateShock,
  rovoGetHandoverBrief,
  rovoApplyRebalance,
  rovoPostIssuePlan,
};
