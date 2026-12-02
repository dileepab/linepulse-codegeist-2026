import Resolver from '@forge/resolver';
import {
  applyShocks,
  assessPo,
  compareEconomics,
  computeCapacity,
  computeShiftEconomics,
  rebalance,
  simulateShift,
  type Currency,
  type ProductionLine,
  type ProductionOrder,
  type ShockEvent,
} from './domain';
import { resetEnterpriseDemo, seedEnterpriseDemo } from './forge/demoSeeder';
import { handleJiraIssueTrigger, processDisruptionIssue, type JiraIssueEventPayload } from './forge/eventTriggers';
import { listJiraProjects, postIssueComment, searchOpenProjectIssues } from './forge/jiraContext';
import { extractAdfText } from './forge/shockParser';
import { loadPlantState, savePlantState, type PlantState } from './forge/storage';

const resolver = new Resolver();

function todayUtcDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function buildDashboardPayload(state: PlantState, projects: Awaited<ReturnType<typeof listJiraProjects>>) {
  const activeLine = state.lines.find((l) => l.id === state.activeLineId) ?? state.lines[0]!;
  const shocks = state.shocksByLine[activeLine.id] ?? [];
  const effective = applyShocks(activeLine, shocks);

  const baselineCap = computeCapacity(activeLine, effective);
  const baselineSim = simulateShift(activeLine, shocks);
  const plan = rebalance(activeLine, shocks);

  const beforeEcon = computeShiftEconomics(activeLine, plan.before.sim, effective.presentOperatorIds, state.payroll);
  const afterEcon = computeShiftEconomics(
    plan.after.line,
    plan.after.sim,
    effective.presentOperatorIds,
    state.payroll
  );
  const econDiff = compareEconomics(beforeEcon, afterEcon);

  const today = todayUtcDate();
  const beforePoRisk = assessPo(state.po, plan.before.sim.outputPerHour, today);
  const afterPoRisk = assessPo(state.po, plan.after.sim.outputPerHour, today);

  return {
    projects,
    selectedProjectKey: state.selectedProjectKey,
    activeLineId: activeLine.id,
    currency: state.currency,
    lines: state.lines.map((l) => ({ id: l.id, name: l.name, dataSource: l.dataSource })),
    activeLine,
    shocks,
    po: state.po,
    payroll: state.payroll,
    seeded: state.seeded,
    recentEvents: state.recentEvents,
    baseline: {
      capacity: baselineCap,
      sim: baselineSim,
      economics: beforeEcon,
      poRisk: beforePoRisk,
    },
    rebalancePreview: {
      plan,
      afterEconomics: afterEcon,
      economicsDiff: econDiff,
      afterPoRisk,
    },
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

resolver.define<{ lineId: string }>('selectLine', async ({ payload }) => {
  const state = await loadPlantState();
  if (state.lines.some((l) => l.id === payload.lineId)) {
    state.activeLineId = payload.lineId;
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

resolver.define<{ projectKey: string }>('seedDemoScenario', async ({ payload }) => {
  const projectKey = payload?.projectKey;
  if (!projectKey) {
    throw new Error('Select a Jira project before seeding demo data.');
  }
  const state = await seedEnterpriseDemo(projectKey, todayUtcDate());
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
    state.shocksByLine[line.id] = payload.shocks;
  }
  if (payload.po) {
    state.po = { ...state.po, ...payload.po };
  }
  state.activeLineId = line.id;
  await savePlantState(state);

  const projects = await listJiraProjects();
  return buildDashboardPayload(state, projects);
});

resolver.define('applyRebalance', async () => {
  const state = await loadPlantState();
  const idx = state.lines.findIndex((l) => l.id === state.activeLineId);
  const line = state.lines[idx]!;
  const shocks = state.shocksByLine[line.id] ?? [];

  const plan = rebalance(line, shocks);
  state.lines[idx] = plan.after.line;

  if (state.seeded?.poIssueKey) {
    const today = todayUtcDate();
    const afterRisk = assessPo(state.po, plan.after.sim.outputPerHour, today);
    await postIssueComment(state.seeded.poIssueKey, [
      `[LinePulse Rebalance Applied] ${line.name} updated by supervisor.`,
      `New Output: ${plan.after.sim.outputPerHour.toFixed(1)} pcs/h | Operator Wait: ${plan.after.sim.operatorWaitPct.toFixed(1)}% | PO Risk: ${afterRisk.status}.`,
    ]);
  }

  await savePlantState(state);
  const projects = await listJiraProjects();
  return buildDashboardPayload(state, projects);
});

resolver.define<{ projectKey?: string }>('syncJiraIssues', async ({ payload }) => {
  let state = await loadPlantState();
  const projectKey = payload?.projectKey ?? state.selectedProjectKey;
  if (!projectKey) {
    throw new Error('Select a Jira project first.');
  }
  state.selectedProjectKey = projectKey;
  const issues = await searchOpenProjectIssues(projectKey);
  const today = todayUtcDate();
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
  const projects = await listJiraProjects();
  return buildDashboardPayload(state, projects);
});

export const handler = resolver.getDefinitions();

export async function onJiraIssueEvent(event: JiraIssueEventPayload): Promise<void> {
  await handleJiraIssueTrigger(event);
}
