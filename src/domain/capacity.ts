import {
  MIN_SKILL,
  type EffectiveLineState,
  type Operation,
  type Operator,
  type ProductionLine,
} from './types';
import { topoOrder, validateLine } from './validation';

export interface OperationCapacity {
  stations: number;
  piecesPerHour: number;
}

export interface CapacityResult {
  perOperation: Record<string, OperationCapacity>;
  bottleneckOperationId: string;
  linePiecesPerHour: number;
}

/**
 * Computes effective cycle time in seconds for a station, or Infinity when operator
 * skill is below MIN_SKILL.
 */
export function stationCycleSec(op: Operation, operator: Operator, reworkRate: number): number {
  const eff = operator.skills[op.machineType] ?? 0;
  if (eff < MIN_SKILL) {
    return Infinity;
  }
  return ((op.smvMin * 60) / eff) * (1 + reworkRate);
}

/** Total down seconds for a machine from merged [start, end) intervals. */
export function downSecondsInShift(windows: Array<[number, number]> | undefined): number {
  if (!windows || windows.length === 0) {
    return 0;
  }
  let total = 0;
  for (const [start, end] of windows) {
    if (end > start) {
      total += end - start;
    }
  }
  return total;
}

/**
 * Computes fast analytic station and line capacity in pieces/hour.
 * Bottleneck ties break by topological order (earliest first).
 */
export function computeCapacity(line: ProductionLine, effective: EffectiveLineState): CapacityResult {
  validateLine(line);
  const order = topoOrder(line.style);
  const shiftSec = line.shiftMinutes * 60;

  const opById = new Map(line.style.operations.map((op) => [op.id, op]));
  const operatorById = new Map(line.operators.map((op) => [op.id, op]));

  const perOperation: Record<string, OperationCapacity> = {};
  for (const opId of order) {
    perOperation[opId] = { stations: 0, piecesPerHour: 0 };
  }

  for (const assignment of line.assignments) {
    if (!effective.presentOperatorIds.has(assignment.operatorId)) {
      continue;
    }
    const share = assignment.share ?? 1;
    const op = opById.get(assignment.operationId)!;
    const operator = operatorById.get(assignment.operatorId)!;
    const rework = effective.reworkByOp.get(op.id) ?? 0;
    const cycleSec = stationCycleSec(op, operator, rework);

    const entry = perOperation[op.id]!;
    entry.stations = Math.round((entry.stations + share) * 1000) / 1000;

    if (!Number.isFinite(cycleSec)) {
      continue;
    }
    const downSec = downSecondsInShift(effective.downWindows.get(assignment.machineId));
    const availFrac = Math.max(0, 1 - downSec / shiftSec);
    entry.piecesPerHour += (3600 / cycleSec) * availFrac * share;
  }

  let bottleneckOperationId = order[0]!;
  let linePiecesPerHour = Infinity;

  for (const opId of order) {
    const cap = perOperation[opId]!.piecesPerHour;
    if (cap < linePiecesPerHour) {
      linePiecesPerHour = cap;
      bottleneckOperationId = opId;
    }
  }

  return {
    perOperation,
    bottleneckOperationId,
    linePiecesPerHour,
  };
}

export interface GsdTargetRow {
  manpower: number;
  pct120: number;
  pct100: number;
  pct80: number;
  pct70: number;
}

export interface GsdMetrics {
  totalSmv: number;
  manpower: number;
  totalWorkplaces: number;
  activeWorkplaces: number;
  balancingTimeMin: number;
  calcWpByOp: Record<string, number>;
  actWpByOp: Record<string, number>;
  coupledOperatorIds: string[];
  targetRows: GsdTargetRow[];
}

/**
 * Computes Industrial Engineering GSD balancing metrics (Total SMV, Pitch/Balancing Time,
 * Calc W/P, Act W/P, Coupled Operators, and 120%/100%/80%/70% Target Pcs table).
 */
export function computeGsdMetrics(
  line: ProductionLine,
  presentOperatorIds?: Set<string>
): GsdMetrics {
  const present = presentOperatorIds ?? new Set(line.operators.map((o) => o.id));
  const totalSmv =
    Math.round(line.style.operations.reduce((sum, op) => sum + op.smvMin, 0) * 1000) / 1000;
  const manpower = line.operators.filter((o) => present.has(o.id)).length;
  const balancingTimeMin = manpower > 0 ? totalSmv / manpower : 0;

  const calcWpByOp: Record<string, number> = {};
  const actWpSets: Record<string, Set<string>> = {};
  for (const op of line.style.operations) {
    calcWpByOp[op.id] =
      balancingTimeMin > 0 ? Math.round((op.smvMin / balancingTimeMin) * 100) / 100 : 0;
    actWpSets[op.id] = new Set<string>();
  }

  const activeMachines = new Set<string>();
  const opsPerOperator = new Map<string, number>();
  for (const a of line.assignments) {
    if (!present.has(a.operatorId)) continue;
    actWpSets[a.operationId]?.add(a.machineId);
    activeMachines.add(a.machineId);
    opsPerOperator.set(a.operatorId, (opsPerOperator.get(a.operatorId) ?? 0) + 1);
  }

  const actWpByOp: Record<string, number> = {};
  for (const op of line.style.operations) {
    actWpByOp[op.id] = actWpSets[op.id]?.size ?? 0;
  }

  const coupledOperatorIds = Array.from(opsPerOperator.entries())
    .filter(([, cnt]) => cnt > 1)
    .map(([opId]) => opId)
    .sort();

  const manpowerLevels = Array.from(
    new Set([manpower, Math.max(1, manpower - 1), Math.max(1, manpower - 2)].filter((m) => m > 0))
  );
  const targetRows: GsdTargetRow[] = manpowerLevels.map((m) => {
    const base100 = totalSmv > 0 ? (m * 60) / totalSmv : 0;
    return {
      manpower: m,
      pct120: Math.round(base100 * 1.2),
      pct100: Math.round(base100),
      pct80: Math.round(base100 * 0.8),
      pct70: Math.round(base100 * 0.7),
    };
  });

  return {
    totalSmv,
    manpower,
    totalWorkplaces: line.machines.length,
    activeWorkplaces: activeMachines.size,
    balancingTimeMin: Math.round(balancingTimeMin * 100) / 100,
    calcWpByOp,
    actWpByOp,
    coupledOperatorIds,
    targetRows,
  };
}
