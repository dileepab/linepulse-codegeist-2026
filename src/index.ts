import Resolver from '@forge/resolver';
import {
  DEMO_SHOCKS,
  GSD_DEMO_SHOCKS_BY_LINE,
  addSpareMachineToLine,
  buildCustomGsdLine,
  computeGsdMetrics,
  createDemoPo,
  createLineDemoPo,
  isSupportedCurrency,
  parseGsdPasteText,
  removeSpareMachineFromLine,
  type CustomOperationInput,
  type Currency,
  type MachineType,
  type ProductionLine,
  type ProductionOrder,
  type ShockEvent,
  type SpareMachineRequest,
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
import { createJiraIssue, getJiraIssue, listJiraProjects, searchOpenProjectIssues } from './forge/jiraContext';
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

function extractSiteUrl(context: unknown): string | undefined {
  const raw = (context as { siteUrl?: unknown })?.siteUrl;
  return typeof raw === 'string' && raw.startsWith('http') ? raw.replace(/\/+$/, '') : undefined;
}

function buildDashboardPayload(
  state: PlantState,
  projects: Awaited<ReturnType<typeof listJiraProjects>>,
  options: { lineId?: string; shocks?: ShockEvent[]; siteUrl?: string } = {}
) {
  const evalResult = evaluateScenario(state, {
    lineId: options.lineId,
    shocks: options.shocks,
    todayDate: todayUtcDate(),
  });

  return {
    ...(options.siteUrl ? { siteUrl: options.siteUrl } : {}),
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
    supervisorFix: {
      capacity: evalResult.plan.supervisorFix.capacity,
      sim: evalResult.plan.supervisorFix.sim,
      economics: evalResult.supervisorEcon,
      poRisk: evalResult.supervisorPoRisk,
      moves: evalResult.plan.supervisorFix.moves,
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
  return buildDashboardPayload(state, projects, { siteUrl: extractSiteUrl(context) });
});

resolver.define<{ projectKey: string }>('selectProject', async ({ payload, context }) => {
  const state = await loadPlantState();
  state.selectedProjectKey = payload.projectKey;
  await savePlantState(state);
  const projects = await listJiraProjects();
  return buildDashboardPayload(state, projects, { siteUrl: extractSiteUrl(context) });
});

resolver.define<{ lineId: string; withSampleShocks?: boolean }>('selectLine', async ({ payload, context }) => {
  const state = await loadPlantState();
  const selectedLine = state.lines.find((l) => l.id === payload.lineId);
  if (selectedLine) {
    state.activeLineId = payload.lineId;
    if (!state.poCutoffCustom) {
      if (selectedLine.id.startsWith('line-custom-')) {
        state.po = {
          id: `PO-${selectedLine.id.replace(/^line-custom-/, '').slice(0, 8).toUpperCase()}`,
          styleId: selectedLine.style.styleId,
          lineId: selectedLine.id,
          quantity: 1500,
          completedQty: 0,
          cutoffDate: state.po.cutoffDate,
        };
      } else {
        const nextPo =
          createLineDemoPo(payload.lineId, state.po.cutoffDate) ??
          { ...createDemoPo(todayUtcDate(), 3), cutoffDate: state.po.cutoffDate };
        state.po = nextPo;
      }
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
  return buildDashboardPayload(state, projects, { siteUrl: extractSiteUrl(context) });
});

resolver.define<{ currency: Currency }>('setCurrency', async ({ payload, context }) => {
  const state = await loadPlantState();
  const next = typeof payload?.currency === 'string' ? payload.currency.toUpperCase() : '';
  if (isSupportedCurrency(next)) {
    state.currency = next;
    await savePlantState(state);
  }
  const projects = await listJiraProjects();
  return buildDashboardPayload(state, projects, { siteUrl: extractSiteUrl(context) });
});

resolver.define<{ projectKey: string; lineId?: string }>('seedDemoScenario', async ({ payload, context }) => {
  const projectKey = payload?.projectKey;
  if (!projectKey) {
    throw new Error('Select a Jira project before seeding demo data.');
  }
  const state = await seedEnterpriseDemo(projectKey, todayUtcDate(), payload?.lineId);
  const projects = await listJiraProjects();
  return buildDashboardPayload(state, projects, { siteUrl: extractSiteUrl(context) });
});

resolver.define('resetDemoScenario', async ({ context }) => {
  const state = await resetEnterpriseDemo(true);
  const projects = await listJiraProjects();
  return buildDashboardPayload(state, projects, { siteUrl: extractSiteUrl(context) });
});

resolver.define<{
  styleName: string;
  styleCode?: string;
  manpower: number;
  operations?: CustomOperationInput[];
  pastedText?: string;
  spareMachines?: SpareMachineRequest[];
  poQuantity?: number;
  poCutoffDate?: string;
}>('createCustomStyle', async ({ payload }) => {
  const state = await loadPlantState();
  const operations =
    payload.operations && payload.operations.length > 0
      ? payload.operations
      : parseGsdPasteText(payload.pastedText ?? '');

  const customCount = state.lines.filter((l) => l.id.startsWith('line-custom-')).length;
  if (customCount >= 10) {
    throw new Error('Maximum of 10 custom GSD styles stored; click Reset before adding more.');
  }

  let customLine = buildCustomGsdLine({
    styleName: payload.styleName,
    styleCode: payload.styleCode,
    manpower: payload.manpower,
    operations,
    spareMachines: payload.spareMachines,
  });

  const existingIds = new Set(state.lines.map((l) => l.id));
  if (existingIds.has(customLine.id)) {
    let suffix = 2;
    while (existingIds.has(`${customLine.id}-${suffix}`)) {
      suffix += 1;
    }
    customLine = {
      ...customLine,
      id: `${customLine.id}-${suffix}`,
      style: {
        ...customLine.style,
        styleId: `${customLine.style.styleId}-${suffix}`,
      },
    };
  }

  state.lines.push(customLine);
  state.activeLineId = customLine.id;
  ensureShockBuckets(state);

  const validQty = Number(payload.poQuantity);
  const cutoffDate = payload.poCutoffDate || state.po.cutoffDate;
  if (payload.poCutoffDate && payload.poCutoffDate !== state.po.cutoffDate) {
    state.poCutoffCustom = true;
  }
  const cleanCode = (payload.styleCode ?? '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  state.po = {
    id: cleanCode ? `PO-${cleanCode.slice(0, 12)}` : `PO-CUSTOM-${customCount + 1}`,
    styleId: customLine.style.styleId,
    lineId: customLine.id,
    quantity: Number.isFinite(validQty) && validQty > 0 ? Math.round(validQty) : 1500,
    completedQty: 0,
    cutoffDate,
  };

  await savePlantState(state);
  const projects = await listJiraProjects();
  return {
    ...buildDashboardPayload(state, projects),
    actionNotice: `Created custom GSD line "${customLine.name}" (${customLine.machines.length} W/P).`,
  };
});

resolver.define<{ lineId?: string; machineCode: string; count?: number }>(
  'addSpareMachine',
  async ({ payload }) => {
    const state = await loadPlantState();
    const targetId = payload.lineId ?? state.activeLineId;
    const idx = state.lines.findIndex((l) => l.id === targetId);
    if (idx === -1) {
      throw new Error(`Unknown line "${targetId}"`);
    }
    const { line: updated, addedIds } = addSpareMachineToLine(
      state.lines[idx]!,
      payload.machineCode,
      payload.count ?? 1
    );
    state.lines[idx] = updated;
    await savePlantState(state);
    const projects = await listJiraProjects();
    return {
      ...buildDashboardPayload(state, projects),
      actionNotice: `Added spare machine(s): ${addedIds.join(', ')}`,
    };
  }
);

resolver.define<{ lineId?: string; machineId: string }>(
  'removeSpareMachine',
  async ({ payload }) => {
    const state = await loadPlantState();
    const targetId = payload.lineId ?? state.activeLineId;
    const idx = state.lines.findIndex((l) => l.id === targetId);
    if (idx === -1) {
      throw new Error(`Unknown line "${targetId}"`);
    }
    state.lines[idx] = removeSpareMachineFromLine(state.lines[idx]!, payload.machineId);
    ensureShockBuckets(state);
    const isRemovedDown = (s: ShockEvent) =>
      !(s.type === 'MACHINE_DOWN' && s.machineId === payload.machineId);
    state.manualShocksByLine![targetId] = (state.manualShocksByLine![targetId] ?? []).filter(
      isRemovedDown
    );
    recomputeLineShocks(state, targetId);
    await savePlantState(state);
    const projects = await listJiraProjects();
    return {
      ...buildDashboardPayload(state, projects),
      actionNotice: `Removed standby spare machine ${payload.machineId}.`,
    };
  }
);

resolver.define<{
  lineId?: string;
  operatorId: string;
  name?: string;
  skills?: Partial<Record<MachineType, number>>;
}>('updateOperatorProfile', async ({ payload }) => {
  const state = await loadPlantState();
  const targetId = payload.lineId ?? state.activeLineId;
  const line = state.lines.find((l) => l.id === targetId);
  if (!line) {
    throw new Error(`Unknown line "${targetId}"`);
  }
  const opIdx = line.operators.findIndex((o) => o.id === payload.operatorId);
  if (opIdx === -1) {
    throw new Error(`Unknown operator "${payload.operatorId}"`);
  }
  const existingOp = line.operators[opIdx]!;
  const nextName =
    typeof payload.name === 'string' && payload.name.trim().length > 0
      ? payload.name.trim().slice(0, 48)
      : existingOp.name;

  let nextSkills = { ...existingOp.skills };
  if (payload.skills && typeof payload.skills === 'object') {
    const cleaned: Partial<Record<MachineType, number>> = {};
    const validTypes: MachineType[] = [
      'SNLS',
      'DNLS',
      'OVERLOCK',
      'FLATLOCK',
      'ZIGZAG',
      'BARTACK',
      'QC',
      'MANUAL',
    ];
    for (const mType of validTypes) {
      const rawVal = payload.skills[mType];
      if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal >= 0.6) {
        cleaned[mType] = Math.min(1.3, Number(rawVal.toFixed(2)));
      }
    }
    nextSkills = cleaned;
  }

  line.operators[opIdx] = {
    ...existingOp,
    name: nextName,
    skills: nextSkills,
  };

  await savePlantState(state);
  const projects = await listJiraProjects();
  return {
    ...buildDashboardPayload(state, projects),
    actionNotice: `Updated operator ${nextName} (${existingOp.id}) & recalculated balance.`,
  };
});

resolver.define<{
  lineId?: string;
  shocks?: ShockEvent[];
  operationSmvOverrides?: Record<string, number>;
  wipCap?: number;
  po?: Partial<ProductionOrder>;
}>('runCustomSimulation', async ({ payload, context }) => {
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
  return buildDashboardPayload(state, projects, { siteUrl: extractSiteUrl(context) });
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
  const siteUrl = extractSiteUrl(context);
  const projects = await listJiraProjects();
  if (!issueKey) {
    return { ...buildDashboardPayload(state, projects, { siteUrl }), issueContext: null };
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
  const dashboard = buildDashboardPayload(state, projects, {
    lineId: parsed.lineId,
    shocks: combinedShocks,
    siteUrl,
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
      supervisorOutputPerHour: preview.plan.supervisorFix.sim.outputPerHour,
      supervisorPoRisk: preview.supervisorPoRisk.status,
      gainVsSupervisorPct: preview.plan.outputGainVsSupervisorPct,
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

resolver.define<{
  projectKey?: string;
  lineId?: string;
  callType: 'MECHANIC' | 'STORES_TRIM' | 'QUALITY_QC';
  machineId?: string;
  operationId?: string;
  supplyItem?: string;
  reworkPct?: number;
  note?: string;
}>('dispatchFloorCall', async ({ payload, context }) => {
  let state = await loadPlantState();
  const projects = await listJiraProjects();
  const projectKey = payload?.projectKey ?? state.selectedProjectKey ?? projects[0]?.key;
  if (!projectKey) {
    throw new Error('Select a Jira project first before dispatching a floor call.');
  }
  state.selectedProjectKey = projectKey;

  const line = state.lines.find((l) => l.id === (payload?.lineId ?? state.activeLineId)) ?? state.lines[0]!;
  state.activeLineId = line.id;

  const targetMachine =
    line.machines.find((m) => m.id === payload?.machineId) ??
    line.machines.find((m) => line.assignments.some((a) => a.machineId === m.id)) ??
    line.machines[0]!;
  const assignedOpId =
    payload?.operationId ??
    line.assignments.find((a) => a.machineId === targetMachine.id)?.operationId ??
    line.style.operations[0]!.id;
  const targetOp =
    line.style.operations.find((o) => o.id === assignedOpId) ?? line.style.operations[0]!;
  const sqNo = targetOp.seqNo ?? line.style.operations.indexOf(targetOp) + 1;

  let summary = '';
  let deptName = '';
  let slaText = '';
  let labels: string[] = ['linepulse-andon'];
  const extraNote = payload?.note?.trim() ? `Supervisor Note: ${payload.note.trim()}` : '';

  if (payload?.callType === 'STORES_TRIM') {
    const item = payload.supplyItem?.trim() || 'Thread / Broken Needle Exchange';
    summary = `[SUPPLY] ${item} at ${targetMachine.id} — SQ ${sqNo}: ${targetOp.name} (${line.id})`;
    deptName = 'Trim Stores & Needle Room';
    slaText = '10 min response SLA';
    labels = ['linepulse-andon', 'dept-stores', 'linepulse-supply'];
  } else if (payload?.callType === 'QUALITY_QC') {
    const pct = Math.min(50, Math.max(5, Math.round(Number(payload.reworkPct) || 20)));
    summary = `[REWORK] Inline AQL Defect (${pct}%) on ${targetOp.name} (${line.id})`;
    deptName = 'Inline Quality / AQL Team';
    slaText = '15 min response SLA';
    labels = ['linepulse-andon', 'dept-qc', 'linepulse-rework'];
  } else {
    const reason = payload?.supplyItem?.trim() || 'Machine Breakdown / Looper Fault';
    summary = `[BREAKDOWN] ${targetMachine.id} (${targetMachine.machineCode || targetMachine.type}) — ${reason} (${line.id})`;
    deptName = 'Engineering / Mechanic Dept';
    slaText = '15 min response SLA';
    labels = ['linepulse-andon', 'dept-mechanic', 'linepulse-breakdown'];
  }

  const descriptionParagraphs = [
    `Shop-Floor Andon Call dispatched from ${line.name} to ${deptName} (${slaText}).`,
    `Workstation: ${targetMachine.id} (SQ ${sqNo} — ${targetOp.name}) | Linked Export PO: ${state.po.id}.`,
    `Off-Standard Policy: Lost minutes beyond SLA are attributed to ${deptName} delay so operator efficiency and fair team bonus are protected.`,
    ...(extraNote ? [extraNote] : []),
    'Mark this Jira issue Done once resolved on the floor to auto-clear the station hold in LinePulse.',
  ];

  const created = await createJiraIssue({
    projectKey,
    summary,
    descriptionParagraphs,
    labels,
  });

  const processed = await processDisruptionIssue(
    state,
    {
      key: created.key,
      summary,
      description: descriptionParagraphs.join(' '),
      labels,
      projectKey,
      isDone: false,
    },
    todayUtcDate()
  );
  state = processed.state;

  return {
    ...buildDashboardPayload(state, projects, { siteUrl: extractSiteUrl(context) }),
    actionNotice: `Dispatched ${created.key} to ${deptName} (${slaText}) — off-standard delay attributed & U-line rebalance ready.`,
  };
});

resolver.define<{ projectKey?: string }>('syncJiraIssues', async ({ payload, context }) => {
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
  return buildDashboardPayload(state, projects, { siteUrl: extractSiteUrl(context) });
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
