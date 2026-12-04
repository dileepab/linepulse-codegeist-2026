import { computeCapacity, stationCycleSec } from './capacity';
import {
  MIN_SKILL,
  type EffectiveLineState,
  type ProductionLine,
  type ShockEvent,
} from './types';
import { topoOrder, validateLine } from './validation';

export interface StationResult {
  operatorId: string;
  operationId: string;
  machineId: string;
  share?: number;
  workSec: number;
  starvedSec: number;
  blockedSec: number;
  downSec: number;
  pieces: number;
  utilizationPct: number;
}

export interface OperationSimResult {
  operationId: string;
  stations: number;
  finalQueue: number;
  maxQueue: number;
}

export interface SimulationResult {
  totalOutput: number;
  outputPerHour: number;
  stations: StationResult[];
  operations: OperationSimResult[];
  operatorWaitPct: number;
  lineEfficiencyPct: number;
  unstaffedOperationIds: string[];
  idleOperatorIds: string[];
  bottleneckOperationId: string;
}

function mergeWindows(windows: Array<[number, number]>): Array<[number, number]> {
  if (windows.length <= 1) {
    return windows;
  }
  const sorted = [...windows].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [sorted[0]!];
  for (let i = 1; i < sorted.length; i++) {
    const [start, end] = sorted[i]!;
    const last = merged[merged.length - 1]!;
    if (start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

/** Applies attendance, machine-down, and rework-spike shocks to a production line. */
export function applyShocks(line: ProductionLine, shocks: ShockEvent[] = []): EffectiveLineState {
  const shiftSec = line.shiftMinutes * 60;
  const presentOperatorIds = new Set(line.operators.map((op) => op.id));
  const rawDownWindows = new Map<string, Array<[number, number]>>();
  const reworkByOp = new Map<string, number>();

  for (const op of line.style.operations) {
    reworkByOp.set(op.id, op.reworkRate ?? 0);
  }

  for (const shock of shocks) {
    if (shock.type === 'ABSENT') {
      presentOperatorIds.delete(shock.operatorId);
    } else if (shock.type === 'MACHINE_DOWN') {
      const fromMin = shock.fromMinute ?? 0;
      const durMin = shock.durationMin ?? line.shiftMinutes;
      const startSec = Math.max(0, fromMin * 60);
      const endSec = Math.min(shiftSec, Math.max(startSec, (fromMin + durMin) * 60));
      if (endSec > startSec) {
        const list = rawDownWindows.get(shock.machineId) ?? [];
        list.push([startSec, endSec]);
        rawDownWindows.set(shock.machineId, list);
      }
    } else if (shock.type === 'REWORK_SPIKE') {
      reworkByOp.set(shock.operationId, shock.reworkRate);
    }
  }

  const downWindows = new Map<string, Array<[number, number]>>();
  for (const [machineId, windows] of rawDownWindows.entries()) {
    downWindows.set(machineId, mergeWindows(windows));
  }

  return { presentOperatorIds, downWindows, reworkByOp };
}

function isMachineDownAt(windows: Array<[number, number]> | undefined, t: number): boolean {
  if (!windows) {
    return false;
  }
  for (const [start, end] of windows) {
    if (t >= start && t < end) {
      return true;
    }
  }
  return false;
}

const BUNDLE_WINDOW_SEC = 120;

interface SimStation {
  operatorId: string;
  operationId: string;
  machineId: string;
  share: number;
  isShared: boolean;
  activeMask: Uint8Array | null;
  validSkill: boolean;
  cycleSec: number;
  state: 'IDLE' | 'BUSY' | 'BLOCKED';
  remaining: number;
  workSec: number;
  starvedSec: number;
  blockedSec: number;
  downSec: number;
  pieces: number;
}

/**
 * Deterministic discrete-time (dt = 1s) assembly DAG shift simulator with WIP-capped
 * inter-operation buffers, starvation, blocking, machine downtime freezing, and
 * time-sliced Couple O:P shared operator scheduling.
 */
export function simulateShift(line: ProductionLine, shocks: ShockEvent[] = []): SimulationResult {
  validateLine(line);
  const effective = applyShocks(line, shocks);
  const capacity = computeCapacity(line, effective);

  const order = topoOrder(line.style);
  const orderIndex = new Map(order.map((id, idx) => [id, idx]));
  const revOrder = [...order].reverse();
  const sinkId = order[order.length - 1]!;
  const shiftSec = Math.round(line.shiftMinutes * 60);

  const opById = new Map(line.style.operations.map((op) => [op.id, op]));
  const operatorById = new Map(line.operators.map((op) => [op.id, op]));

  const stationsByOp = new Map<string, SimStation[]>();
  for (const opId of order) {
    stationsByOp.set(opId, []);
  }

  const presentByOperator = new Map<string, typeof line.assignments>();
  for (const assignment of line.assignments) {
    if (!effective.presentOperatorIds.has(assignment.operatorId)) {
      continue;
    }
    const list = presentByOperator.get(assignment.operatorId) ?? [];
    list.push(assignment);
    presentByOperator.set(assignment.operatorId, list);
  }

  const presentAssigns = line.assignments.filter((a) => effective.presentOperatorIds.has(a.operatorId));
  const machineAssignCounts = new Map<string, number>();
  for (const a of presentAssigns) {
    machineAssignCounts.set(a.machineId, (machineAssignCounts.get(a.machineId) ?? 0) + 1);
  }

  const opBusy = new Map<string, Uint8Array>();
  const machineBusy = new Map<string, Uint8Array>();
  const opLastCursor = new Map<string, number>();
  const assignedPresentOps = new Set<string>();

  for (const [operatorId] of presentByOperator.entries()) {
    assignedPresentOps.add(operatorId);
    opBusy.set(operatorId, new Uint8Array(BUNDLE_WINDOW_SEC));
    opLastCursor.set(operatorId, 0);
  }
  for (const m of line.machines) {
    machineBusy.set(m.id, new Uint8Array(BUNDLE_WINDOW_SEC));
  }

  // Schedule conflict-free 120-tick slices: allocate multi-assignment shared machines first so
  // different operators sharing one machine never collide on the same second.
  const allToSchedule = presentAssigns.map((assignment) => {
    const opList = presentByOperator.get(assignment.operatorId)!;
    const isShared =
      opList.length > 1 ||
      (assignment.share ?? 1) < 0.9999 ||
      (machineAssignCounts.get(assignment.machineId) ?? 0) > 1;
    return { assignment, opListLen: opList.length, isShared };
  });

  allToSchedule.sort((a, b) => {
    const mCountA = machineAssignCounts.get(a.assignment.machineId) ?? 1;
    const mCountB = machineAssignCounts.get(b.assignment.machineId) ?? 1;
    if (mCountA !== mCountB) return mCountB - mCountA;
    if (a.assignment.operatorId !== b.assignment.operatorId) {
      return a.assignment.operatorId < b.assignment.operatorId ? -1 : 1;
    }
    return (
      (orderIndex.get(a.assignment.operationId) ?? 0) -
      (orderIndex.get(b.assignment.operationId) ?? 0)
    );
  });

  for (const item of allToSchedule) {
    const { assignment, isShared } = item;
    const operatorId = assignment.operatorId;
    const share = assignment.share ?? 1;
    let activeMask: Uint8Array | null = null;

    if (isShared) {
      activeMask = new Uint8Array(BUNDLE_WINDOW_SEC);
      const oMask = opBusy.get(operatorId)!;
      const mMask = machineBusy.get(assignment.machineId)!;
      const needed = Math.min(
        BUNDLE_WINDOW_SEC,
        Math.max(1, Math.round(share * BUNDLE_WINDOW_SEC))
      );
      const startAt = opLastCursor.get(operatorId) ?? 0;
      let allocated = 0;
      let lastTick = startAt;
      for (let step = 0; step < BUNDLE_WINDOW_SEC && allocated < needed; step++) {
        const p = (startAt + step) % BUNDLE_WINDOW_SEC;
        if (oMask[p] === 0 && mMask[p] === 0) {
          activeMask[p] = 1;
          oMask[p] = 1;
          mMask[p] = 1;
          allocated += 1;
          lastTick = (p + 1) % BUNDLE_WINDOW_SEC;
        }
      }
      opLastCursor.set(operatorId, lastTick);
    }

    const op = opById.get(assignment.operationId)!;
    const operator = operatorById.get(operatorId)!;
    const eff = operator.skills[op.machineType] ?? 0;
    const rework = effective.reworkByOp.get(op.id) ?? 0;
    const cycleSec = stationCycleSec(op, operator, rework);

    stationsByOp.get(op.id)!.push({
      operatorId,
      operationId: assignment.operationId,
      machineId: assignment.machineId,
      share,
      isShared,
      activeMask,
      validSkill: eff >= MIN_SKILL,
      cycleSec,
      state: 'IDLE',
      remaining: 0,
      workSec: 0,
      starvedSec: 0,
      blockedSec: 0,
      downSec: 0,
      pieces: 0,
    });
  }

  for (const list of stationsByOp.values()) {
    list.sort((a, b) => (a.operatorId < b.operatorId ? -1 : a.operatorId > b.operatorId ? 1 : 0));
  }

  const out = new Map<string, number>();
  const maxQueue = new Map<string, number>();
  for (const opId of order) {
    out.set(opId, 0);
    maxQueue.set(opId, 0);
  }

  let completed = 0;

  const tryRelease = (opId: string): boolean => {
    if (opId === sinkId) {
      completed += 1;
      return true;
    }
    const q = out.get(opId)!;
    if (q < line.wipCap) {
      const nextQ = q + 1;
      out.set(opId, nextQ);
      if (nextQ > maxQueue.get(opId)!) {
        maxQueue.set(opId, nextQ);
      }
      return true;
    }
    return false;
  };

  for (let t = 0; t < shiftSec; t++) {
    const phase = t % BUNDLE_WINDOW_SEC;
    for (const opId of revOrder) {
      const op = opById.get(opId)!;
      const stations = stationsByOp.get(opId)!;
      for (const st of stations) {
        if (st.activeMask && st.activeMask[phase] === 0) {
          continue;
        }
        if (isMachineDownAt(effective.downWindows.get(st.machineId), t)) {
          st.downSec += 1;
          continue;
        }

        if (st.state === 'BLOCKED') {
          if (tryRelease(opId)) {
            st.pieces += 1;
            st.state = 'IDLE';
          } else {
            st.blockedSec += 1;
            continue;
          }
        }

        if (st.state === 'IDLE') {
          if (!st.validSkill) {
            st.starvedSec += 1;
            continue;
          }
          let canStart = true;
          for (const predId of op.predecessors) {
            if (out.get(predId)! < 1) {
              canStart = false;
              break;
            }
          }
          if (!canStart) {
            st.starvedSec += 1;
            continue;
          }
          for (const predId of op.predecessors) {
            out.set(predId, out.get(predId)! - 1);
          }
          st.state = 'BUSY';
          st.remaining = st.cycleSec;
        }

        if (st.state === 'BUSY') {
          st.remaining -= 1;
          st.workSec += 1;
          if (st.remaining <= 0) {
            if (tryRelease(opId)) {
              st.pieces += 1;
              st.state = 'IDLE';
            } else {
              st.state = 'BLOCKED';
            }
          }
        }
      }
    }
  }

  const stationResults: StationResult[] = [];
  let totalWaitSec = 0;
  let totalAvailSec = 0;

  for (const opId of order) {
    for (const st of stationsByOp.get(opId)!) {
      const activeSec = st.isShared
        ? st.workSec + st.starvedSec + st.blockedSec + st.downSec
        : shiftSec;
      const avail = activeSec - st.downSec;
      totalWaitSec += st.starvedSec + st.blockedSec;
      totalAvailSec += avail;
      stationResults.push({
        operatorId: st.operatorId,
        operationId: st.operationId,
        machineId: st.machineId,
        ...(st.share < 0.9999 ? { share: st.share } : {}),
        workSec: st.workSec,
        starvedSec: st.starvedSec,
        blockedSec: st.blockedSec,
        downSec: st.downSec,
        pieces: st.pieces,
        utilizationPct: avail > 0 ? (st.workSec / avail) * 100 : 0,
      });
    }
  }

  const operations: OperationSimResult[] = [];
  const unstaffedOperationIds: string[] = [];
  for (const opId of order) {
    const stList = stationsByOp.get(opId)!;
    if (stList.length === 0) {
      unstaffedOperationIds.push(opId);
    }
    const effectiveStations =
      Math.round(stList.reduce((sum, st) => sum + st.share, 0) * 100) / 100;
    operations.push({
      operationId: opId,
      stations: effectiveStations,
      finalQueue: out.get(opId)!,
      maxQueue: maxQueue.get(opId)!,
    });
  }

  const idleOperatorIds = line.operators
    .filter((op) => effective.presentOperatorIds.has(op.id) && !assignedPresentOps.has(op.id))
    .map((op) => op.id);

  const totalSmv = line.style.operations.reduce((sum, op) => sum + op.smvMin, 0);
  const presentAssignedCount = assignedPresentOps.size;

  return {
    totalOutput: completed,
    outputPerHour: completed / (line.shiftMinutes / 60),
    stations: stationResults,
    operations,
    operatorWaitPct: totalAvailSec > 0 ? (totalWaitSec / totalAvailSec) * 100 : 0,
    lineEfficiencyPct:
      presentAssignedCount > 0 ? ((completed * totalSmv) / (presentAssignedCount * line.shiftMinutes)) * 100 : 0,
    unstaffedOperationIds,
    idleOperatorIds,
    bottleneckOperationId: capacity.bottleneckOperationId,
  };
}
