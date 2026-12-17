import { DEMO_SHOCKS, GSD_DEMO_SHOCKS_BY_LINE, LINE_A } from './presets';
import { MIN_SKILL, type Assignment, type ProductionLine, type ShockEvent } from './types';

/**
 * Deterministic sample disruption for a line with no preset one (custom GSD styles): one absent
 * operator on the heaviest operation, preferring one another operator also covers (like op-09 on
 * Line A's side seam), plus one machine of another operator whose type has a free standby spare,
 * so the plan shows a MACHINE_SWAP. Falls back to a machine of the absent operator's type (freed by
 * the absence), then to the absence alone.
 * The absent operator is taken, if possible, from those whose uncovered operations another operator
 * can pick up (skill >= MIN_SKILL on that machine type, at most 3 operations, as the balancer's
 * Couple O:P needs), so the plan can recover: a lone DNLS operator is skipped, since the default
 * custom skills have no DNLS. Among those, one that leaves a spare-type machine to stop comes first.
 */
function pickLineSampleShocks(line: ProductionLine): ShockEvent[] {
  const operatorIds = new Set(line.operators.map((o) => o.id));
  const machineById = new Map(line.machines.map((m) => [m.id, m]));
  const operationById = new Map(line.style.operations.map((op) => [op.id, op]));
  const staffed = line.assignments.filter(
    (a) => operatorIds.has(a.operatorId) && machineById.has(a.machineId) && operationById.has(a.operationId)
  );
  const operatorsByOperation = new Map<string, Set<string>>();
  const opCountByOperator = new Map<string, number>();
  for (const a of staffed) {
    const set = operatorsByOperation.get(a.operationId) ?? new Set<string>();
    set.add(a.operatorId);
    operatorsByOperation.set(a.operationId, set);
    opCountByOperator.set(a.operatorId, (opCountByOperator.get(a.operatorId) ?? 0) + 1);
  }
  const assignedMachineIds = new Set(line.assignments.map((a) => a.machineId));
  const spareTypes = new Set(line.machines.filter((m) => !assignedMachineIds.has(m.id)).map((m) => m.type));
  const machineType = (a: Assignment) => machineById.get(a.machineId)!.type;

  // Keep at least one operator present: a one-operator line only gets the machine stop.
  let absent: Assignment | undefined;
  if (new Set(staffed.map((a) => a.operatorId)).size >= 2) {
    const isShared = (a: Assignment) => (operatorsByOperation.get(a.operationId)?.size ?? 0) > 1;
    const smv = (a: Assignment) => operationById.get(a.operationId)!.smvMin;
    const heaviest = (pool: Assignment[]): Assignment | undefined => {
      let best: Assignment | undefined;
      for (const a of pool) {
        if (!best || (isShared(a) !== isShared(best) ? isShared(a) : smv(a) > smv(best))) {
          best = a;
        }
      }
      return best;
    };
    const coverable = (operatorId: string) =>
      staffed
        .filter((a) => a.operatorId === operatorId && !isShared(a))
        .every((a) => {
          const type = operationById.get(a.operationId)!.machineType;
          return line.operators.some(
            (o) => o.id !== operatorId && (opCountByOperator.get(o.id) ?? 0) <= 3 && (o.skills[type] ?? 0) >= MIN_SKILL
          );
        });
    const leavesSpareDown = (operatorId: string) =>
      staffed.some((a) => a.operatorId !== operatorId && spareTypes.has(machineType(a)));
    const recoverable = staffed.filter((a) => coverable(a.operatorId));
    absent =
      heaviest(recoverable.filter((a) => leavesSpareDown(a.operatorId))) ?? heaviest(recoverable) ?? heaviest(staffed);
  }

  const absentType = absent ? machineType(absent) : undefined;
  const others = staffed.filter((a) => a.operatorId !== absent?.operatorId);
  const down =
    others.find((a) => spareTypes.has(machineType(a))) ??
    others.find((a) => absentType !== undefined && machineType(a) === absentType);

  return [
    ...(absent ? [{ type: 'ABSENT' as const, operatorId: absent.operatorId }] : []),
    ...(down ? [{ type: 'MACHINE_DOWN' as const, machineId: down.machineId }] : []),
  ];
}

/**
 * Sample disruption ("Load sample disruption" / seeded Jira demo) that exists on the given line:
 * the GSD preset shocks, Line A's DEMO_SHOCKS, DEMO_SHOCKS mapped to a derived line's id prefix
 * (Line B "b-op-09", "b-M-OL-02"), or a deterministic pick for custom styles.
 */
export function sampleShocksForLine(line: ProductionLine): ShockEvent[] {
  const gsdShocks = GSD_DEMO_SHOCKS_BY_LINE[line.id];
  if (gsdShocks) {
    return gsdShocks;
  }
  if (line.id === LINE_A.id) {
    return DEMO_SHOCKS;
  }

  // deriveLine prefixes operator and machine ids with "<id without line->-"; operation ids are unchanged.
  const prefix = `${line.id.replace(/^line-/, '')}-`;
  const operatorIds = new Set(line.operators.map((o) => o.id));
  const machineIds = new Set(line.machines.map((m) => m.id));
  const operationIds = new Set(line.style.operations.map((op) => op.id));
  const mapped: ShockEvent[] = DEMO_SHOCKS.map((s) =>
    s.type === 'ABSENT'
      ? { ...s, operatorId: `${prefix}${s.operatorId}` }
      : s.type === 'MACHINE_DOWN'
        ? { ...s, machineId: `${prefix}${s.machineId}` }
        : { ...s }
  );
  const allExist = mapped.every((s) =>
    s.type === 'ABSENT'
      ? operatorIds.has(s.operatorId)
      : s.type === 'MACHINE_DOWN'
        ? machineIds.has(s.machineId)
        : operationIds.has(s.operationId)
  );
  return allExist ? mapped : pickLineSampleShocks(line);
}
