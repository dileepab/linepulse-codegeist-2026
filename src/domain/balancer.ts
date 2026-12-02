import { computeCapacity, downSecondsInShift, type CapacityResult } from './capacity';
import { applyShocks, simulateShift, type SimulationResult } from './simulator';
import {
  MIN_SKILL,
  type Assignment,
  type MachineType,
  type ProductionLine,
  type ShockEvent,
} from './types';

export interface RebalanceMove {
  kind: 'REMOVE_ABSENT' | 'MACHINE_SWAP' | 'REASSIGN';
  operatorId: string;
  fromOperationId: string | null;
  toOperationId: string | null;
  fromMachineId: string | null;
  toMachineId: string | null;
  reason: string;
}

export interface RebalancePlan {
  before: {
    capacity: CapacityResult;
    sim: SimulationResult;
  };
  naiveFix: {
    line: ProductionLine;
    capacity: CapacityResult;
    sim: SimulationResult;
    moves: RebalanceMove[];
  };
  after: {
    line: ProductionLine;
    capacity: CapacityResult;
    sim: SimulationResult;
  };
  moves: RebalanceMove[];
  outputGainPerHour: number;
  waitPctDrop: number;
  outputGainVsNaivePerHour: number;
  outputGainVsNaivePct: number | null;
  waitPctDropVsNaive: number;
}

function compareIdsAsc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedRates(cap: CapacityResult): number[] {
  return Object.values(cap.perOperation)
    .map((entry) => entry.piecesPerHour)
    .sort((a, b) => a - b);
}

function compareSortedRates(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = a[i]! - b[i]!;
    if (diff > 1e-9) return 1;
    if (diff < -1e-9) return -1;
  }
  return 0;
}

function cloneLineWithAssignments(line: ProductionLine, assignments: Assignment[]): ProductionLine {
  return {
    ...line,
    style: {
      ...line.style,
      operations: line.style.operations.map((op) => ({ ...op, predecessors: [...op.predecessors] })),
    },
    operators: line.operators.map((op) => ({ ...op, skills: { ...op.skills } })),
    machines: line.machines.map((m) => ({ ...m })),
    assignments: assignments.map((a) => ({ ...a })),
  };
}

function findLowestFreeMachine(
  line: ProductionLine,
  machineType: MachineType,
  usedMachineIds: Set<string>,
  downWindows: Map<string, Array<[number, number]>>,
  shiftSec: number
): string | null {
  const candidates = line.machines
    .filter((m) => m.type === machineType && !usedMachineIds.has(m.id))
    .filter((m) => downSecondsInShift(downWindows.get(m.id)) < shiftSec)
    .sort((a, b) => compareIdsAsc(a.id, b.id));
  return candidates[0]?.id ?? null;
}

/**
 * Deterministic multi-skill bottleneck optimizer.
 * Repairs absent operators and full-shift machine breakdowns, then iteratively
 * moves the highest-impact candidate operator onto the bottleneck operation.
 */
export function rebalance(
  line: ProductionLine,
  shocks: ShockEvent[] = [],
  opts: { maxIterations?: number } = {}
): RebalancePlan {
  const maxIterations = opts.maxIterations ?? 50;
  const effective = applyShocks(line, shocks);
  const shiftSec = line.shiftMinutes * 60;

  const beforeCap = computeCapacity(line, effective);
  const beforeSim = simulateShift(line, shocks);

  const opById = new Map(line.style.operations.map((op) => [op.id, op]));
  const operatorById = new Map(line.operators.map((op) => [op.id, op]));

  let assignments: Assignment[] = line.assignments.map((a) => ({ ...a }));
  const moves: RebalanceMove[] = [];

  // 1. Repair: remove absent operators first so their machines become free.
  const remainingAfterAbsent: Assignment[] = [];
  for (const a of assignments) {
    if (!effective.presentOperatorIds.has(a.operatorId)) {
      const opName = opById.get(a.operationId)?.name ?? a.operationId;
      moves.push({
        kind: 'REMOVE_ABSENT',
        operatorId: a.operatorId,
        fromOperationId: a.operationId,
        toOperationId: null,
        fromMachineId: a.machineId,
        toMachineId: null,
        reason: `${a.operatorId} is absent; unassigned from ${opName} and freed ${a.machineId}.`,
      });
    } else {
      remainingAfterAbsent.push(a);
    }
  }
  assignments = remainingAfterAbsent;

  // 2. Repair: swap machines down for the entire shift to the lowest-id free machine of same type.
  const usedMachineIds = new Set(assignments.map((a) => a.machineId));
  const repaired: Assignment[] = [];
  for (const a of assignments) {
    const downSec = downSecondsInShift(effective.downWindows.get(a.machineId));
    if (downSec >= shiftSec) {
      const operation = opById.get(a.operationId)!;
      const replacementId = findLowestFreeMachine(
        line,
        operation.machineType,
        usedMachineIds,
        effective.downWindows,
        shiftSec
      );
      usedMachineIds.delete(a.machineId);
      if (replacementId) {
        usedMachineIds.add(replacementId);
        repaired.push({
          operatorId: a.operatorId,
          operationId: a.operationId,
          machineId: replacementId,
        });
        moves.push({
          kind: 'MACHINE_SWAP',
          operatorId: a.operatorId,
          fromOperationId: a.operationId,
          toOperationId: a.operationId,
          fromMachineId: a.machineId,
          toMachineId: replacementId,
          reason: `${a.machineId} is down for the full shift; swapped ${a.operatorId} on ${operation.name} to free ${operation.machineType} machine ${replacementId}.`,
        });
      } else {
        moves.push({
          kind: 'MACHINE_SWAP',
          operatorId: a.operatorId,
          fromOperationId: a.operationId,
          toOperationId: null,
          fromMachineId: a.machineId,
          toMachineId: null,
          reason: `${a.machineId} is down for the full shift and no free ${operation.machineType} machine is available; unassigned ${a.operatorId} from ${operation.name}.`,
        });
      }
    } else {
      repaired.push(a);
    }
  }
  assignments = repaired;

  const repairMoves = moves.map((m) => ({ ...m }));
  const naiveLine = cloneLineWithAssignments(line, assignments);
  const naiveCap = repairMoves.length === 0 ? beforeCap : computeCapacity(naiveLine, effective);
  const naiveSim = repairMoves.length === 0 ? beforeSim : simulateShift(naiveLine, shocks);

  // 3. Improve loop: iteratively assign best candidate to bottleneck operation.
  for (let iter = 0; iter < maxIterations; iter++) {
    const currentLine = cloneLineWithAssignments(line, assignments);
    const currentCap = computeCapacity(currentLine, effective);
    const bottleneckId = currentCap.bottleneckOperationId;
    const bottleneckOp = opById.get(bottleneckId)!;
    const reqType = bottleneckOp.machineType;
    const currentMin = currentCap.linePiecesPerHour;
    const currentRates = sortedRates(currentCap);

    const assignmentByOp = new Map(assignments.map((a) => [a.operatorId, a]));

    const unassignedCandidates = line.operators
      .filter((op) => effective.presentOperatorIds.has(op.id) && !assignmentByOp.has(op.id))
      .filter((op) => (op.skills[reqType] ?? 0) >= MIN_SKILL)
      .sort((a, b) => compareIdsAsc(a.id, b.id));

    const assignedCandidates = line.operators
      .filter((op) => {
        const a = assignmentByOp.get(op.id);
        if (a === undefined || a.operationId === bottleneckId || (op.skills[reqType] ?? 0) < MIN_SKILL) {
          return false;
        }
        const sourceCap = currentCap.perOperation[a.operationId];
        // Never strip the sole active operator off a working operation.
        if (sourceCap && sourceCap.piecesPerHour > 1e-9 && sourceCap.stations <= 1) {
          return false;
        }
        return true;
      })
      .sort((a, b) => compareIdsAsc(a.id, b.id));

    const orderedCandidates = [...unassignedCandidates, ...assignedCandidates];

    let best: {
      operatorId: string;
      fromOperationId: string | null;
      fromMachineId: string | null;
      toMachineId: string;
      rates: number[];
      skill: number;
      nextAssignments: Assignment[];
    } | null = null;

    for (const candidate of orderedCandidates) {
      const existing = assignmentByOp.get(candidate.id);
      const nextUsed = new Set(assignments.map((a) => a.machineId));
      if (existing) {
        nextUsed.delete(existing.machineId);
      }

      const freeMachineId = findLowestFreeMachine(
        line,
        reqType,
        nextUsed,
        effective.downWindows,
        shiftSec
      );
      if (!freeMachineId) {
        continue;
      }

      const nextAssignments = assignments
        .filter((a) => a.operatorId !== candidate.id)
        .concat({
          operatorId: candidate.id,
          operationId: bottleneckId,
          machineId: freeMachineId,
        });

      const trialCap = computeCapacity(cloneLineWithAssignments(line, nextAssignments), effective);
      const trialRates = sortedRates(trialCap);
      const skill = candidate.skills[reqType] ?? 0;

      if (compareSortedRates(trialRates, currentRates) <= 0) {
        continue;
      }

      const cmpBest = best ? compareSortedRates(trialRates, best.rates) : 1;
      if (
        !best ||
        cmpBest > 0 ||
        (cmpBest === 0 &&
          (skill > best.skill + 1e-9 ||
            (Math.abs(skill - best.skill) <= 1e-9 && compareIdsAsc(candidate.id, best.operatorId) < 0)))
      ) {
        best = {
          operatorId: candidate.id,
          fromOperationId: existing?.operationId ?? null,
          fromMachineId: existing?.machineId ?? null,
          toMachineId: freeMachineId,
          rates: trialRates,
          skill,
          nextAssignments,
        };
      }
    }

    if (!best) {
      break;
    }

    assignments = best.nextAssignments;
    const opLabel = operatorById.get(best.operatorId)?.name ?? best.operatorId;
    const skillPct = Math.round(best.skill * 100);
    moves.push({
      kind: 'REASSIGN',
      operatorId: best.operatorId,
      fromOperationId: best.fromOperationId,
      toOperationId: bottleneckId,
      fromMachineId: best.fromMachineId,
      toMachineId: best.toMachineId,
      reason: `${bottleneckOp.name} is the bottleneck (${currentMin.toFixed(1)} pcs/h); ${opLabel} has ${reqType} skill ${skillPct}% and machine ${best.toMachineId} is free.`,
    });
  }

  const hasImproveMoves = moves.length > repairMoves.length;
  const finalLine = hasImproveMoves ? cloneLineWithAssignments(line, assignments) : naiveLine;
  const afterCap = hasImproveMoves ? computeCapacity(finalLine, effective) : naiveCap;
  const afterSim = hasImproveMoves ? simulateShift(finalLine, shocks) : naiveSim;

  const outputGainVsNaivePerHour = afterSim.outputPerHour - naiveSim.outputPerHour;
  const outputGainVsNaivePct =
    naiveSim.outputPerHour > 0
      ? ((afterSim.outputPerHour - naiveSim.outputPerHour) / naiveSim.outputPerHour) * 100
      : null;
  const waitPctDropVsNaive = naiveSim.operatorWaitPct - afterSim.operatorWaitPct;

  return {
    before: { capacity: beforeCap, sim: beforeSim },
    naiveFix: {
      line: naiveLine,
      capacity: naiveCap,
      sim: naiveSim,
      moves: repairMoves,
    },
    after: { line: finalLine, capacity: afterCap, sim: afterSim },
    moves,
    outputGainPerHour: afterSim.outputPerHour - beforeSim.outputPerHour,
    waitPctDrop: beforeSim.operatorWaitPct - afterSim.operatorWaitPct,
    outputGainVsNaivePerHour,
    outputGainVsNaivePct,
    waitPctDropVsNaive,
  };
}
