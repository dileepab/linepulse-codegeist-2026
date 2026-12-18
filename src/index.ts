import Resolver from '@forge/resolver';
import {
  addSpareMachineToLine,
  buildCustomGsdLine,
  computeGsdMetrics,
  isSupportedCurrency,
  parseGsdPasteText,
  removeSpareMachineFromLine,
  sampleShocksForLine,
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
  isLinePulsePoIssue,
  mergeShockLists,
  postHandoverComment,
  rovoApplyRebalance,
  rovoGetHandoverBrief,
  rovoGetPoStatus,
  rovoPostIssuePlan,
  rovoSimulateShock,
  todayUtcDate,
  trackOpenIssueShocks,
} from './forge/agentActions';
import { resetEnterpriseDemo, seedEnterpriseDemo } from './forge/demoSeeder';
import {
  errorLogDetail,
  formatShockList,
  handleJiraIssueTrigger,
  isIssueTracked,
  openIssueNotProcessedOutcome,
  processDisruptionIssue,
  shortErrorText,
  type JiraIssueEventPayload,
} from './forge/eventTriggers';
import {
  JiraHttpError,
  createJiraIssue,
  getJiraIssue,
  isIssueStatusDone,
  jiraErrorStatus,
  listJiraProjects,
  logError,
  resolveStandardIssueTypeId,
  searchOpenProjectIssues,
} from './forge/jiraContext';
import { extractAdfText, parseJiraIssueToShocks } from './forge/shockParser';
import {
  PlantStateTooLargeError,
  assertValidCutoffDate,
  ensureShockBuckets,
  loadPlantState,
  recomputeLineShocks,
  savePlantState,
  setActiveLine,
  shockKey,
  withoutIssueShocks,
  type PlantState,
} from './forge/storage';

const resolver = new Resolver();

/** " · Warning: …" suffix for an action notice when some Jira comments could not be posted. */
function formatCommentWarnings(warnings: string[]): string {
  const unique = Array.from(new Set(warnings));
  return unique.length > 0 ? ` · Warning: ${unique.join('; ')}.` : '';
}

function extractSiteUrl(context: unknown): string | undefined {
  const raw = (context as { siteUrl?: unknown })?.siteUrl;
  return typeof raw === 'string' && raw.startsWith('http') ? raw.replace(/\/+$/, '') : undefined;
}

/** A line's evaluation; `skippedShocks` are the shocks left out because the engine threw with them. */
interface SafeEvaluation {
  evalResult: ReturnType<typeof evaluateScenario>;
  skippedShocks: ShockEvent[];
  /** Short text of the engine's error, when shocks were left out. */
  engineError?: string;
}

/**
 * evaluateScenario that does not lock the screen when the rebalance engine throws on a line's shocks:
 * the line is evaluated again with its shocks added back one at a time, in order, each kept only while
 * the engine still accepts it. The shocks left out are returned (and written to the Forge log) for the
 * caller's warning. A line that fails with no shocks at all rethrows.
 */
function evaluateScenarioSafely(
  state: PlantState,
  options: { lineId?: string; shocks?: ShockEvent[] } = {}
): SafeEvaluation {
  const todayDate = todayUtcDate();
  try {
    return { evalResult: evaluateScenario(state, { ...options, todayDate }), skippedShocks: [] };
  } catch (err) {
    let evalResult = evaluateScenario(state, { lineId: options.lineId, shocks: [], todayDate });
    const allShocks = options.shocks ?? state.shocksByLine[evalResult.line.id] ?? [];
    const kept: ShockEvent[] = [];
    const skippedShocks: ShockEvent[] = [];
    for (const shock of allShocks) {
      try {
        evalResult = evaluateScenario(state, { lineId: options.lineId, shocks: [...kept, shock], todayDate });
        kept.push(shock);
      } catch {
        skippedShocks.push(shock);
      }
    }
    logError(
      `could not evaluate ${evalResult.line.id} with all its shocks; left out ${formatShockList(skippedShocks)}: ${errorLogDetail(err)}`
    );
    return { evalResult, skippedShocks, engineError: shortErrorText(err) };
  }
}

/** The shocks the engine could not take, with its short error: what a warning names. */
type EngineSkip = Pick<SafeEvaluation, 'skippedShocks' | 'engineError'>;

/**
 * The short "Warning: …" shown on the dashboard and the issue panel when shocks were left out. In the
 * issue panel (`issue` given), a left-out shock is the issue's own when the issue adds it (`ownShocks`)
 * or no other source on the line holds it (`otherShocks`: the line's stored shocks without those
 * LinePulse tracks for this issue). The dashboard and Reset cannot clear the issue's own shocks (the
 * panel adds them back), so the advice names the issue.
 */
function engineWarningText(
  lineName: string,
  skip: EngineSkip | undefined,
  issue?: { key: string; ownShocks: ShockEvent[]; otherShocks: ShockEvent[] }
): string | undefined {
  if (!skip || skip.skippedShocks.length === 0) {
    return undefined;
  }
  const them = skip.skippedShocks.length === 1 ? 'it' : 'them';
  const own = new Set((issue?.ownShocks ?? []).map(shockKey));
  const other = new Set((issue?.otherShocks ?? []).map(shockKey));
  const fromIssue = (s: ShockEvent) => own.has(shockKey(s)) || !other.has(shockKey(s));
  const advice =
    !issue || !skip.skippedShocks.some(fromIssue)
      ? `Clear ${them} on the LinePulse dashboard or click Reset.`
      : !skip.skippedShocks.some((s) => other.has(shockKey(s)))
        ? `Edit or close ${issue.key} to remove ${them}.`
        : `Edit or close ${issue.key}, and clear ${them} on the LinePulse dashboard or click Reset.`;
  return `Warning: LinePulse could not rebalance ${lineName} with ${formatShockList(skip.skippedShocks)} (${skip.engineError ?? 'engine error'}), so the figures leave ${them} out. ${advice}`;
}

/**
 * The handover brief of a line (its stored shocks). When the engine throws on them, the brief is built
 * without the shocks it cannot take (`fallback`). `lineEvaluation` is the caller's safe evaluation of
 * the line, so the one-shock-at-a-time search runs at most once per call: of the same stored shocks
 * (`sameShocks`), it is reused as is; of other shocks (the issue panel adds the issue's own), the
 * stored shocks without the ones it left out are tried first.
 */
function buildHandoverBriefSafely(
  state: PlantState,
  lineId: string,
  lineEvaluation?: { evaluation: SafeEvaluation; sameShocks: boolean }
): { brief: ReturnType<typeof buildHandoverBriefData>; fallback?: EngineSkip } {
  const options = { lineId, currency: state.currency };
  const withShocks = (shocks: ShockEvent[]): PlantState => ({
    ...state,
    shocksByLine: { ...state.shocksByLine, [lineId]: shocks },
  });
  const known = lineEvaluation?.evaluation;
  if (known && lineEvaluation.sameShocks && known.skippedShocks.length > 0) {
    return { brief: buildHandoverBriefData(withShocks(known.evalResult.shocks), options), fallback: known };
  }
  try {
    return { brief: buildHandoverBriefData(state, options) };
  } catch (err) {
    const knownKeys = new Set((known?.skippedShocks ?? []).map(shockKey));
    const stored = state.shocksByLine[lineId] ?? [];
    const left = stored.filter((s) => knownKeys.has(shockKey(s)));
    if (left.length > 0) {
      try {
        const brief = buildHandoverBriefData(withShocks(stored.filter((s) => !knownKeys.has(shockKey(s)))), options);
        logError(
          `could not build the handover brief of ${lineId} with all its shocks; left out ${formatShockList(left)}: ${errorLogDetail(err)}`
        );
        return { brief, fallback: { skippedShocks: left, engineError: shortErrorText(err) } };
      } catch {
        // The engine fails without those shocks too: the search below finds the ones to leave out.
      }
    }
    const fallback = evaluateScenarioSafely(state, { lineId });
    return { brief: buildHandoverBriefData(withShocks(fallback.evalResult.shocks), options), fallback };
  }
}

/**
 * When posting the handover sheet failed because the rebalance engine throws on the line's stored
 * shocks: a short error that names them (the detail goes to the Forge log), so no sheet that leaves
 * a shock out is posted. Undefined for any other failure, which is rethrown as it is.
 */
function handoverEngineRefusal(state: PlantState, lineId: string | undefined, err: unknown): Error | undefined {
  if (err instanceof PlantStateTooLargeError || err instanceof JiraHttpError) {
    return undefined;
  }
  let check: SafeEvaluation;
  try {
    check = evaluateScenarioSafely(state, { lineId });
  } catch {
    return undefined;
  }
  // Only the engine's own error on these shocks is reworded (e.g. not "Seed a Jira demo … first").
  if (check.skippedShocks.length === 0 || check.engineError !== shortErrorText(err)) {
    return undefined;
  }
  logError(`handover sheet of ${check.evalResult.line.id} not posted: ${shortErrorText(err)}`);
  const them = check.skippedShocks.length === 1 ? 'it' : 'them';
  return new Error(
    `The handover sheet was not posted: LinePulse could not rebalance ${check.evalResult.line.name} with ${formatShockList(check.skippedShocks)} (${check.engineError}). Clear ${them} on the LinePulse dashboard or click Reset, then post it again.`
  );
}

/**
 * The dashboard / issue panel payload. It always loads: when the rebalance engine throws on the line's
 * shocks, the figures leave those shocks out (`skippedShocks`) and `engineWarning` says so.
 */
function buildDashboardPayload(
  state: PlantState,
  projects: Awaited<ReturnType<typeof listJiraProjects>>,
  options: {
    lineId?: string;
    shocks?: ShockEvent[];
    siteUrl?: string;
    evaluation?: SafeEvaluation;
    /** The issue panel's issue and the shocks it adds itself to `options.shocks`. */
    issue?: { key: string; ownShocks: ShockEvent[] };
  } = {}
) {
  const evaluation =
    options.evaluation ?? evaluateScenarioSafely(state, { lineId: options.lineId, shocks: options.shocks });
  const evalResult = evaluation.evalResult;
  // Without options.shocks the line's figures and its handover brief use the same (stored) shocks.
  const handover = buildHandoverBriefSafely(state, evalResult.line.id, {
    evaluation,
    sameShocks: options.shocks === undefined,
  });
  const engineWarning = engineWarningText(
    evalResult.line.name,
    evaluation.skippedShocks.length > 0 ? evaluation : handover.fallback,
    options.issue
      ? {
          ...options.issue,
          otherShocks: withoutIssueShocks(state, options.issue.key).shocksByLine[evalResult.line.id] ?? [],
        }
      : undefined
  );

  const selectedProjectIssueTypeId = state.selectedProjectKey
    ? state.issueTypeIdByProject?.[state.selectedProjectKey]
    : undefined;

  return {
    ...(options.siteUrl ? { siteUrl: options.siteUrl } : {}),
    projects,
    selectedProjectKey: state.selectedProjectKey,
    ...(selectedProjectIssueTypeId ? { selectedProjectIssueTypeId } : {}),
    activeLineId: evalResult.line.id,
    currency: state.currency,
    lines: state.lines.map((l) => ({ id: l.id, name: l.name, dataSource: l.dataSource })),
    activeLine: evalResult.line,
    shocks: evalResult.shocks,
    skippedShocks: evaluation.skippedShocks,
    ...(engineWarning ? { engineWarning } : {}),
    // The PO of the line shown (evaluateScenario uses poForLine), e.g. the issue's line in the issue panel.
    po: evalResult.po,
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
    sampleShocks: sampleShocksForLine(evalResult.line),
    handoverBrief: handover.brief,
  };
}

/**
 * Looks up the selected project's standard issue type id once per project (for the UI's Machine QR
 * create links) and caches it in plant state. Returns true when the cache changed; a failed lookup is
 * ignored so the dashboard still loads without it.
 */
async function cacheSelectedProjectIssueTypeId(state: PlantState): Promise<boolean> {
  const projectKey = state.selectedProjectKey;
  if (!projectKey || state.issueTypeIdByProject?.[projectKey]) {
    return false;
  }
  try {
    const issueTypeId = await resolveStandardIssueTypeId(projectKey);
    state.issueTypeIdByProject = { ...(state.issueTypeIdByProject ?? {}), [projectKey]: issueTypeId };
    return true;
  } catch {
    return false;
  }
}

resolver.define('getDashboardState', async ({ context }) => {
  const state = await loadPlantState();
  const projects = await listJiraProjects();
  const contextProjectKey = (context as { extension?: { project?: { key?: string } } })?.extension?.project?.key;
  let dirty = false;
  if (!state.selectedProjectKey && contextProjectKey) {
    state.selectedProjectKey = contextProjectKey;
    dirty = true;
  } else if (!state.selectedProjectKey && projects[0]) {
    state.selectedProjectKey = projects[0].key;
    dirty = true;
  }
  if ((await cacheSelectedProjectIssueTypeId(state)) || dirty) {
    await savePlantState(state);
  }
  return buildDashboardPayload(state, projects, { siteUrl: extractSiteUrl(context) });
});

resolver.define<{ projectKey: string }>('selectProject', async ({ payload, context }) => {
  const state = await loadPlantState();
  state.selectedProjectKey = payload.projectKey;
  await cacheSelectedProjectIssueTypeId(state);
  await savePlantState(state);
  const projects = await listJiraProjects();
  return buildDashboardPayload(state, projects, { siteUrl: extractSiteUrl(context) });
});

resolver.define<{ lineId: string; withSampleShocks?: boolean }>('selectLine', async ({ payload, context }) => {
  const state = await loadPlantState();
  const selectedLine = state.lines.find((l) => l.id === payload.lineId);
  if (selectedLine) {
    // A line switch moves to that line's own PO (the one it had when last active, typed quantity
    // included); the vessel cutoff stays plant-wide. Re-selecting the active line keeps its PO.
    setActiveLine(state, selectedLine.id);
    if (payload.withSampleShocks) {
      ensureShockBuckets(state);
      const samples = sampleShocksForLine(selectedLine);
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
  // A re-seed deletes the issues seeded before; those Jira did not delete are named in a warning.
  const deleteWarnings: string[] = [];
  const state = await seedEnterpriseDemo(projectKey, todayUtcDate(), payload?.lineId, deleteWarnings);
  const projects = await listJiraProjects();
  return {
    ...buildDashboardPayload(state, projects, { siteUrl: extractSiteUrl(context) }),
    ...(deleteWarnings.length > 0
      ? {
          actionNotice: `Seeded ${state.seeded?.poIssueKey ?? 'the demo PO'} and ${state.seeded?.shockIssueKey ?? 'the demo disruption'}${formatCommentWarnings(deleteWarnings)}`,
        }
      : {}),
  };
});

resolver.define('resetDemoScenario', async ({ context }) => {
  // The project list comes first: when Jira cannot list projects (e.g. a temporary outage), Reset fails
  // before it deletes anything, instead of wiping the data and then failing the same way.
  const projects = await listJiraProjects();
  // Reset always goes ahead; seeded issues Jira did not delete (e.g. no permission) are named in a warning.
  const deleteWarnings: string[] = [];
  const state = await resetEnterpriseDemo(true, deleteWarnings);
  if (await cacheSelectedProjectIssueTypeId(state)) {
    await savePlantState(state);
  }
  return {
    ...buildDashboardPayload(state, projects, { siteUrl: extractSiteUrl(context) }),
    ...(deleteWarnings.length > 0 ? { actionNotice: `Demo data reset${formatCommentWarnings(deleteWarnings)}` } : {}),
  };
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
  if (payload.poCutoffDate) {
    assertValidCutoffDate(payload.poCutoffDate, todayUtcDate());
  }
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

  // Line names start with the style code ("GSD-POLO-01 — Export Polo ..."); a reused code would add a
  // second line with the same label and the same operator / machine ids.
  const styleCodeOf = (lineName: string) => (lineName.split(' — ')[0] ?? '').trim().toUpperCase();
  const newStyleCode = styleCodeOf(customLine.name);
  const sameCodeLine = state.lines.find((l) => styleCodeOf(l.name) === newStyleCode);
  if (sameCodeLine) {
    throw new Error(
      `Style code "${newStyleCode}" already exists on ${sameCodeLine.name}. Enter a different style code.`
    );
  }

  // Codes that differ only after the 12-character slug ("GSD-POLO-SHIRT-01" / "-02") share the line id
  // and every "cus-<slug>-" operation / operator / machine id: suffix them all, and the PO id.
  const existingIds = new Set(state.lines.map((l) => l.id));
  let idSuffix = '';
  if (existingIds.has(customLine.id)) {
    let suffix = 2;
    while (existingIds.has(`${customLine.id}-${suffix}`)) {
      suffix += 1;
    }
    idSuffix = `-${suffix}`;
    const fromPrefix = `cus-${customLine.id.replace(/^line-custom-/, '')}-`;
    const toPrefix = `cus-${customLine.id.replace(/^line-custom-/, '')}${idSuffix}-`;
    const reId = (id: string) => (id.startsWith(fromPrefix) ? `${toPrefix}${id.slice(fromPrefix.length)}` : id);
    customLine = {
      ...customLine,
      id: `${customLine.id}${idSuffix}`,
      style: {
        ...customLine.style,
        styleId: `${customLine.style.styleId}${idSuffix}`,
        operations: customLine.style.operations.map((op) => ({
          ...op,
          id: reId(op.id),
          predecessors: op.predecessors.map(reId),
        })),
      },
      operators: customLine.operators.map((o) => ({ ...o, id: reId(o.id) })),
      machines: customLine.machines.map((m) => ({ ...m, id: reId(m.id) })),
      assignments: customLine.assignments.map((a) => ({
        ...a,
        operatorId: reId(a.operatorId),
        operationId: reId(a.operationId),
        machineId: reId(a.machineId),
      })),
    };
  }

  state.lines.push(customLine);
  // Remembers the PO of the line being left; the new line's PO is the one typed in the dialog (below).
  setActiveLine(state, customLine.id);
  ensureShockBuckets(state);

  const validQty = Number(payload.poQuantity);
  const cutoffDate = payload.poCutoffDate || state.po.cutoffDate;
  if (payload.poCutoffDate && payload.poCutoffDate !== state.po.cutoffDate) {
    state.poCutoffCustom = true;
  }
  const cleanCode = (payload.styleCode ?? '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  state.po = {
    id: cleanCode ? `PO-${cleanCode.slice(0, 12)}${idSuffix}` : `PO-CUSTOM-${customCount + 1}`,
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
  if (payload.po?.cutoffDate !== undefined) {
    assertValidCutoffDate(payload.po.cutoffDate, todayUtcDate());
  }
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
  // The PO edits below apply to this line's own PO, which stays this line's (lineId pinned).
  setActiveLine(state, line.id);
  if (payload.po) {
    if (payload.po.cutoffDate && payload.po.cutoffDate !== state.po.cutoffDate) {
      state.poCutoffCustom = true;
    }
    state.po = { ...state.po, ...payload.po, lineId: line.id };
  }
  await savePlantState(state);

  const projects = await listJiraProjects();
  return buildDashboardPayload(state, projects, { siteUrl: extractSiteUrl(context) });
});

resolver.define<{ issueKey?: string; lineId?: string }>('applyRebalance', async ({ payload, context }) => {
  const state = await loadPlantState();
  const contextIssueKey = (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key;
  const issueKey = payload?.issueKey ?? contextIssueKey;
  // The issue panel previews an open disruption's shocks merged into its line even when the line does
  // not track them (after Reset / re-seed, or a chip toggled off): track them first (no alert comment),
  // so Apply commits the plan the panel showed.
  const issueLineId = issueKey ? await trackOpenIssueShocks(state, issueKey, payload?.lineId) : undefined;
  const committed = await commitLineRebalance(state, {
    lineId: payload?.lineId ?? issueLineId,
    issueKey,
    reason: 'Applied by floor supervisor from LinePulse dashboard.',
  });
  const projects = await listJiraProjects();
  const { plan, commentedIssueKeys, commentWarnings } = committed;
  const postedTo =
    commentedIssueKeys.length > 0
      ? `plan posted to ${commentedIssueKeys.join(', ')}`
      : commentWarnings.length > 0
        ? 'plan not posted to Jira'
        : // E.g. a line other than the seeded one (the seeded Export PO issue cites another line's PO).
          'plan not posted: no linked Jira issue for this line';
  return {
    ...buildDashboardPayload(committed.state, projects),
    actionNotice: `Applied ${plan.moves.length} move(s) on ${committed.line.name}: ${plan.before.sim.outputPerHour.toFixed(1)} → ${plan.after.sim.outputPerHour.toFixed(1)} pcs/h · ${postedTo}.${formatCommentWarnings(commentWarnings)}`,
  };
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
  // A Done issue's shocks are cleared when it is resolved: preview the line without them, also before
  // the Done trigger / Sync has cleared them (on a copy of the state, which is not saved).
  const statusDone = isIssueStatusDone(issue.fields.status);
  const previewState = statusDone ? withoutIssueShocks(state, issue.key) : state;
  const lineShocks = previewState.shocksByLine[parsed.lineId] ?? [];
  const combinedShocks = statusDone ? lineShocks : mergeShockLists(lineShocks, parsed.shocks);
  // Only a Done disruption (or a Done issue whose shocks LinePulse tracks) is shown as resolved, with
  // Analyze / Apply off: a Done Export PO or an unrelated Done issue never held a station.
  const isDone = statusDone && (parsed.isDisruption || isIssueTracked(state, issue.key));
  // The issue's line may not be the dashboard's active line: evaluateScenario judges it against that
  // line's own PO (poForLine), which the panel shows too. The same evaluation feeds the dashboard part.
  const evaluation = evaluateScenarioSafely(previewState, { lineId: parsed.lineId, shocks: combinedShocks });
  const preview = evaluation.evalResult;
  const dashboard = buildDashboardPayload(previewState, projects, {
    lineId: parsed.lineId,
    shocks: combinedShocks,
    siteUrl,
    evaluation,
    issue: { key: issue.key, ownShocks: statusDone ? [] : parsed.shocks },
  });
  const labels = issue.fields.labels ?? [];
  const isPoIssue = isLinePulsePoIssue(state, issue);

  return {
    ...dashboard,
    issueContext: {
      issueKey: issue.key,
      summary: issue.fields.summary,
      labels,
      statusName: issue.fields.status?.name ?? 'Open',
      isDone,
      // Any Done issue (isDone is only a Done disruption): Analyze & Post Plan refuses every Done issue.
      statusDone,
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
  const posted =
    result.commentedIssueKeys.length > 0
      ? `Posted deterministic plan for ${issueKey} -> ${result.commentedIssueKeys.join(', ')}`
      : `Analyzed ${issueKey}; the plan could not be posted to Jira`;
  return {
    ...buildDashboardPayload(state, projects),
    actionNotice: `${posted}${formatCommentWarnings(result.commentWarnings)}`,
  };
});

resolver.define<{ issueKey?: string; lineId?: string; currency?: string }>(
  'postHandoverToJira',
  async ({ payload, context }) => {
    const state = await loadPlantState();
    const issueKey =
      payload?.issueKey ?? (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key;
    let posted: Awaited<ReturnType<typeof postHandoverComment>>;
    try {
      posted = await postHandoverComment(state, {
        issueKey,
        lineId: payload?.lineId,
        currency: payload?.currency,
      });
    } catch (err) {
      throw handoverEngineRefusal(state, payload?.lineId, err) ?? err;
    }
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
  // The call's line becomes active with its own PO, which the issue description links to.
  setActiveLine(state, line.id);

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
    `Off-Standard Policy: Lost minutes beyond SLA are attributed to ${deptName} as off-standard delay.`,
    ...(extraNote ? [extraNote] : []),
    'Mark this Jira issue Done once resolved on the floor to auto-clear the station hold in LinePulse.',
  ];
  const floorCallIssue = {
    summary,
    description: descriptionParagraphs.join(' '),
    labels,
    projectKey,
    isDone: false,
  };

  // A call the plant state could not hold is refused before its Jira issue is created: a dry run on a
  // copy, under a placeholder key at least as long as the real one, checks the size the alert would save.
  // A call the rebalance engine cannot take on this line is refused there too, with a short message.
  try {
    await processDisruptionIssue(
      JSON.parse(JSON.stringify(state)) as PlantState,
      { key: `${projectKey}-99999999`, ...floorCallIssue },
      todayUtcDate(),
      undefined,
      { dryRun: true, action: 'This floor call', note: 'No Jira issue was created and no comment was posted.' }
    );
  } catch (err) {
    if (err instanceof PlantStateTooLargeError) {
      throw err;
    }
    logError(`floor call on ${line.id} refused: ${errorLogDetail(err)}`);
    // On a line without stored shocks it is the call's own shock: clearing shocks or Reset would not help.
    const advice =
      (state.shocksByLine[line.id] ?? []).length > 0 ? ' Clear a shock on this line or click Reset, then try again.' : '';
    throw new Error(
      `This floor call was not dispatched: LinePulse could not rebalance ${line.name} with it (${shortErrorText(err)}). No Jira issue was created.${advice}`
    );
  }

  const created = await createJiraIssue({
    projectKey,
    summary,
    descriptionParagraphs,
    labels,
  });

  // The issue exists now: a failure to process it is a warning (Sync can pick it up), never an error
  // that would invite a second, duplicate floor call.
  let processWarnings: string[];
  try {
    const processed = await processDisruptionIssue(state, { key: created.key, ...floorCallIssue }, todayUtcDate());
    state = processed.state;
    processWarnings = processed.commentWarnings;
  } catch (err) {
    logError(`floor call ${created.key} could not be processed: ${errorLogDetail(err)}`);
    processWarnings = [
      `LinePulse could not process ${created.key} (${shortErrorText(err)}); click Sync Jira Issues to try again`,
    ];
    state = await loadPlantState();
  }

  return {
    ...buildDashboardPayload(state, projects, { siteUrl: extractSiteUrl(context) }),
    actionNotice: `Dispatched ${created.key} to ${deptName} (${slaText}) — off-standard delay attributed & U-line rebalance ready.${formatCommentWarnings(processWarnings)}`,
  };
});

resolver.define<{ projectKey?: string }>('syncJiraIssues', async ({ payload, context }) => {
  let state = await loadPlantState();
  const projectKey = payload?.projectKey ?? state.selectedProjectKey;
  if (!projectKey) {
    throw new Error('Select a Jira project first.');
  }
  state.selectedProjectKey = projectKey;
  // Each processed issue makes its own line active while Sync works on it; the dashboard comes back
  // on the line the person clicked Sync from (restored below).
  const viewLineId = state.activeLineId;
  const issues = await searchOpenProjectIssues(projectKey);
  const today = todayUtcDate();
  const openKeys = new Set(issues.map((i) => i.key));
  let appliedCount = 0;
  let recoveredCount = 0;
  let removedCount = 0;
  const warnings: string[] = [];
  // Issues refused because the plant state would pass the KVS value limit. Each is refused before any
  // comment is posted; Sync goes on from the last saved state, so the Done / deleted issues below can
  // still be cleared (which frees room).
  const notSavedKeys: string[] = [];
  // Any other failure of one issue (e.g. the rebalance engine throwing on its shocks) skips that issue
  // only: it is written to the Forge log, named in the notice's warning, and Sync goes on with the
  // others from the last saved state (nothing of the failed issue is saved).
  const reloadAfterRefusal = async (err: unknown, issueKey: string, outcome: string): Promise<void> => {
    if (err instanceof PlantStateTooLargeError) {
      notSavedKeys.push(issueKey);
    } else {
      logError(`Sync could not process ${issueKey}: ${errorLogDetail(err)}`);
      warnings.push(`could not process ${issueKey} (${shortErrorText(err)}); ${outcome}`);
    }
    state = await loadPlantState();
    state.selectedProjectKey = projectKey;
  };
  for (const issue of issues) {
    // Worded before the call (which may change the in-memory state before it fails): an issue LinePulse
    // already tracks keeps its last saved shocks when it fails, a new one is not tracked.
    const failedOutcome = openIssueNotProcessedOutcome(state, issue.key);
    let result: Awaited<ReturnType<typeof processDisruptionIssue>>;
    try {
      result = await processDisruptionIssue(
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
    } catch (err) {
      await reloadAfterRefusal(err, issue.key, failedOutcome);
      continue;
    }
    // Count an alert only when a comment actually reached Jira (a failed post is a warning, not an alert).
    if (result.commentedIssueKeys.length > 0) appliedCount += 1;
    warnings.push(...result.commentWarnings);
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
    let isDeleted = false;
    let shouldClear = false;
    try {
      const fetched = await getJiraIssue(trackedKey);
      summary = fetched.fields.summary || trackedKey;
      shouldClear = isIssueStatusDone(fetched.fields.status);
    } catch (err) {
      // 404: deleted (or no longer visible). Drop its shocks once, without comments. Other errors
      // (network, 5xx) keep the station hold until a later Sync can check the issue.
      if (jiraErrorStatus(err) === 404) {
        isDeleted = true;
      } else {
        warnings.push(`could not check ${trackedKey}`);
      }
    }
    if (shouldClear || isDeleted) {
      let cleared: Awaited<ReturnType<typeof processDisruptionIssue>>;
      try {
        cleared = await processDisruptionIssue(state, { key: trackedKey, summary, isDone: shouldClear, isDeleted }, today);
      } catch (err) {
        await reloadAfterRefusal(err, trackedKey, 'its station hold stays until a later Sync clears it');
        continue;
      }
      if (cleared.handled) {
        if (isDeleted) removedCount += 1;
        else recoveredCount += 1;
      }
      warnings.push(...cleared.commentWarnings);
      state = cleared.state;
    }
  }
  if (state.activeLineId !== viewLineId && state.lines.some((l) => l.id === viewLineId)) {
    setActiveLine(state, viewLineId);
    try {
      await savePlantState(state);
    } catch (err) {
      // Only the view line was not saved: the next dashboard load opens the last synced issue's line.
      logError(`Sync could not save the view line ${viewLineId}: ${errorLogDetail(err)}`);
    }
  }
  if (notSavedKeys.length > 0) {
    warnings.push(
      `${notSavedKeys.join(', ')} not saved and not commented on: the LinePulse plant data would pass the 240 KiB Forge storage limit (click Reset to remove the custom GSD styles)`
    );
  }
  const projects = await listJiraProjects();
  const removedText = removedCount > 0 ? ` · ${removedCount} deleted issue(s) dropped` : '';
  return {
    ...buildDashboardPayload(state, projects, { siteUrl: extractSiteUrl(context) }),
    actionNotice: `Synced ${issues.length} open ${projectKey} issue(s) · ${appliedCount} new alert(s) posted · ${recoveredCount} recovered issue(s) cleared${removedText}.${formatCommentWarnings(warnings)}`,
  };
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
