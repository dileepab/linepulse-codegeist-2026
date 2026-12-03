import { DomainError, type Operation, type ProductionLine, type StyleDAG } from './types';

function compareIdsAsc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Validates a style operation DAG and computes deterministic topological order
 * (Kahn's algorithm breaking ties by operation id ascending).
 */
function analyzeStyle(style: StyleDAG): string[] {
  const opById = new Map<string, Operation>();
  for (const op of style.operations) {
    if (opById.has(op.id)) {
      throw new DomainError(`Duplicate operation id "${op.id}" in style "${style.styleId}".`);
    }
    if (!Number.isFinite(op.smvMin) || op.smvMin <= 0) {
      throw new DomainError(`Operation "${op.id}" must have smvMin > 0 (got ${op.smvMin}).`);
    }
    if (op.reworkRate !== undefined && (!Number.isFinite(op.reworkRate) || op.reworkRate < 0 || op.reworkRate > 0.5)) {
      throw new DomainError(`Operation "${op.id}" has invalid reworkRate ${op.reworkRate} (expected 0..0.5).`);
    }
    opById.set(op.id, op);
  }

  const successors = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const op of style.operations) {
    successors.set(op.id, []);
    inDegree.set(op.id, 0);
  }

  for (const op of style.operations) {
    const seenPreds = new Set<string>();
    for (const predId of op.predecessors) {
      if (!opById.has(predId)) {
        throw new DomainError(`Operation "${op.id}" references unknown predecessor "${predId}".`);
      }
      if (seenPreds.has(predId)) {
        continue;
      }
      seenPreds.add(predId);
      successors.get(predId)!.push(op.id);
      inDegree.set(op.id, (inDegree.get(op.id) ?? 0) + 1);
    }
  }

  const sinks: string[] = [];
  for (const [opId, succs] of successors.entries()) {
    if (succs.length > 1) {
      throw new DomainError(
        `Operation "${opId}" has ${succs.length} successors; assembly DAG must be an in-tree with out-degree <= 1.`
      );
    }
    if (succs.length === 0) {
      sinks.push(opId);
    }
  }

  if (sinks.length !== 1) {
    throw new DomainError(
      `Style "${style.styleId}" must have exactly 1 sink operation (found ${sinks.length}).`
    );
  }

  const ready: string[] = [];
  for (const [opId, deg] of inDegree.entries()) {
    if (deg === 0) {
      ready.push(opId);
    }
  }
  ready.sort(compareIdsAsc);

  const order: string[] = [];
  while (ready.length > 0) {
    const current = ready.shift()!;
    order.push(current);
    for (const nextId of successors.get(current)!) {
      const nextDeg = inDegree.get(nextId)! - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) {
        ready.push(nextId);
      }
    }
    ready.sort(compareIdsAsc);
  }

  if (order.length !== style.operations.length) {
    throw new DomainError(`Style "${style.styleId}" contains a cycle.`);
  }

  return order;
}

/** Validates an operation style DAG and throws DomainError on structural violations. */
export function validateStyle(style: StyleDAG): void {
  analyzeStyle(style);
}

/** Returns deterministic topological order (Kahn's algorithm, ascending id tie-break). */
export function topoOrder(style: StyleDAG): string[] {
  return analyzeStyle(style);
}

/** Validates a production line's style DAG, resources, assignments, and shift bounds. */
export function validateLine(line: ProductionLine): void {
  analyzeStyle(line.style);

  if (!Number.isFinite(line.wipCap) || line.wipCap < 1) {
    throw new DomainError(`Line "${line.id}" must have wipCap >= 1 (got ${line.wipCap}).`);
  }
  if (!Number.isFinite(line.shiftMinutes) || line.shiftMinutes <= 0) {
    throw new DomainError(`Line "${line.id}" must have shiftMinutes > 0 (got ${line.shiftMinutes}).`);
  }

  const opById = new Map(line.style.operations.map((op) => [op.id, op]));
  const opIds = new Set(opById.keys());
  const operatorIds = new Set<string>();
  for (const op of line.operators) {
    if (operatorIds.has(op.id)) {
      throw new DomainError(`Duplicate operator id "${op.id}" in line "${line.id}".`);
    }
    operatorIds.add(op.id);
  }

  const machineById = new Map<string, (typeof line.machines)[number]>();
  for (const machine of line.machines) {
    if (machineById.has(machine.id)) {
      throw new DomainError(`Duplicate machine id "${machine.id}" in line "${line.id}".`);
    }
    machineById.set(machine.id, machine);
  }

  const operatorShareTotals = new Map<string, number>();
  const operatorOpPairs = new Set<string>();
  const machineOwner = new Map<string, string>();
  const machineShareTotals = new Map<string, number>();

  for (const assignment of line.assignments) {
    if (!operatorIds.has(assignment.operatorId)) {
      throw new DomainError(`Assignment references unknown operator "${assignment.operatorId}".`);
    }
    if (!opIds.has(assignment.operationId)) {
      throw new DomainError(`Assignment references unknown operation "${assignment.operationId}".`);
    }
    const machine = machineById.get(assignment.machineId);
    if (!machine) {
      throw new DomainError(`Assignment references unknown machine "${assignment.machineId}".`);
    }

    const share = assignment.share ?? 1;
    if (!Number.isFinite(share) || share <= 0 || share > 1.0001) {
      throw new DomainError(
        `Assignment share for operator "${assignment.operatorId}" must be in (0, 1] (got ${assignment.share}).`
      );
    }

    const pairKey = `${assignment.operatorId}::${assignment.operationId}`;
    if (operatorOpPairs.has(pairKey)) {
      throw new DomainError(`Operator "${assignment.operatorId}" is assigned more than once.`);
    }
    operatorOpPairs.add(pairKey);

    const nextOpShare = (operatorShareTotals.get(assignment.operatorId) ?? 0) + share;
    if (nextOpShare > 1.0001) {
      throw new DomainError(`Operator "${assignment.operatorId}" is assigned more than once.`);
    }
    operatorShareTotals.set(assignment.operatorId, nextOpShare);

    const existingOwner = machineOwner.get(assignment.machineId);
    const nextMachineShare = (machineShareTotals.get(assignment.machineId) ?? 0) + share;
    if ((existingOwner !== undefined && existingOwner !== assignment.operatorId) || nextMachineShare > 1.0001) {
      throw new DomainError(`Machine "${assignment.machineId}" is assigned more than once.`);
    }
    machineOwner.set(assignment.machineId, assignment.operatorId);
    machineShareTotals.set(assignment.machineId, nextMachineShare);

    const operation = opById.get(assignment.operationId)!;
    if (machine.type !== operation.machineType) {
      throw new DomainError(
        `Machine "${machine.id}" (${machine.type}) does not match operation "${operation.id}" (${operation.machineType}).`
      );
    }
  }
}
