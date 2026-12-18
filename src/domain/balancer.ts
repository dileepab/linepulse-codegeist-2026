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
  kind: 'REMOVE_ABSENT' | 'MACHINE_SWAP' | 'REASSIGN' | 'SWAP' | 'COUPLE';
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
  /**
   * Realistic floor-supervisor rule of thumb (stronger baseline than the naive machine swap):
   * after the machine swap, fill every vacant operation with a skilled floater or with a
   * skilled operator pulled from a multi-operator station, then put remaining floaters on the
   * slowest station. Whole-operator moves only (no Couple O:P splitting, no station swaps).
   */
  supervisorFix: {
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
  outputGainVsSupervisorPerHour: number;
  outputGainVsSupervisorPct: number | null;
  waitPctDropVsSupervisor: number;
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

/** The share limit validateLine applies: a machine or an operator is booked for at most 100% of the shift. */
const MAX_BOOKED_SHARE = 1.0001;

/**
 * True when a trial plan books no machine and no operator above 100% of the shift and gives no
 * operator the same operation twice: the share rules validateLine enforces, summed in the same order.
 * The optimizer skips a trial plan that breaks them instead of passing it to computeCapacity, which
 * would throw ('Machine "X" is assigned more than once'), so a recommended plan never double-books a machine.
 */
function withinShareLimits(assignments: Assignment[]): boolean {
  const machineTotals = new Map<string, number>();
  const operatorTotals = new Map<string, number>();
  const operatorOperations = new Set<string>();
  for (const a of assignments) {
    const share = a.share ?? 1;
    if (!Number.isFinite(share) || share <= 0 || share > MAX_BOOKED_SHARE) return false;
    const pairKey = `${a.operatorId}::${a.operationId}`;
    if (operatorOperations.has(pairKey)) return false;
    operatorOperations.add(pairKey);
    const operatorTotal = (operatorTotals.get(a.operatorId) ?? 0) + share;
    const machineTotal = (machineTotals.get(a.machineId) ?? 0) + share;
    if (operatorTotal > MAX_BOOKED_SHARE || machineTotal > MAX_BOOKED_SHARE) return false;
    operatorTotals.set(a.operatorId, operatorTotal);
    machineTotals.set(a.machineId, machineTotal);
  }
  return true;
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
 * Floor-supervisor rule of thumb baseline. Starts from the repaired (naive) assignments and
 * applies only the whole-operator moves a line supervisor would typically make by hand:
 *  1. Fill each vacant operation (0 pcs/h), in sewing sequence, with the most skilled floater;
 *     otherwise pull the most skilled operator from the station with the most spare capacity,
 *     but only if that station keeps at least one other operator.
 *  2. Put any remaining floaters onto the current slowest station.
 *  3. Move whole helpers from multi-operator stations with spare capacity to the slowest
 *     station while the line output keeps improving.
 */
function supervisorRuleOfThumb(
  line: ProductionLine,
  effective: ReturnType<typeof applyShocks>,
  repaired: Assignment[],
  shiftSec: number
): { assignments: Assignment[]; moves: RebalanceMove[] } {
  const operatorById = new Map(line.operators.map((op) => [op.id, op]));
  let assignments = repaired.map((a) => ({ ...a }));
  const moves: RebalanceMove[] = [];

  const byOperator = (list: Assignment[]): Map<string, Assignment[]> => {
    const map = new Map<string, Assignment[]>();
    for (const a of list) {
      const entry = map.get(a.operatorId) ?? [];
      entry.push(a);
      map.set(a.operatorId, entry);
    }
    return map;
  };

  const tryMove = (
    targetOpId: string,
    reqType: MachineType,
    cap: CapacityResult,
    allowDonors: boolean,
    reasonPrefix: string,
    allowFloaters = true,
    requireGainOver: number | null = null
  ): boolean => {
    const assignsByOp = byOperator(assignments);
    const skillOf = (id: string): number => operatorById.get(id)?.skills[reqType] ?? 0;

    const floaters = allowFloaters
      ? line.operators
          .filter((op) => effective.presentOperatorIds.has(op.id) && !assignsByOp.has(op.id))
          .filter((op) => skillOf(op.id) >= MIN_SKILL)
          .sort((a, b) => skillOf(b.id) - skillOf(a.id) || compareIdsAsc(a.id, b.id))
      : [];

    const donors = allowDonors
      ? line.operators
          .filter((op) => {
            if (!effective.presentOperatorIds.has(op.id) || skillOf(op.id) < MIN_SKILL) return false;
            const list = assignsByOp.get(op.id);
            if (!list || list.length !== 1) return false;
            const a = list[0]!;
            if ((a.share ?? 1) < 0.99 || a.operationId === targetOpId) return false;
            return (cap.perOperation[a.operationId]?.stations ?? 0) > 1.05;
          })
          .sort((a, b) => {
            const rateA = cap.perOperation[assignsByOp.get(a.id)![0]!.operationId]?.piecesPerHour ?? 0;
            const rateB = cap.perOperation[assignsByOp.get(b.id)![0]!.operationId]?.piecesPerHour ?? 0;
            return rateB - rateA || skillOf(b.id) - skillOf(a.id) || compareIdsAsc(a.id, b.id);
          })
      : [];

    for (const candidate of [...floaters, ...donors]) {
      const existing = assignsByOp.get(candidate.id)?.[0];
      const used = new Set(assignments.map((a) => a.machineId));
      if (existing) used.delete(existing.machineId);
      const machineId = findLowestFreeMachine(line, reqType, used, effective.downWindows, shiftSec);
      if (!machineId) continue;

      const nextAssignments = assignments
        .filter((a) => a.operatorId !== candidate.id)
        .concat({ operatorId: candidate.id, operationId: targetOpId, machineId });
      // The candidate's own machine counts as free; skip the move if someone else still shares it.
      if (!withinShareLimits(nextAssignments)) continue;
      if (requireGainOver !== null) {
        const trial = computeCapacity(cloneLineWithAssignments(line, nextAssignments), effective);
        if (trial.linePiecesPerHour <= requireGainOver + 0.5) continue;
      }
      assignments = nextAssignments;
      const opName = line.style.operations.find((o) => o.id === targetOpId)?.name ?? targetOpId;
      moves.push({
        kind: 'REASSIGN',
        operatorId: candidate.id,
        fromOperationId: existing?.operationId ?? null,
        toOperationId: targetOpId,
        fromMachineId: existing?.machineId ?? null,
        toMachineId: machineId,
        reason: `${reasonPrefix}: ${candidate.name || candidate.id} (${reqType} ${Math.round(skillOf(candidate.id) * 100)}%) moved to ${opName} on ${machineId}.`,
      });
      return true;
    }
    return false;
  };

  // 1. Fill vacant operations in sewing sequence.
  const unfillable = new Set<string>();
  for (let guard = 0; guard < line.style.operations.length * 2; guard++) {
    const cap = computeCapacity(cloneLineWithAssignments(line, assignments), effective);
    const vacant = line.style.operations.find(
      (op) => !unfillable.has(op.id) && (cap.perOperation[op.id]?.piecesPerHour ?? 0) < 1e-9
    );
    if (!vacant) break;
    if (!tryMove(vacant.id, vacant.machineType, cap, true, 'Supervisor rule — fill vacant station')) {
      unfillable.add(vacant.id);
    }
  }

  // 2. Remaining floaters go to the slowest station, one at a time.
  for (let guard = 0; guard < line.operators.length; guard++) {
    const cap = computeCapacity(cloneLineWithAssignments(line, assignments), effective);
    if (cap.linePiecesPerHour < 1e-9) break;
    const bottleneck = line.style.operations.find((op) => op.id === cap.bottleneckOperationId);
    if (!bottleneck) break;
    if (!tryMove(bottleneck.id, bottleneck.machineType, cap, false, 'Supervisor rule — floater to slowest station')) {
      break;
    }
  }

  // 3. Move one whole operator at a time from the station with the most spare capacity
  //    (multi-operator stations only) to the slowest station, while line output improves.
  for (let guard = 0; guard < line.operators.length; guard++) {
    const cap = computeCapacity(cloneLineWithAssignments(line, assignments), effective);
    if (cap.linePiecesPerHour < 1e-9) break;
    const bottleneck = line.style.operations.find((op) => op.id === cap.bottleneckOperationId);
    if (!bottleneck) break;
    if (
      !tryMove(
        bottleneck.id,
        bottleneck.machineType,
        cap,
        true,
        'Supervisor rule — move helper from fastest station to slowest',
        false,
        cap.linePiecesPerHour
      )
    ) {
      break;
    }
  }

  return { assignments, moves };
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
      const absentLabel = operatorById.get(a.operatorId)?.name ?? a.operatorId;
      moves.push({
        kind: 'REMOVE_ABSENT',
        operatorId: a.operatorId,
        fromOperationId: a.operationId,
        toOperationId: null,
        fromMachineId: a.machineId,
        toMachineId: null,
        reason: `${absentLabel} is absent; unassigned from ${opName} and freed ${a.machineId}.`,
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
      const swapLabel = operatorById.get(a.operatorId)?.name ?? a.operatorId;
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
          reason: `${a.machineId} is down for the full shift; moved ${swapLabel} with ${operation.name} to available ${operation.machineType} machine ${replacementId}.`,
        });
      } else {
        moves.push({
          kind: 'MACHINE_SWAP',
          operatorId: a.operatorId,
          fromOperationId: a.operationId,
          toOperationId: null,
          fromMachineId: a.machineId,
          toMachineId: null,
          reason: `${a.machineId} is down for the full shift and no free ${operation.machineType} machine is available; unassigned ${swapLabel} from ${operation.name}.`,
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

  const supervisor = supervisorRuleOfThumb(line, effective, assignments, shiftSec);
  const supervisorMoves = [...repairMoves.map((m) => ({ ...m })), ...supervisor.moves];
  const supervisorLine =
    supervisor.moves.length === 0 ? naiveLine : cloneLineWithAssignments(line, supervisor.assignments);
  const supervisorCap = supervisor.moves.length === 0 ? naiveCap : computeCapacity(supervisorLine, effective);
  const supervisorSim = supervisor.moves.length === 0 ? naiveSim : simulateShift(supervisorLine, shocks);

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
      kind: 'REASSIGN' | 'SWAP' | 'COUPLE';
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
      // The candidate's own machine counts as free; skip the move if someone else still shares it.
      if (!withinShareLimits(nextAssignments)) {
        continue;
      }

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

    const isGsdCoupledMode =
      shocks.length > 0 ||
      line.dataSource === 'real' ||
      assignments.some((a) => (a.share ?? 1) < 0.999);

    // Phase A2: Generic Operator-to-Operator Station SWAP — swap a faster skilled operator onto
    // the bottleneck operation and move the bottleneck's slower operator onto the lighter station.
    if (!best && isGsdCoupledMode && currentMin >= 1e-9) {
      const bnSoloAssigns = assignments.filter(
        (a) =>
          a.operationId === bottleneckId &&
          effective.presentOperatorIds.has(a.operatorId) &&
          (a.share ?? 1) >= 0.99 &&
          (assignsByOp.get(a.operatorId)?.length ?? 0) === 1 &&
          downSecondsInShift(effective.downWindows.get(a.machineId)) < shiftSec
      );
      const otherSoloAssigns = assignments.filter(
        (a) =>
          a.operationId !== bottleneckId &&
          effective.presentOperatorIds.has(a.operatorId) &&
          (a.share ?? 1) >= 0.99 &&
          (assignsByOp.get(a.operatorId)?.length ?? 0) === 1 &&
          downSecondsInShift(effective.downWindows.get(a.machineId)) < shiftSec
      );

      for (const bnAssign of bnSoloAssigns) {
        const opSlow = operatorById.get(bnAssign.operatorId)!;
        const slowOnBn = opSlow.skills[reqType] ?? 0;

        for (const otherAssign of otherSoloAssigns) {
          const otherOp = opById.get(otherAssign.operationId)!;
          const opFast = operatorById.get(otherAssign.operatorId)!;
          const fastOnBn = opFast.skills[reqType] ?? 0;
          const slowOnOther = opSlow.skills[otherOp.machineType] ?? 0;

          if (fastOnBn <= slowOnBn + 1e-9 || slowOnOther < MIN_SKILL) {
            continue;
          }

          const nextAssignments = assignments.map((a) => {
            if (a.operatorId === bnAssign.operatorId && a.operationId === bnAssign.operationId) {
              return { ...a, operatorId: opFast.id };
            }
            if (
              a.operatorId === otherAssign.operatorId &&
              a.operationId === otherAssign.operationId
            ) {
              return { ...a, operatorId: opSlow.id };
            }
            return a;
          });

          const trialCap = computeCapacity(cloneLineWithAssignments(line, nextAssignments), effective);
          if (trialCap.linePiecesPerHour <= currentMin + 0.5) {
            continue;
          }
          const trialRates = sortedRates(trialCap);
          if (compareSortedRates(trialRates, currentRates) <= 0) {
            continue;
          }

          const cmpBest = best ? compareSortedRates(trialRates, best.rates) : 1;
          if (!best || cmpBest > 0) {
            const fastLabel = opFast.name || opFast.id;
            const slowLabel = opSlow.name || opSlow.id;
            best = {
              kind: 'SWAP',
              operatorId: opFast.id,
              fromOperationId: otherAssign.operationId,
              fromMachineId: otherAssign.machineId,
              toMachineId: bnAssign.machineId,
              rates: trialRates,
              skill: fastOnBn,
              nextAssignments,
              reason: `Swap stations — ${fastLabel} (${reqType} ${Math.round(fastOnBn * 100)}%) moves to bottleneck ${bottleneckOp.name} (${bnAssign.machineId}) while ${slowLabel} (${otherOp.machineType} ${Math.round(slowOnOther * 100)}%) covers ${otherOp.name} (${otherAssign.machineId}).`,
            };
          }
        }
      }
    }

    // Phase 3B: GSD Couple O:P — share multi-skill operators across 2-3 operations and allow
    // time-slicing partly-idle machines across operators when no empty spare machine exists.
    if (!best) {
      const machineShareByMachine = new Map<string, number>();
      for (const a of assignments) {
        machineShareByMachine.set(
          a.machineId,
          (machineShareByMachine.get(a.machineId) ?? 0) + (a.share ?? 1)
        );
      }
      const usedMachinesAll = new Set(assignments.map((a) => a.machineId));
      const freeMachineForCouple = findLowestFreeMachine(
        line,
        reqType,
        usedMachinesAll,
        effective.downWindows,
        shiftSec
      );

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
          const minExcessRatio = isGsdCoupledMode ? 1.15 : 2.4;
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

        // Determine target machine: (1) free machine, (2) candidate's own compatible machine,
        // or (3) any partly-utilized compatible working machine with >= 15% free time slice!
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
          const partlyFreeMachine = line.machines
            .filter(
              (m) =>
                m.type === reqType &&
                downSecondsInShift(effective.downWindows.get(m.id)) < shiftSec &&
                (machineShareByMachine.get(m.id) ?? 0) <= 0.85
            )
            .sort((a, b) => (machineShareByMachine.get(a.id) ?? 0) - (machineShareByMachine.get(b.id) ?? 0) || compareIdsAsc(a.id, b.id))[0];
          if (partlyFreeMachine) {
            targetMachineId = partlyFreeMachine.id;
            requiresSameMachineShare = true;
          }
        }
        if (!targetMachineId) {
          continue;
        }

        const freeShare = Math.round((1 - usedShare) * 100) / 100;
        const shareGrid =
          freeShare >= 0.1 && !requiresSameMachineShare
            ? [freeShare]
            : list.length === 1
              ? [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8]
              : [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4];

        const otherOpsShareOnTarget = assignments
          .filter((a) => a.operatorId !== candidate.id && a.machineId === targetMachineId)
          .reduce((s, a) => s + (a.share ?? 1), 0);

        for (const targetShare of shareGrid) {
          let updatedOwn: Assignment[];
          if (freeShare >= 0.1 && !requiresSameMachineShare && targetShare <= freeShare + 1e-6) {
            updatedOwn = list.map((a) => ({ ...a }));
          } else {
            const scale = (1 - targetShare) / usedShare;
            updatedOwn = list.map((a) => ({
              ...a,
              share: Math.max(0.05, Math.floor((a.share ?? 1) * scale * 1000) / 1000),
            }));
          }

          // Verify operator total share cap AND total machine share cap across all operators
          const opTotalAfter =
            updatedOwn.reduce((s, a) => s + (a.share ?? 1), 0) + targetShare;
          if (opTotalAfter > 1.0001) {
            continue;
          }

          const machineTotalAfter =
            otherOpsShareOnTarget +
            updatedOwn
              .filter((a) => a.machineId === targetMachineId)
              .reduce((s, a) => s + (a.share ?? 1), 0) +
            targetShare;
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
          // The checks above cover the candidate and the target machine only. Rescaling the candidate's
          // own shares to fill (1 - targetShare) raises them when the candidate had idle time (scale > 1,
          // e.g. 0.3 -> 0.899), so a machine they share with other operators could go above 100%.
          if (!withinShareLimits(nextAssignments)) {
            continue;
          }

          const trialCap = computeCapacity(cloneLineWithAssignments(line, nextAssignments), effective);
          const trialBottleneckRate = trialCap.perOperation[bottleneckId]?.piecesPerHour ?? 0;
          if (currentMin < 1e-9) {
            if (trialBottleneckRate <= 1.0) {
              continue;
            }
          } else if (trialCap.linePiecesPerHour <= currentMin + 0.5) {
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
  let finalLine = hasImproveMoves ? cloneLineWithAssignments(line, assignments) : naiveLine;
  let afterCap = hasImproveMoves ? computeCapacity(finalLine, effective) : naiveCap;
  let afterSim = hasImproveMoves ? simulateShift(finalLine, shocks) : naiveSim;
  let finalMoves = moves;

  // Never recommend a plan that simulates worse than the supervisor rule of thumb.
  if (supervisorSim.outputPerHour > afterSim.outputPerHour + 1e-9) {
    finalLine = supervisorLine;
    afterCap = supervisorCap;
    afterSim = supervisorSim;
    finalMoves = supervisorMoves;
  }

  const outputGainVsNaivePerHour = afterSim.outputPerHour - naiveSim.outputPerHour;
  const outputGainVsNaivePct =
    naiveSim.outputPerHour > 0
      ? ((afterSim.outputPerHour - naiveSim.outputPerHour) / naiveSim.outputPerHour) * 100
      : null;
  const waitPctDropVsNaive = naiveSim.operatorWaitPct - afterSim.operatorWaitPct;
  const outputGainVsSupervisorPerHour = afterSim.outputPerHour - supervisorSim.outputPerHour;
  const outputGainVsSupervisorPct =
    supervisorSim.outputPerHour > 0
      ? ((afterSim.outputPerHour - supervisorSim.outputPerHour) / supervisorSim.outputPerHour) * 100
      : null;
  const waitPctDropVsSupervisor = supervisorSim.operatorWaitPct - afterSim.operatorWaitPct;

  return {
    before: { capacity: beforeCap, sim: beforeSim },
    naiveFix: {
      line: naiveLine,
      capacity: naiveCap,
      sim: naiveSim,
      moves: repairMoves,
    },
    supervisorFix: {
      line: supervisorLine,
      capacity: supervisorCap,
      sim: supervisorSim,
      moves: supervisorMoves,
    },
    after: { line: finalLine, capacity: afterCap, sim: afterSim },
    moves: finalMoves,
    outputGainPerHour: afterSim.outputPerHour - beforeSim.outputPerHour,
    waitPctDrop: beforeSim.operatorWaitPct - afterSim.operatorWaitPct,
    outputGainVsNaivePerHour,
    outputGainVsNaivePct,
    waitPctDropVsNaive,
    outputGainVsSupervisorPerHour,
    outputGainVsSupervisorPct,
    waitPctDropVsSupervisor,
  };
}
