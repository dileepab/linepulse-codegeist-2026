export type Currency = 'USD' | 'EUR' | 'VND' | 'BDT' | 'INR' | 'LKR' | 'MXN';

export type MachineType =
  | 'SNLS'
  | 'DNLS'
  | 'OVERLOCK'
  | 'FLATLOCK'
  | 'ZIGZAG'
  | 'BARTACK'
  | 'QC'
  | 'MANUAL';

export interface Operation {
  id: string;
  name: string;
  smvMin: number;
  machineType: MachineType;
  /** Optional GSD machine code shown on floor sheets (e.g. OL1N, OL2N, 2NOL, ZZAG, BTMC, DNFC, NLAT, TABLE, MANU) */
  machineCode?: string;
  /** Optional 1-based GSD operation sequence number */
  seqNo?: number;
  predecessors: string[];
  /** Default 0; valid range 0..0.5 */
  reworkRate?: number;
}

export interface StyleDAG {
  styleId: string;
  name: string;
  operations: Operation[];
}

export interface Operator {
  id: string;
  name: string;
  /** Efficiency multiplier by machine type (0..1.3) */
  skills: Partial<Record<MachineType, number>>;
}

export interface Machine {
  id: string;
  type: MachineType;
  machineCode?: string;
}

export interface Assignment {
  operatorId: string;
  operationId: string;
  machineId: string;
  /** Fraction of shift capacity dedicated to this station (default 1.0; valid (0, 1]) */
  share?: number;
}

export interface ProductionLine {
  id: string;
  name: string;
  style: StyleDAG;
  operators: Operator[];
  machines: Machine[];
  assignments: Assignment[];
  wipCap: number;
  shiftMinutes: number;
  dataSource: 'real' | 'representative';
}

export type ShockEvent =
  | { type: 'ABSENT'; operatorId: string }
  | { type: 'MACHINE_DOWN'; machineId: string; fromMinute?: number; durationMin?: number }
  | { type: 'REWORK_SPIKE'; operationId: string; reworkRate: number };

export interface ProductionOrder {
  id: string;
  styleId: string;
  lineId: string;
  quantity: number;
  completedQty: number;
  /** YYYY-MM-DD */
  cutoffDate: string;
}

export interface EffectiveLineState {
  presentOperatorIds: Set<string>;
  downWindows: Map<string, Array<[number, number]>>;
  reworkByOp: Map<string, number>;
}

export class DomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DomainError';
  }
}

export const MIN_SKILL = 0.6;
