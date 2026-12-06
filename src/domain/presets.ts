// Representative crew-neck T-shirt operation breakdown; replace with real factory SMVs when available.

import {
  GSD_BODY_BO_STYLE,
  GSD_BRA_KTI_STYLE,
  GSD_BRIEF_SN_STYLE,
  GSD_DEMO_SHOCKS_BY_LINE,
  LINE_GSD_BODY,
  LINE_GSD_BRA,
  LINE_GSD_BRIEF,
  createLineDemoPo,
} from './gsdPresets';
import { addWorkingDays } from './poRisk';

export {
  GSD_BODY_BO_STYLE,
  GSD_BRA_KTI_STYLE,
  GSD_BRIEF_SN_STYLE,
  GSD_DEMO_SHOCKS_BY_LINE,
  LINE_GSD_BODY,
  LINE_GSD_BRA,
  LINE_GSD_BRIEF,
  createLineDemoPo,
};
import type {
  Assignment,
  Machine,
  MachineType,
  Operator,
  ProductionLine,
  ProductionOrder,
  ShockEvent,
  StyleDAG,
} from './types';

export const TSHIRT_STYLE: StyleDAG = {
  styleId: 'tee-crew-basic',
  name: 'Crew-neck Basic Tee',
  operations: [
    {
      id: 'prep-neck-rib',
      seqNo: 1,
      desNo: '50',
      name: 'Neck rib tack (circle)',
      smvMin: 0.25,
      machineType: 'SNLS',
      machineCode: 'SNLS',
      spcm: '6',
      attachment: 'STANDARD PRESSER FOOT',
      predecessors: [],
    },
    {
      id: 'label-attach',
      seqNo: 2,
      desNo: '60',
      name: 'Attach care label',
      smvMin: 0.2,
      machineType: 'SNLS',
      machineCode: 'SNLS',
      spcm: '6',
      attachment: 'LABEL CLAMP FOOT',
      predecessors: [],
    },
    {
      id: 'shoulder-join',
      seqNo: 3,
      desNo: '80 90',
      name: 'Join shoulders',
      smvMin: 0.4,
      machineType: 'OVERLOCK',
      machineCode: 'OL2N',
      spcm: '6',
      bight: '5.0',
      attachment: 'TAPE FEEDER GUIDE',
      predecessors: ['label-attach'],
    },
    {
      id: 'neck-rib-attach',
      seqNo: 4,
      desNo: '110',
      name: 'Attach neck rib',
      smvMin: 0.45,
      machineType: 'OVERLOCK',
      machineCode: 'OL2N',
      spcm: '6',
      bight: '5.0',
      attachment: 'RIB EXPANDER GUIDE',
      predecessors: ['shoulder-join', 'prep-neck-rib'],
    },
    {
      id: 'neck-topstitch',
      seqNo: 5,
      desNo: '120 130',
      name: 'Back neck tape & topstitch',
      smvMin: 0.55,
      machineType: 'FLATLOCK',
      machineCode: 'FLFB',
      spcm: '6',
      bight: '4.8',
      attachment: '10MM NECK TAPE BINDER',
      predecessors: ['neck-rib-attach'],
    },
    {
      id: 'sleeve-hem',
      seqNo: 6,
      desNo: '140',
      name: 'Hem sleeves (pair)',
      smvMin: 0.5,
      machineType: 'FLATLOCK',
      machineCode: 'FLFB',
      spcm: '6',
      bight: '5.6',
      attachment: '20MM SWING HEM GUIDE',
      predecessors: [],
    },
    {
      id: 'sleeve-attach',
      seqNo: 7,
      desNo: '160',
      name: 'Attach sleeves',
      smvMin: 0.7,
      machineType: 'OVERLOCK',
      machineCode: 'OL2N',
      spcm: '6',
      bight: '5.0',
      predecessors: ['neck-topstitch', 'sleeve-hem'],
    },
    {
      id: 'side-seam',
      seqNo: 8,
      desNo: '180 190',
      name: 'Side seam close',
      smvMin: 0.8,
      machineType: 'OVERLOCK',
      machineCode: 'OL2N',
      spcm: '6',
      bight: '5.0',
      stitchNote: 'WITH WASH CARE LABEL',
      predecessors: ['sleeve-attach'],
    },
    {
      id: 'bottom-hem',
      seqNo: 9,
      desNo: '210',
      name: 'Bottom hem',
      smvMin: 0.45,
      machineType: 'FLATLOCK',
      machineCode: 'FLFB',
      spcm: '6',
      bight: '5.6',
      attachment: '25MM CYLINDER HEMMER',
      predecessors: ['side-seam'],
    },
    {
      id: 'tacking',
      seqNo: 10,
      desNo: '220',
      name: 'Sleeve & side tacking',
      smvMin: 0.3,
      machineType: 'SNLS',
      machineCode: 'SNLS',
      spcm: '6',
      attachment: 'C/R COMPENSATING FOOT',
      predecessors: ['bottom-hem'],
    },
    {
      id: 'inline-qc',
      seqNo: 11,
      desNo: '240',
      name: 'Inline AQL check',
      smvMin: 0.35,
      machineType: 'QC',
      machineCode: 'QC',
      attachment: 'AQL 2.5 SPEC GAUGE',
      predecessors: ['tacking'],
    },
    {
      id: 'trim-fold',
      seqNo: 12,
      desNo: '260',
      name: 'Thread trim, fold & pack',
      smvMin: 0.6,
      machineType: 'MANUAL',
      machineCode: 'MANU',
      attachment: 'FOLDING BOARD + POLYBAG',
      predecessors: ['inline-qc'],
    },
  ],
};

function makeMachines(prefix: string): Machine[] {
  const machines: Machine[] = [];
  for (let i = 1; i <= 4; i++) machines.push({ id: `${prefix}M-SN-0${i}`, type: 'SNLS' });
  for (let i = 1; i <= 8; i++) machines.push({ id: `${prefix}M-OL-0${i}`, type: 'OVERLOCK' });
  for (let i = 1; i <= 4; i++) machines.push({ id: `${prefix}M-FL-0${i}`, type: 'FLATLOCK' });
  machines.push({ id: `${prefix}M-QC-01`, type: 'QC' });
  machines.push({ id: `${prefix}M-MAN-01`, type: 'MANUAL' });
  machines.push({ id: `${prefix}M-MAN-02`, type: 'MANUAL' });
  return machines;
}

const BASE_OPERATORS: Operator[] = [
  { id: 'op-01', name: 'Kavindi (Op-01)', skills: { SNLS: 0.85, MANUAL: 0.70 } },
  { id: 'op-02', name: 'Nethmi (Op-02)', skills: { SNLS: 0.80, OVERLOCK: 0.70 } },
  { id: 'op-03', name: 'Supuni (Op-03)', skills: { OVERLOCK: 0.85 } },
  { id: 'op-04', name: 'Hansani (Op-04)', skills: { OVERLOCK: 0.80 } },
  { id: 'op-05', name: 'Devindi (Op-05)', skills: { FLATLOCK: 0.85 } },
  { id: 'op-06', name: 'Kasuni (Op-06)', skills: { FLATLOCK: 0.80, SNLS: 0.70 } },
  { id: 'op-07', name: 'Nimesha (Op-07)', skills: { OVERLOCK: 0.85 } },
  { id: 'op-08', name: 'Bihani (Op-08)', skills: { OVERLOCK: 0.80, FLATLOCK: 0.65 } },
  { id: 'op-09', name: 'Janani (Op-09)', skills: { OVERLOCK: 0.90 } },
  { id: 'op-10', name: 'Saduni (Op-10)', skills: { OVERLOCK: 0.80 } },
  { id: 'op-11', name: 'Achini (Op-11)', skills: { FLATLOCK: 0.85 } },
  { id: 'op-12', name: 'Dulani (Op-12)', skills: { SNLS: 0.85, MANUAL: 0.80 } },
  { id: 'op-13', name: 'Harshani (Op-13)', skills: { QC: 0.90, MANUAL: 0.80 } },
  { id: 'op-14', name: 'Maheshi (Op-14)', skills: { MANUAL: 0.90 } },
  { id: 'op-15', name: 'Tashmila (Op-15)', skills: { MANUAL: 0.85, OVERLOCK: 0.75, FLATLOCK: 0.65 } },
];

const BASE_ASSIGNMENTS: Assignment[] = [
  { operatorId: 'op-01', operationId: 'prep-neck-rib', machineId: 'M-SN-01' },
  { operatorId: 'op-02', operationId: 'label-attach', machineId: 'M-SN-02' },
  { operatorId: 'op-03', operationId: 'shoulder-join', machineId: 'M-OL-01' },
  { operatorId: 'op-04', operationId: 'neck-rib-attach', machineId: 'M-OL-02' },
  { operatorId: 'op-05', operationId: 'neck-topstitch', machineId: 'M-FL-01' },
  { operatorId: 'op-06', operationId: 'sleeve-hem', machineId: 'M-FL-02' },
  { operatorId: 'op-07', operationId: 'sleeve-attach', machineId: 'M-OL-03' },
  { operatorId: 'op-08', operationId: 'sleeve-attach', machineId: 'M-OL-04' },
  { operatorId: 'op-09', operationId: 'side-seam', machineId: 'M-OL-05' },
  { operatorId: 'op-10', operationId: 'side-seam', machineId: 'M-OL-06' },
  { operatorId: 'op-11', operationId: 'bottom-hem', machineId: 'M-FL-03' },
  { operatorId: 'op-12', operationId: 'tacking', machineId: 'M-SN-03' },
  { operatorId: 'op-13', operationId: 'inline-qc', machineId: 'M-QC-01' },
  { operatorId: 'op-14', operationId: 'trim-fold', machineId: 'M-MAN-01' },
  { operatorId: 'op-15', operationId: 'trim-fold', machineId: 'M-MAN-02' },
];

export const LINE_A: ProductionLine = {
  id: 'line-a',
  name: 'Line A — Crew-neck Tee',
  style: TSHIRT_STYLE,
  operators: BASE_OPERATORS,
  machines: makeMachines(''),
  assignments: BASE_ASSIGNMENTS,
  wipCap: 20,
  shiftMinutes: 480,
  dataSource: 'representative',
};

function scaleEfficiency(val: number, factor: number): number {
  const scaled = Math.round(val * factor * 100) / 100;
  return Math.max(0, Math.min(1.3, scaled));
}

/** Derives a plant-unique line variant by prefixing operator/machine ids and scaling skill efficiencies. */
export function deriveLine(
  base: ProductionLine,
  id: string,
  name: string,
  efficiencyFactor: number
): ProductionLine {
  const prefix = `${id.replace(/^line-/, '')}-`;
  const operators: Operator[] = base.operators.map((op) => {
    const skills: Partial<Record<MachineType, number>> = {};
    for (const [mType, eff] of Object.entries(op.skills) as Array<[MachineType, number]>) {
      skills[mType] = scaleEfficiency(eff, efficiencyFactor);
    }
    return {
      id: `${prefix}${op.id}`,
      name: `${prefix.toUpperCase()}${op.name}`,
      skills,
    };
  });

  const machines: Machine[] = base.machines.map((m) => ({
    id: `${prefix}${m.id}`,
    type: m.type,
  }));

  const assignments: Assignment[] = base.assignments.map((a) => ({
    operatorId: `${prefix}${a.operatorId}`,
    operationId: a.operationId,
    machineId: `${prefix}${a.machineId}`,
  }));

  return {
    ...base,
    id,
    name,
    operators,
    machines,
    assignments,
  };
}

export const LINE_B: ProductionLine = deriveLine(LINE_A, 'line-b', 'Line B — Crew-neck Tee', 0.95);
export const LINE_C: ProductionLine = deriveLine(LINE_A, 'line-c', 'Line C — Crew-neck Tee', 1.05);

export const DEMO_SHOCKS: ShockEvent[] = [
  { type: 'ABSENT', operatorId: 'op-09' },
  { type: 'MACHINE_DOWN', machineId: 'M-OL-02' },
];

export const DEMO_PO: ProductionOrder = {
  id: 'PO-2041',
  styleId: 'tee-crew-basic',
  lineId: 'line-a',
  quantity: 2400,
  completedQty: 600,
  cutoffDate: '2026-12-11',
};

/**
 * Creates a demo Export PO whose vessel cutoff stays relative to the current date
 * (default 3 working days = 24 shift hours ahead) so judging remains realistic at any date.
 */
export function createDemoPo(todayDate: string, workingDaysAhead = 3): ProductionOrder {
  return {
    ...DEMO_PO,
    cutoffDate: addWorkingDays(todayDate, workingDaysAhead),
  };
}

export const PLANT_PRESET = {
  lines: [LINE_A, LINE_B, LINE_C, LINE_GSD_BRA, LINE_GSD_BRIEF, LINE_GSD_BODY],
};
