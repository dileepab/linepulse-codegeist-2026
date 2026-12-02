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
    const op = opById.get(assignment.operationId)!;
    const operator = operatorById.get(assignment.operatorId)!;
    const rework = effective.reworkByOp.get(op.id) ?? 0;
    const cycleSec = stationCycleSec(op, operator, rework);

    const entry = perOperation[op.id]!;
    entry.stations += 1;

    if (!Number.isFinite(cycleSec)) {
      continue;
    }
    const downSec = downSecondsInShift(effective.downWindows.get(assignment.machineId));
    const availFrac = Math.max(0, 1 - downSec / shiftSec);
    entry.piecesPerHour += (3600 / cycleSec) * availFrac;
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
