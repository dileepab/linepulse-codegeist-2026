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
  kind: 'REMOVE_ABSENT' | 'MACHINE_SWAP' | 'REASSIGN' | 'COUPLE';
  operatorId: string;
  fromOperationId: string | null;
  toOperationId: string | null;
  fromMachineId: string | null;
  toMachineId: string | null;
  share?: number;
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
  const machineOwners = new Map<string, string>();
  const machineShareSum = new Map<string, number>();
  for (const a of assignments) {
    machineOwners.set(a.machineId, a.operatorId);
    machineShareSum.set(a.machineId, (machineShareSum.get(a.machineId) ?? 0) + (a.share ?? 1));
  }

  const repaired: Assignment[] = [];
  for (const a of assignments) {
    const share = a.share ?? 1;
    const downSec = downSecondsInShift(effective.downWindows.get(a.machineId));
    if (downSec >= shiftSec) {
      const operation = opById.get(a.operationId)!;
      const usedMachineIds = new Set(machineOwners.keys());
      let replacementId = findLowestFreeMachine(
        line,
        operation.machineType,
        usedMachineIds,
        effective.downWindows,
        shiftSec
      );
      if (!replacementId) {
        // Same-operator shared machine fallback if operator already holds an up-machine of same type with free share
        const sameOpMachine = line.machines.find(
          (m) =>
            m.type === operation.machineType &&
            machineOwners.get(m.id) === a.operatorId &&
            downSecondsInShift(effective.downWindows.get(m.id)) < shiftSec &&
            (machineShareSum.get(m.id) ?? 0) + share <= 1.0001
        );
        replacementId = sameOpMachine?.id ?? null;
      }

      const prevShareLeft = (machineShareSum.get(a.machineId) ?? share) - share;
      if (prevShareLeft <= 1e-6) {
        machineOwners.delete(a.machineId);
        machineShareSum.delete(a.machineId);
      } else {
        machineShareSum.set(a.machineId, prevShareLeft);
      }

      if (replacementId) {
        machineOwners.set(replacementId, a.operatorId);
        machineShareSum.set(replacementId, (machineShareSum.get(replacementId) ?? 0) + share);
        repaired.push({
          operatorId: a.operatorId,
          operationId: a.operationId,
          machineId: replacementId,
          ...(a.share !== undefined ? { share: a.share } : {}),
        });
        moves.push({
          kind: 'MACHINE_SWAP',
          operatorId: a.operatorId,
          fromOperationId: a.operationId,
          toOperationId: a.operationId,
          fromMachineId: a.machineId,
          toMachineId: replacementId,
          ...(a.share !== undefined ? { share: a.share } : {}),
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

  // 3. Improve loop: Phase A = full reassign/unassigned; Phase B = GSD Couple O:P (multi-operation sharing).
  for (let iter = 0; iter < maxIterations; iter++) {
    const currentLine = cloneLineWithAssignments(line, assignments);
    const currentCap = computeCapacity(currentLine, effective);
    const bottleneckId = currentCap.bottleneckOperationId;
    const bottleneckOp = opById.get(bottleneckId)!;
    const reqType = bottleneckOp.machineType;
    const currentMin = currentCap.linePiecesPerHour;
    const currentRates = sortedRates(currentCap);

    const assignsByOp = new Map<string, Assignment[]>();
    for (const a of assignments) {
      const list = assignsByOp.get(a.operatorId) ?? [];
      list.push(a);
      assignsByOp.set(a.operatorId, list);
    }

    const unassignedCandidates = line.operators
      .filter((op) => effective.presentOperatorIds.has(op.id) && !assignsByOp.has(op.id))
      .filter((op) => (op.skills[reqType] ?? 0) >= MIN_SKILL)
      .sort((a, b) => compareIdsAsc(a.id, b.id));

    const assignedCandidates = line.operators
      .filter((op) => {
        const list = assignsByOp.get(op.id);
        if (!list || list.length !== 1) return false;
        const a = list[0]!;
        if ((a.share ?? 1) < 0.99 || a.operationId === bottleneckId || (op.skills[reqType] ?? 0) < MIN_SKILL) {
          return false;
        }
        const sourceCap = currentCap.perOperation[a.operationId];
        // Never strip the sole active operator off a working operation during full REASSIGN.
        if (sourceCap && sourceCap.piecesPerHour > 1e-9 && sourceCap.stations <= 1.05) {
          return false;
        }
        return true;
      })
      .sort((a, b) => compareIdsAsc(a.id, b.id));

    const orderedCandidates = [...unassignedCandidates, ...assignedCandidates];

    let best: {
      kind: 'REASSIGN' | 'COUPLE';
      operatorId: string;
      fromOperationId: string | null;
      fromMachineId: string | null;
      toMachineId: string;
      share?: number;
      rates: number[];
      skill: number;
      nextAssignments: Assignment[];
      reason: string;
    } | null = null;

    for (const candidate of orderedCandidates) {
      const existing = assignsByOp.get(candidate.id)?.[0];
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
        const opLabel = operatorById.get(candidate.id)?.name ?? candidate.id;
        const skillPct = Math.round(skill * 100);
        best = {
          kind: 'REASSIGN',
          operatorId: candidate.id,
          fromOperationId: existing?.operationId ?? null,
          fromMachineId: existing?.machineId ?? null,
          toMachineId: freeMachineId,
          rates: trialRates,
          skill,
          nextAssignments,
          reason: `${bottleneckOp.name} is the bottleneck (${currentMin.toFixed(1)} pcs/h); ${opLabel} has ${reqType} skill ${skillPct}% and machine ${freeMachineId} is free.`,
        };
      }
    }

    // Phase 3B: GSD Couple O:P — share one multi-skill operator across 2-3 low-SMV operations
    // when operators < operations (0-capacity station) or a solo station has >2.4x excess capacity.
    if (!best) {
      const usedMachinesAll = new Set(assignments.map((a) => a.machineId));
      const freeMachineForCouple = findLowestFreeMachine(
        line,
        reqType,
        usedMachinesAll,
        effective.downWindows,
        shiftSec
      );

      const isGsdCoupledMode =
        shocks.length > 0 ||
        line.dataSource === 'real' ||
        assignments.some((a) => (a.share ?? 1) < 0.999);

      const coupleCandidates = line.operators
        .filter((op) => {
          if (!effective.presentOperatorIds.has(op.id)) return false;
          if ((op.skills[reqType] ?? 0) < MIN_SKILL) return false;
          const list = assignsByOp.get(op.id);
          if (!list || list.length === 0) return false;
          if (list.some((a) => a.operationId === bottleneckId)) return false;
          const maxExistingOps = currentMin < 1e-9 ? 3 : isGsdCoupledMode ? 2 : 1;
          if (list.length > maxExistingOps) return false;
          const usedShare = list.reduce((s, a) => s + (a.share ?? 1), 0);
          if (usedShare < 0.85) return true;
          if (currentMin < 1e-9) return true;
          const minExcessRatio = isGsdCoupledMode ? 1.35 : 2.4;
          return list.every(
            (a) => (currentCap.perOperation[a.operationId]?.piecesPerHour ?? 0) > currentMin * minExcessRatio
          );
        })
        .sort((a, b) => compareIdsAsc(a.id, b.id));

      for (const candidate of coupleCandidates) {
        const list = assignsByOp.get(candidate.id)!;
        const usedShare = list.reduce((s, a) => s + (a.share ?? 1), 0);
        const skill = candidate.skills[reqType] ?? 0;
        const opLabel = operatorById.get(candidate.id)?.name ?? candidate.id;
        const skillPct = Math.round(skill * 100);

        // Determine target machine: free machine first, otherwise share candidate's own compatible machine (e.g. BTMC 24+25)
        let targetMachineId = freeMachineForCouple;
        let requiresSameMachineShare = false;
        if (!targetMachineId) {
          const compatibleOwn = list.find(
            (a) =>
              opById.get(a.operationId)?.machineType === reqType &&
              downSecondsInShift(effective.downWindows.get(a.machineId)) < shiftSec
          );
          if (compatibleOwn) {
            targetMachineId = compatibleOwn.machineId;
            requiresSameMachineShare = true;
          }
        }
        if (!targetMachineId) {
          continue;
        }

        const freeShare = Math.round((1 - usedShare) * 100) / 100;
        const shareGrid =
          freeShare >= 0.15 && !requiresSameMachineShare
            ? [freeShare]
            : list.length === 1
              ? [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8]
              : [0.25, 0.3, 0.35, 0.4];

        for (const targetShare of shareGrid) {
          let updatedOwn: Assignment[];
          if (freeShare >= 0.15 && !requiresSameMachineShare && targetShare <= freeShare + 1e-6) {
            updatedOwn = list.map((a) => ({ ...a }));
          } else {
            const scale = (1 - targetShare) / usedShare;
            updatedOwn = list.map((a) => ({
              ...a,
              share: Math.max(0.05, Math.floor((a.share ?? 1) * scale * 1000) / 1000),
            }));
          }

          // Verify operator total share cap AND same-machine share cap before committing trial move
          const opTotalAfter =
            updatedOwn.reduce((s, a) => s + (a.share ?? 1), 0) + targetShare;
          if (opTotalAfter > 1.0001) {
            continue;
          }

          const machineTotalAfter =
            updatedOwn
              .filter((a) => a.machineId === targetMachineId)
              .reduce((s, a) => s + (a.share ?? 1), 0) + targetShare;
          if (machineTotalAfter > 1.0001) {
            continue;
          }

          const nextAssignments = assignments
            .filter((a) => a.operatorId !== candidate.id)
            .concat(updatedOwn, {
              operatorId: candidate.id,
              operationId: bottleneckId,
              machineId: targetMachineId,
              share: targetShare,
            });

          const trialCap = computeCapacity(cloneLineWithAssignments(line, nextAssignments), effective);
          const trialBottleneckRate = trialCap.perOperation[bottleneckId]?.piecesPerHour ?? 0;
          if (currentMin < 1e-9) {
            if (trialBottleneckRate <= 1.0) {
              continue;
            }
          } else if (trialCap.linePiecesPerHour <= currentMin + 1.0) {
            continue;
          }
          const trialRates = sortedRates(trialCap);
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
            const primarySourceName = opById.get(list[0]!.operationId)?.name ?? list[0]!.operationId;
            const pctTarget = Math.round(targetShare * 100);
            const pctKeep = 100 - pctTarget;
            best = {
              kind: 'COUPLE',
              operatorId: candidate.id,
              fromOperationId: list[0]!.operationId,
              fromMachineId: list[0]!.machineId,
              toMachineId: targetMachineId,
              share: targetShare,
              rates: trialRates,
              skill,
              nextAssignments,
              reason: `Couple O:P — ${opLabel} shares shift (${pctKeep}% ${primarySourceName} + ${pctTarget}% ${bottleneckOp.name} on ${targetMachineId}, ${reqType} ${skillPct}%) to clear ${currentMin.toFixed(1)} pcs/h bottleneck.`,
            };
          }
        }
      }
    }

    if (!best) {
      break;
    }

    assignments = best.nextAssignments;
    moves.push({
      kind: best.kind,
      operatorId: best.operatorId,
      fromOperationId: best.fromOperationId,
      toOperationId: bottleneckId,
      fromMachineId: best.fromMachineId,
      toMachineId: best.toMachineId,
      ...(best.share !== undefined ? { share: best.share } : {}),
      reason: best.reason,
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
