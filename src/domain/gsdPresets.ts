// Anonymized real Sri Lankan export intimate-apparel GSD operation breakdowns & U-line layouts.
// Zero company or buyer brand identifiers included.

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

function buildSkills(
  primary: MachineType[],
  secondary: Partial<Record<MachineType, number>> = {}
): Partial<Record<MachineType, number>> {
  const skills: Partial<Record<MachineType, number>> = { ...secondary };
  for (const m of primary) {
    skills[m] = 1.0;
  }
  return skills;
}

// ============================================================================
// 1. GSD Style GSD-BRA-01 — Classic Cup Bra (14 Operations · Total SMV 6.936 · 16 Mo · 21 W/P)
// Target @ 100% = 138 pcs/h | 80% = 111 pcs/h | Pitch = 0.43 min
// ============================================================================

export const GSD_BRA_KTI_STYLE: StyleDAG = {
  styleId: 'gsd-bra-01',
  name: 'GSD-BRA-01 — Classic Cup Bra (GSD)',
  operations: [
    {
      id: 'kti-01',
      seqNo: 1,
      desNo: '70 80',
      name: 'Mark on the cup (x4)',
      smvMin: 0.2,
      machineType: 'MANUAL',
      machineCode: 'MANU',
      attachment: 'CUP PATTERN TEMPLATE',
      predecessors: [],
    },
    {
      id: 'kti-02',
      seqNo: 2,
      desNo: '90',
      name: 'Overlock fabric cup allround',
      smvMin: 0.899,
      machineType: 'OVERLOCK',
      machineCode: 'OL1N',
      spcm: '12',
      bight: '2.0',
      attachment: 'BABY OL STITCH',
      predecessors: ['kti-01'],
    },
    {
      id: 'kti-03',
      seqNo: 3,
      desNo: '100 110',
      name: 'Attach elastic to cup neckline & armhole + dechain',
      smvMin: 0.488,
      machineType: 'ZIGZAG',
      machineCode: 'ZZAG',
      spcm: '8',
      bight: '3.0',
      attachment: 'ELASTIC ATTACH FOOT + DEVICER',
      predecessors: ['kti-02'],
    },
    {
      id: 'kti-04',
      seqNo: 4,
      desNo: '120',
      name: 'Gathering fabric cup neckline & armhole',
      smvMin: 0.652,
      machineType: 'SNLS',
      machineCode: 'SNLS',
      spcm: '6',
      attachment: 'GATHERING FOOT',
      predecessors: ['kti-03'],
    },
    {
      id: 'kti-05',
      seqNo: 5,
      desNo: '130',
      name: 'Join in & out cup on neckline & armhole',
      smvMin: 0.908,
      machineType: 'ZIGZAG',
      machineCode: 'ZZAG',
      spcm: '8',
      bight: '3.0',
      attachment: '3P INSETOR FOOT',
      predecessors: ['kti-04'],
    },
    {
      id: 'kti-06',
      seqNo: 6,
      desNo: '150',
      name: 'Surging the cup bottom',
      smvMin: 0.45,
      machineType: 'OVERLOCK',
      machineCode: 'OL2N',
      spcm: '6',
      bight: '5.0',
      predecessors: ['kti-05'],
    },
    {
      id: 'kti-07',
      seqNo: 7,
      desNo: '155',
      name: 'Mark cup bottom',
      smvMin: 0.15,
      machineType: 'MANUAL',
      machineCode: 'MANU',
      predecessors: ['kti-06'],
    },
    {
      id: 'kti-08',
      seqNo: 8,
      desNo: '160',
      name: 'Tack label',
      smvMin: 0.157,
      machineType: 'SNLS',
      machineCode: 'SNLS',
      spcm: '6',
      predecessors: ['kti-07'],
    },
    {
      id: 'kti-09',
      seqNo: 9,
      desNo: '170 180',
      name: 'Tack cup bottom with insert shoulder',
      smvMin: 0.878,
      machineType: 'ZIGZAG',
      machineCode: 'ZZAG',
      spcm: '6',
      bight: '3.0',
      attachment: 'C/R FOOT',
      stitchNote: 'NORMAL STITCH',
      predecessors: ['kti-08'],
    },
    {
      id: 'kti-10',
      seqNo: 10,
      desNo: '190',
      name: 'Tack shoulder to cup spike + trim excess',
      smvMin: 0.347,
      machineType: 'BARTACK',
      machineCode: 'BTMC',
      attachment: 'WITH 3D PLATE',
      predecessors: ['kti-09'],
    },
    {
      id: 'kti-11',
      seqNo: 11,
      desNo: '220',
      name: 'Final trimming',
      smvMin: 0.45,
      machineType: 'MANUAL',
      machineCode: 'MANU',
      predecessors: ['kti-10'],
    },
    {
      id: 'kti-12',
      seqNo: 12,
      desNo: '220',
      name: 'Final checking',
      smvMin: 0.451,
      machineType: 'QC',
      machineCode: 'MANU',
      attachment: 'MEASURE TAPE / AQL GAUGE',
      predecessors: ['kti-11'],
    },
    {
      id: 'kti-13',
      seqNo: 13,
      desNo: '220',
      name: 'Insert shoulder edge loop into underbreast',
      smvMin: 0.223,
      machineType: 'MANUAL',
      machineCode: 'TABLE',
      predecessors: ['kti-12'],
    },
    {
      id: 'kti-14',
      seqNo: 14,
      desNo: '405',
      name: 'Packing with insert hangers',
      smvMin: 0.683,
      machineType: 'MANUAL',
      machineCode: 'TABLE',
      attachment: 'HANGER + TISSUE PACK',
      predecessors: ['kti-13'],
    },
  ],
};

const KTI_MACHINES: Machine[] = [
  // 3 OL1N + 2 OL2N = 5 Overlocks (+ 1 spare)
  { id: 'kti-M-OL-01', type: 'OVERLOCK', machineCode: 'OL1N' },
  { id: 'kti-M-OL-02', type: 'OVERLOCK', machineCode: 'OL1N' },
  { id: 'kti-M-OL-03', type: 'OVERLOCK', machineCode: 'OL1N' },
  { id: 'kti-M-OL-04', type: 'OVERLOCK', machineCode: 'OL2N' },
  { id: 'kti-M-OL-05', type: 'OVERLOCK', machineCode: 'OL2N' },
  // 9 ZZAG machines on U-line (2 on Op3, 3 on Op5, 4 on Op9)
  { id: 'kti-M-ZZ-01', type: 'ZIGZAG', machineCode: 'ZZAG' },
  { id: 'kti-M-ZZ-02', type: 'ZIGZAG', machineCode: 'ZZAG' },
  { id: 'kti-M-ZZ-03', type: 'ZIGZAG', machineCode: 'ZZAG' },
  { id: 'kti-M-ZZ-04', type: 'ZIGZAG', machineCode: 'ZZAG' },
  { id: 'kti-M-ZZ-05', type: 'ZIGZAG', machineCode: 'ZZAG' },
  { id: 'kti-M-ZZ-06', type: 'ZIGZAG', machineCode: 'ZZAG' },
  { id: 'kti-M-ZZ-07', type: 'ZIGZAG', machineCode: 'ZZAG' },
  { id: 'kti-M-ZZ-08', type: 'ZIGZAG', machineCode: 'ZZAG' },
  { id: 'kti-M-ZZ-09', type: 'ZIGZAG', machineCode: 'ZZAG' },
  // 3 SNLS machines (2 on Op4, 1 on Op8)
  { id: 'kti-M-SN-01', type: 'SNLS', machineCode: 'SNLS' },
  { id: 'kti-M-SN-02', type: 'SNLS', machineCode: 'SNLS' },
  { id: 'kti-M-SN-03', type: 'SNLS', machineCode: 'SNLS' },
  // 1 BTMC + 1 spare BTMC
  { id: 'kti-M-BT-01', type: 'BARTACK', machineCode: 'BTMC' },
  { id: 'kti-M-BT-02', type: 'BARTACK', machineCode: 'BTMC' },
  // Manual & QC tables
  { id: 'kti-M-TB-01', type: 'MANUAL', machineCode: 'MANU' },
  { id: 'kti-M-TB-02', type: 'MANUAL', machineCode: 'MANU' },
  { id: 'kti-M-TB-03', type: 'MANUAL', machineCode: 'MANU' },
  { id: 'kti-M-TB-04', type: 'MANUAL', machineCode: 'TABLE' },
  { id: 'kti-M-TB-05', type: 'MANUAL', machineCode: 'TABLE' },
  { id: 'kti-M-TB-06', type: 'MANUAL', machineCode: 'TABLE' },
  { id: 'kti-M-TB-07', type: 'MANUAL', machineCode: 'TABLE' },
  { id: 'kti-M-QC-01', type: 'QC', machineCode: 'MANU' },
  { id: 'kti-M-QC-02', type: 'QC', machineCode: 'MANU' },
];

const KTI_OPERATORS: Operator[] = [
  { id: 'kti-op-01', name: 'Dilani (Bra-Op-01)', skills: buildSkills(['MANUAL'], { QC: 0.80, SNLS: 0.78 }) },
  { id: 'kti-op-02', name: 'Tharushi (Bra-Op-02)', skills: buildSkills(['OVERLOCK'], { FLATLOCK: 0.82, ZIGZAG: 0.80, MANUAL: 0.85 }) },
  { id: 'kti-op-03', name: 'Ishara (Bra-Op-03)', skills: buildSkills(['OVERLOCK'], { FLATLOCK: 0.80, MANUAL: 0.85 }) },
  { id: 'kti-op-04', name: 'Pavithra (Bra-Op-04)', skills: buildSkills(['ZIGZAG', 'MANUAL'], { OVERLOCK: 0.90, SNLS: 0.88, QC: 0.85 }) },
  { id: 'kti-op-05', name: 'Chathuri (Bra-Op-05)', skills: buildSkills(['ZIGZAG'], { OVERLOCK: 0.82, FLATLOCK: 0.78, MANUAL: 0.85 }) },
  { id: 'kti-op-06', name: 'Madhavi (Bra-Op-06)', skills: buildSkills(['SNLS'], { BARTACK: 0.84, ZIGZAG: 0.78, MANUAL: 0.85 }) },
  { id: 'kti-op-07', name: 'Lakshika (Bra-Op-07)', skills: buildSkills(['SNLS'], { BARTACK: 0.85, MANUAL: 0.85 }) },
  { id: 'kti-op-08', name: 'Nadeesha (Bra-Op-08)', skills: buildSkills(['ZIGZAG'], { OVERLOCK: 0.82, FLATLOCK: 0.80, MANUAL: 0.85 }) },
  { id: 'kti-op-09', name: 'Rashmi (Bra-Op-09)', skills: buildSkills(['ZIGZAG'], { OVERLOCK: 0.90, FLATLOCK: 0.86, SNLS: 0.85, MANUAL: 0.88 }) },
  { id: 'kti-op-10', name: 'Gayani (Bra-Op-10)', skills: buildSkills(['OVERLOCK'], { FLATLOCK: 0.82, ZIGZAG: 0.80, MANUAL: 0.85 }) },
  { id: 'kti-op-11', name: 'Upeksha (Bra-Op-11)', skills: buildSkills(['ZIGZAG'], { OVERLOCK: 0.80, MANUAL: 0.85 }) },
  { id: 'kti-op-12', name: 'Sachini (Bra-Op-12)', skills: buildSkills(['ZIGZAG'], { OVERLOCK: 0.84, FLATLOCK: 0.80, MANUAL: 0.85 }) },
  { id: 'kti-op-13', name: 'Anusha (Bra-Op-13)', skills: buildSkills(['BARTACK', 'MANUAL'], { SNLS: 0.90, ZIGZAG: 0.88, OVERLOCK: 0.85 }) },
  { id: 'kti-op-14', name: 'Malki (Bra-Op-14)', skills: buildSkills(['MANUAL'], { QC: 0.84 }) },
  { id: 'kti-op-15', name: 'Sewwandi (Bra-Op-15)', skills: buildSkills(['QC'], { MANUAL: 0.88, SNLS: 0.78 }) },
  { id: 'kti-op-16', name: 'Hiruni (Bra-Op-16)', skills: buildSkills(['MANUAL'], { QC: 0.85 }) },
];

// 16 operators covering 14 operations across 21 workplaces using parallel + Couple O:P shares
const KTI_ASSIGNMENTS: Assignment[] = [
  // kti-op-01 couples Op 1 (Mark cup 0.200) + Op 7 (Mark cup bottom 0.150)
  { operatorId: 'kti-op-01', operationId: 'kti-01', machineId: 'kti-M-TB-01', share: 0.55 },
  { operatorId: 'kti-op-01', operationId: 'kti-07', machineId: 'kti-M-TB-02', share: 0.45 },
  // Op 2 (OL1N 0.899): 2 full operators
  { operatorId: 'kti-op-02', operationId: 'kti-02', machineId: 'kti-M-OL-01' },
  { operatorId: 'kti-op-03', operationId: 'kti-02', machineId: 'kti-M-OL-02' },
  // kti-op-04 floater couples Op 3 (ZZAG 0.488, 15%) + Op 5 (ZZAG 0.908, 15%) + Op 14 (Packing 0.683, 70%)
  { operatorId: 'kti-op-04', operationId: 'kti-03', machineId: 'kti-M-ZZ-02', share: 0.15 },
  { operatorId: 'kti-op-04', operationId: 'kti-05', machineId: 'kti-M-ZZ-05', share: 0.15 },
  { operatorId: 'kti-op-04', operationId: 'kti-14', machineId: 'kti-M-TB-06', share: 0.70 },
  // Op 3 (ZZAG 0.488): 1 full + 0.15 shared
  { operatorId: 'kti-op-05', operationId: 'kti-03', machineId: 'kti-M-ZZ-01' },
  // Op 4 (SNLS 0.652) + Op 8 (Tack label SNLS 0.157): 1 full + kti-op-07 coupled 60%/40%
  { operatorId: 'kti-op-06', operationId: 'kti-04', machineId: 'kti-M-SN-01' },
  { operatorId: 'kti-op-07', operationId: 'kti-04', machineId: 'kti-M-SN-02', share: 0.6 },
  { operatorId: 'kti-op-07', operationId: 'kti-08', machineId: 'kti-M-SN-03', share: 0.4 },
  // Op 5 (ZZAG 0.908): 2 full + 0.15 shared
  { operatorId: 'kti-op-08', operationId: 'kti-05', machineId: 'kti-M-ZZ-03' },
  { operatorId: 'kti-op-09', operationId: 'kti-05', machineId: 'kti-M-ZZ-04' },
  // Op 6 (OL2N 0.450): 1 full
  { operatorId: 'kti-op-10', operationId: 'kti-06', machineId: 'kti-M-OL-04' },
  // Op 9 (ZZAG 0.878): 2 full operators
  { operatorId: 'kti-op-11', operationId: 'kti-09', machineId: 'kti-M-ZZ-06' },
  { operatorId: 'kti-op-12', operationId: 'kti-09', machineId: 'kti-M-ZZ-07' },
  // kti-op-13 couples Op 10 (BTMC 0.347, 75%) + Op 14 (Packing 0.683, 25%)
  { operatorId: 'kti-op-13', operationId: 'kti-10', machineId: 'kti-M-BT-01', share: 0.75 },
  { operatorId: 'kti-op-13', operationId: 'kti-14', machineId: 'kti-M-TB-07', share: 0.25 },
  // Op 11 (Final trimming 0.450): 1 full
  { operatorId: 'kti-op-14', operationId: 'kti-11', machineId: 'kti-M-TB-03' },
  // Op 12 (Final checking 0.451): 1 full
  { operatorId: 'kti-op-15', operationId: 'kti-12', machineId: 'kti-M-QC-01' },
  // kti-op-16 couples Op 13 (Insert loop 0.223, 48%) + Op 14 (Packing 0.683, 52%)
  { operatorId: 'kti-op-16', operationId: 'kti-13', machineId: 'kti-M-TB-04', share: 0.48 },
  { operatorId: 'kti-op-16', operationId: 'kti-14', machineId: 'kti-M-TB-05', share: 0.52 },
];

export const LINE_GSD_BRA: ProductionLine = {
  id: 'line-gsd-bra',
  name: 'GSD-BRA-01 — Classic Cup Bra (14 Ops · 16 Mo)',
  style: GSD_BRA_KTI_STYLE,
  operators: KTI_OPERATORS,
  machines: KTI_MACHINES,
  assignments: KTI_ASSIGNMENTS,
  wipCap: 20,
  shiftMinutes: 480,
  dataSource: 'real',
};

// ============================================================================
// 2. GSD Style GSD-BRIEF-01 — Seamless Brief (11 Operations · Total SMV 3.002 · 8 Mo · 9 W/P)
// 8 Operators running 11 Operations via Couple O:P! Target @ 100% = 160 pcs/h (Mo 7=140, Mo 6=120)
// ============================================================================

export const GSD_BRIEF_SN_STYLE: StyleDAG = {
  styleId: 'gsd-brief-01',
  name: 'GSD-BRIEF-01 — Seamless Brief (GSD · 8 Mo → 11 Ops)',
  operations: [
    {
      id: 'sn-01',
      seqNo: 1,
      desNo: '50',
      name: 'Close bottom',
      smvMin: 0.218,
      machineType: 'OVERLOCK',
      machineCode: '2NOL',
      spcm: '7',
      bight: '5.0',
      predecessors: [],
    },
    {
      id: 'sn-02',
      seqNo: 2,
      desNo: '60',
      name: 'Tack gusset',
      smvMin: 0.227,
      machineType: 'FLATLOCK',
      machineCode: 'NLAT',
      spcm: '6',
      attachment: 'STANDARD PRESSER FOOT',
      predecessors: ['sn-01'],
    },
    {
      id: 'sn-03',
      seqNo: 3,
      desNo: '70 80',
      name: 'Attach leg elastic + dechain',
      smvMin: 0.46,
      machineType: 'FLATLOCK',
      machineCode: 'DNFC',
      spcm: '6',
      bight: '3.2',
      attachment: 'ELASTIC ATTACH FOOT',
      predecessors: ['sn-02'],
    },
    {
      id: 'sn-04',
      seqNo: 4,
      desNo: '100',
      name: 'Close right side',
      smvMin: 0.18,
      machineType: 'OVERLOCK',
      machineCode: '2NOL',
      spcm: '6',
      bight: '5.0',
      attachment: 'STANDARD PRESSER FOOT',
      predecessors: ['sn-03'],
    },
    {
      id: 'sn-05',
      seqNo: 5,
      desNo: '110 120',
      name: 'Attach waist elastic + dechain',
      smvMin: 0.369,
      machineType: 'FLATLOCK',
      machineCode: 'DNFC',
      spcm: '6',
      bight: '3.2',
      attachment: 'ELASTIC ATTACH FOOT',
      predecessors: ['sn-04'],
    },
    {
      id: 'sn-06',
      seqNo: 6,
      desNo: '140',
      name: 'Close left side with insert label',
      smvMin: 0.25,
      machineType: 'OVERLOCK',
      machineCode: '2NOL',
      spcm: '6',
      bight: '5.0',
      attachment: 'STANDARD PRESSER FOOT',
      predecessors: ['sn-05'],
    },
    {
      id: 'sn-07',
      seqNo: 7,
      desNo: '150',
      name: 'Block overlock exceeding (x3)',
      smvMin: 0.273,
      machineType: 'BARTACK',
      machineCode: 'BTMC',
      attachment: 'VERTICAL FOOT',
      predecessors: ['sn-06'],
    },
    {
      id: 'sn-08',
      seqNo: 8,
      desNo: '160',
      name: 'Final trimming',
      smvMin: 0.293,
      machineType: 'MANUAL',
      machineCode: 'MANU',
      predecessors: ['sn-07'],
    },
    {
      id: 'sn-09',
      seqNo: 9,
      desNo: '160',
      name: 'Final checking',
      smvMin: 0.421,
      machineType: 'QC',
      machineCode: 'MANU',
      attachment: 'MEASURE TAPE / AQL GAUGE',
      predecessors: ['sn-08'],
    },
    {
      id: 'sn-10',
      seqNo: 10,
      desNo: '160',
      name: 'Hang tagging',
      smvMin: 0.089,
      machineType: 'MANUAL',
      machineCode: 'MANU',
      attachment: 'TAGGING GUN',
      predecessors: ['sn-09'],
    },
    {
      id: 'sn-11',
      seqNo: 11,
      desNo: '170',
      name: 'Final packing',
      smvMin: 0.222,
      machineType: 'MANUAL',
      machineCode: 'MANU',
      attachment: 'POLYBAG / FOLDING BOARD',
      predecessors: ['sn-10'],
    },
  ],
};

const SN_MACHINES: Machine[] = [
  { id: 'sn-M-OL-01', type: 'OVERLOCK', machineCode: '2NOL' },
  { id: 'sn-M-OL-02', type: 'OVERLOCK', machineCode: '2NOL' },
  { id: 'sn-M-OL-03', type: 'OVERLOCK', machineCode: '2NOL' },
  { id: 'sn-M-OL-04', type: 'OVERLOCK', machineCode: '2NOL' },
  { id: 'sn-M-FL-01', type: 'FLATLOCK', machineCode: 'NLAT' },
  { id: 'sn-M-FL-02', type: 'FLATLOCK', machineCode: 'DNFC' },
  { id: 'sn-M-FL-03', type: 'FLATLOCK', machineCode: 'DNFC' },
  { id: 'sn-M-FL-04', type: 'FLATLOCK', machineCode: 'DNFC' },
  { id: 'sn-M-FL-05', type: 'FLATLOCK', machineCode: 'DNFC' },
  { id: 'sn-M-BT-01', type: 'BARTACK', machineCode: 'BTMC' },
  { id: 'sn-M-BT-02', type: 'BARTACK', machineCode: 'BTMC' },
  { id: 'sn-M-TB-01', type: 'MANUAL', machineCode: 'MANU' },
  { id: 'sn-M-TB-02', type: 'MANUAL', machineCode: 'MANU' },
  { id: 'sn-M-TB-03', type: 'MANUAL', machineCode: 'MANU' },
  { id: 'sn-M-TB-04', type: 'MANUAL', machineCode: 'MANU' },
  { id: 'sn-M-TB-05', type: 'MANUAL', machineCode: 'MANU' },
  { id: 'sn-M-QC-01', type: 'QC', machineCode: 'MANU' },
  { id: 'sn-M-QC-02', type: 'QC', machineCode: 'MANU' },
];

const SN_OPERATORS: Operator[] = [
  { id: 'sn-op-01', name: 'Chamari (Brief-Op-01)', skills: buildSkills(['OVERLOCK'], { FLATLOCK: 0.86, MANUAL: 0.86 }) },
  { id: 'sn-op-02', name: 'Kaveesha (Brief-Op-02)', skills: buildSkills(['FLATLOCK'], { OVERLOCK: 0.88, ZIGZAG: 0.85, SNLS: 0.85, MANUAL: 0.88 }) },
  { id: 'sn-op-03', name: 'Dinithi (Brief-Op-03)', skills: buildSkills(['FLATLOCK'], { OVERLOCK: 0.84, ZIGZAG: 0.80, MANUAL: 0.88 }) },
  { id: 'sn-op-04', name: 'Oshadi (Brief-Op-04)', skills: buildSkills(['FLATLOCK'], { OVERLOCK: 0.82, MANUAL: 0.85 }) },
  { id: 'sn-op-05', name: 'Amaya (Brief-Op-05)', skills: buildSkills(['OVERLOCK', 'MANUAL'], { FLATLOCK: 0.88, QC: 0.88, BARTACK: 0.82 }) },
  { id: 'sn-op-06', name: 'Hasini (Brief-Op-06)', skills: buildSkills(['BARTACK', 'MANUAL'], { SNLS: 0.86, QC: 0.88, FLATLOCK: 0.84 }) },
  { id: 'sn-op-07', name: 'Praveena (Brief-Op-07)', skills: buildSkills(['MANUAL'], { QC: 0.95, FLATLOCK: 0.84, OVERLOCK: 0.80 }) },
  { id: 'sn-op-08', name: 'Imesha (Brief-Op-08)', skills: buildSkills(['QC'], { MANUAL: 0.88, OVERLOCK: 0.78 }) },
];

// 8 operators running 11 operations cleanly via Couple O:P!
const SN_ASSIGNMENTS: Assignment[] = [
  // sn-op-01 couples Op 1 (Close bottom 0.218) + Op 4 (Close right side 0.180)
  { operatorId: 'sn-op-01', operationId: 'sn-01', machineId: 'sn-M-OL-01', share: 0.55 },
  { operatorId: 'sn-op-01', operationId: 'sn-04', machineId: 'sn-M-OL-02', share: 0.45 },
  // sn-op-02 couples Op 2 (Tack gusset 0.227) + Op 3 (Attach leg elastic 0.460)
  { operatorId: 'sn-op-02', operationId: 'sn-02', machineId: 'sn-M-FL-01', share: 0.6 },
  { operatorId: 'sn-op-02', operationId: 'sn-03', machineId: 'sn-M-FL-02', share: 0.4 },
  // sn-op-03 full on Op 3 (2nd DNFC workplace)
  { operatorId: 'sn-op-03', operationId: 'sn-03', machineId: 'sn-M-FL-03' },
  // sn-op-04 full on Op 5 (Attach waist elastic 0.369)
  { operatorId: 'sn-op-04', operationId: 'sn-05', machineId: 'sn-M-FL-04' },
  // sn-op-05 couples Op 6 (Close left side 0.250) + Op 10 (Hang tagging 0.089)
  { operatorId: 'sn-op-05', operationId: 'sn-06', machineId: 'sn-M-OL-03', share: 0.7 },
  { operatorId: 'sn-op-05', operationId: 'sn-10', machineId: 'sn-M-TB-01', share: 0.3 },
  // sn-op-06 couples Op 7 (BTMC 0.273) + Op 11 (Final packing 0.222)
  { operatorId: 'sn-op-06', operationId: 'sn-07', machineId: 'sn-M-BT-01', share: 0.7 },
  { operatorId: 'sn-op-06', operationId: 'sn-11', machineId: 'sn-M-TB-02', share: 0.3 },
  // sn-op-07 couples Op 8 (Final trimming 0.293) + Op 11 (Final packing 0.222)
  { operatorId: 'sn-op-07', operationId: 'sn-08', machineId: 'sn-M-TB-03', share: 0.7 },
  { operatorId: 'sn-op-07', operationId: 'sn-11', machineId: 'sn-M-TB-04', share: 0.3 },
  // sn-op-08 full on Op 9 (Final checking 0.421)
  { operatorId: 'sn-op-08', operationId: 'sn-09', machineId: 'sn-M-QC-01' },
];

export const LINE_GSD_BRIEF: ProductionLine = {
  id: 'line-gsd-brief',
  name: 'GSD-BRIEF-01 — Seamless Brief (11 Ops · 8 Mo)',
  style: GSD_BRIEF_SN_STYLE,
  operators: SN_OPERATORS,
  machines: SN_MACHINES,
  assignments: SN_ASSIGNMENTS,
  wipCap: 25,
  shiftMinutes: 480,
  dataSource: 'real',
};

// ============================================================================
// 3. GSD Style GSD-BODY-01 — Snap-Hook Bodysuit Bra (16 Operations · Total SMV 8.691 · 16 Mo · 21 W/P)
// Shows 3 parallel operators on Side Seam (SMV 1.300) + Coupled small ops! Target @ 100% = 110 pcs/h
// ============================================================================

export const GSD_BODY_BO_STYLE: StyleDAG = {
  styleId: 'gsd-body-01',
  name: 'GSD-BODY-01 — Snap-Hook Bodysuit Bra (GSD)',
  operations: [
    {
      id: 'bo-01',
      seqNo: 1,
      desNo: '50',
      name: 'Close sleeve hem',
      smvMin: 0.552,
      machineType: 'FLATLOCK',
      machineCode: 'FLFB',
      spcm: '6',
      bight: '3.2',
      attachment: 'SWING HEM GUIDE',
      predecessors: [],
    },
    {
      id: 'bo-02',
      seqNo: 2,
      desNo: '60',
      name: 'Join right shoulder',
      smvMin: 0.321,
      machineType: 'OVERLOCK',
      machineCode: 'OL2N',
      spcm: '6',
      bight: '5.0',
      predecessors: ['bo-01'],
    },
    {
      id: 'bo-03',
      seqNo: 3,
      desNo: '70 80',
      name: 'Attach neckline piping + dechain',
      smvMin: 0.586,
      machineType: 'ZIGZAG',
      machineCode: 'ZZAG',
      spcm: '8',
      bight: '3.0',
      attachment: 'P4-E28-U7-5M FOLDER',
      stitchNote: '3ST ZZAG',
      predecessors: ['bo-02'],
    },
    {
      id: 'bo-04',
      seqNo: 4,
      desNo: '90',
      name: 'Tack side left shoulder',
      smvMin: 0.2,
      machineType: 'SNLS',
      machineCode: 'SNLS',
      spcm: '6',
      attachment: '3P INSETOR FOOT',
      predecessors: ['bo-03'],
    },
    {
      id: 'bo-05',
      seqNo: 5,
      desNo: '100',
      name: 'Close side left shoulder',
      smvMin: 0.3,
      machineType: 'OVERLOCK',
      machineCode: 'OL2N',
      spcm: '6',
      bight: '5.0',
      predecessors: ['bo-04'],
    },
    {
      id: 'bo-06',
      seqNo: 6,
      desNo: '110',
      name: 'Join the sleeve to body',
      smvMin: 0.8,
      machineType: 'OVERLOCK',
      machineCode: 'OL2N',
      spcm: '6',
      bight: '5.0',
      predecessors: ['bo-05'],
    },
    {
      id: 'bo-07',
      seqNo: 7,
      desNo: '130',
      name: 'Close side seam with label',
      smvMin: 1.3,
      machineType: 'OVERLOCK',
      machineCode: 'OL2N',
      spcm: '6',
      bight: '5.0',
      predecessors: ['bo-06'],
    },
    {
      id: 'bo-08',
      seqNo: 8,
      desNo: '140',
      name: 'Tack gusset - front',
      smvMin: 0.313,
      machineType: 'SNLS',
      machineCode: 'SNLS',
      spcm: '6',
      predecessors: ['bo-07'],
    },
    {
      id: 'bo-09',
      seqNo: 9,
      desNo: '160',
      name: 'Tack gusset - back',
      smvMin: 0.295,
      machineType: 'SNLS',
      machineCode: 'SNLS',
      spcm: '6',
      predecessors: ['bo-08'],
    },
    {
      id: 'bo-10',
      seqNo: 10,
      desNo: '170 180',
      name: 'Attach leg elastic + dechain',
      smvMin: 0.724,
      machineType: 'ZIGZAG',
      machineCode: 'ZZAG',
      spcm: '8',
      bight: '3.0',
      attachment: 'E18-U9-SL+DIVISER',
      stitchNote: '3ST ZZAG',
      predecessors: ['bo-09'],
    },
    {
      id: 'bo-11',
      seqNo: 11,
      desNo: '200',
      name: 'Mark & join snap hook to bottom',
      smvMin: 1.068,
      machineType: 'SNLS',
      machineCode: 'SNLS',
      spcm: '6',
      attachment: 'SNAP HOOK CLAMP FOOT',
      predecessors: ['bo-10'],
    },
    {
      id: 'bo-12',
      seqNo: 12,
      desNo: '210 220',
      name: 'Block sleeve hem + neckline',
      smvMin: 0.333,
      machineType: 'BARTACK',
      machineCode: 'BTMC',
      attachment: 'WITH 3D PLATE',
      predecessors: ['bo-11'],
    },
    {
      id: 'bo-13',
      seqNo: 13,
      desNo: '230',
      name: 'Mark & tack label',
      smvMin: 0.233,
      machineType: 'BARTACK',
      machineCode: 'BTMC',
      attachment: 'VERTICAL FOOT',
      predecessors: ['bo-12'],
    },
    {
      id: 'bo-14',
      seqNo: 14,
      desNo: '240',
      name: 'Final trimming with turn',
      smvMin: 0.5,
      machineType: 'MANUAL',
      machineCode: 'TABLE',
      predecessors: ['bo-13'],
    },
    {
      id: 'bo-15',
      seqNo: 15,
      desNo: '240',
      name: 'Final checking',
      smvMin: 0.666,
      machineType: 'QC',
      machineCode: 'MANU',
      attachment: 'MEASURE TAPE / AQL GAUGE',
      predecessors: ['bo-14'],
    },
    {
      id: 'bo-16',
      seqNo: 16,
      desNo: '250',
      name: 'Final packing',
      smvMin: 0.5,
      machineType: 'MANUAL',
      machineCode: 'MANU',
      attachment: 'POLYBAG / FOLDING BOARD',
      predecessors: ['bo-15'],
    },
  ],
};

const BO_MACHINES: Machine[] = [
  { id: 'bo-M-FL-01', type: 'FLATLOCK', machineCode: 'FLFB' },
  { id: 'bo-M-FL-02', type: 'FLATLOCK', machineCode: 'FLFB' },
  { id: 'bo-M-OL-01', type: 'OVERLOCK', machineCode: 'OL2N' },
  { id: 'bo-M-OL-02', type: 'OVERLOCK', machineCode: 'OL2N' },
  { id: 'bo-M-OL-03', type: 'OVERLOCK', machineCode: 'OL2N' },
  { id: 'bo-M-OL-04', type: 'OVERLOCK', machineCode: 'OL2N' },
  { id: 'bo-M-OL-05', type: 'OVERLOCK', machineCode: 'OL2N' },
  { id: 'bo-M-OL-06', type: 'OVERLOCK', machineCode: 'OL2N' },
  { id: 'bo-M-OL-07', type: 'OVERLOCK', machineCode: 'OL2N' },
  { id: 'bo-M-OL-08', type: 'OVERLOCK', machineCode: 'OL2N' },
  { id: 'bo-M-ZZ-01', type: 'ZIGZAG', machineCode: 'ZZAG' },
  { id: 'bo-M-ZZ-02', type: 'ZIGZAG', machineCode: 'ZZAG' },
  { id: 'bo-M-ZZ-03', type: 'ZIGZAG', machineCode: 'ZZAG' },
  { id: 'bo-M-ZZ-04', type: 'ZIGZAG', machineCode: 'ZZAG' },
  { id: 'bo-M-SN-01', type: 'SNLS', machineCode: 'SNLS' },
  { id: 'bo-M-SN-02', type: 'SNLS', machineCode: 'SNLS' },
  { id: 'bo-M-SN-03', type: 'SNLS', machineCode: 'SNLS' },
  { id: 'bo-M-SN-04', type: 'SNLS', machineCode: 'SNLS' },
  { id: 'bo-M-SN-05', type: 'SNLS', machineCode: 'SNLS' },
  { id: 'bo-M-SN-06', type: 'SNLS', machineCode: 'SNLS' },
  { id: 'bo-M-BT-01', type: 'BARTACK', machineCode: 'BTMC' },
  { id: 'bo-M-BT-02', type: 'BARTACK', machineCode: 'BTMC' },
  { id: 'bo-M-TB-01', type: 'MANUAL', machineCode: 'TABLE' },
  { id: 'bo-M-TB-02', type: 'MANUAL', machineCode: 'MANU' },
  { id: 'bo-M-TB-03', type: 'MANUAL', machineCode: 'MANU' },
  { id: 'bo-M-QC-01', type: 'QC', machineCode: 'MANU' },
  { id: 'bo-M-QC-02', type: 'QC', machineCode: 'MANU' },
];

const BO_OPERATORS: Operator[] = [
  { id: 'bo-op-01', name: 'Nimali (Body-Op-01)', skills: buildSkills(['FLATLOCK'], { OVERLOCK: 0.82, MANUAL: 0.85 }) },
  { id: 'bo-op-02', name: 'Sanduni (Body-Op-02)', skills: buildSkills(['OVERLOCK'], { FLATLOCK: 0.85, ZIGZAG: 0.80, MANUAL: 0.85 }) },
  { id: 'bo-op-03', name: 'Kumari (Body-Op-03)', skills: buildSkills(['ZIGZAG'], { OVERLOCK: 0.82, FLATLOCK: 0.80, MANUAL: 0.85 }) },
  { id: 'bo-op-04', name: 'Shanika (Body-Op-04)', skills: buildSkills(['ZIGZAG', 'SNLS'], { FLATLOCK: 0.88, OVERLOCK: 0.86, BARTACK: 0.84 }) },
  { id: 'bo-op-05', name: 'Malsha (Body-Op-05)', skills: buildSkills(['OVERLOCK'], { FLATLOCK: 0.84, MANUAL: 0.85 }) },
  { id: 'bo-op-06', name: 'Ruwani (Body-Op-06)', skills: buildSkills(['OVERLOCK'], { FLATLOCK: 0.88, ZIGZAG: 0.85, SNLS: 0.82, MANUAL: 0.85 }) },
  { id: 'bo-op-07', name: 'Thilini (Body-Op-07)', skills: buildSkills(['OVERLOCK'], { FLATLOCK: 0.84, ZIGZAG: 0.80, MANUAL: 0.85 }) },
  { id: 'bo-op-08', name: 'Buddhika (Body-Op-08)', skills: buildSkills(['OVERLOCK'], { FLATLOCK: 0.85, MANUAL: 0.85 }) },
  { id: 'bo-op-09', name: 'Menaka (Body-Op-09)', skills: buildSkills(['SNLS'], { BARTACK: 0.85, MANUAL: 0.85 }) },
  { id: 'bo-op-10', name: 'Subhashini (Body-Op-10)', skills: buildSkills(['ZIGZAG'], { OVERLOCK: 0.82, FLATLOCK: 0.80, MANUAL: 0.85 }) },
  { id: 'bo-op-11', name: 'Deepika (Body-Op-11)', skills: buildSkills(['SNLS'], { BARTACK: 0.84, MANUAL: 0.85 }) },
  { id: 'bo-op-12', name: 'Irosha (Body-Op-12)', skills: buildSkills(['SNLS'], { BARTACK: 0.82, ZIGZAG: 0.78, MANUAL: 0.85 }) },
  { id: 'bo-op-13', name: 'Samanthi (Body-Op-13)', skills: buildSkills(['BARTACK'], { SNLS: 0.86, MANUAL: 0.85 }) },
  { id: 'bo-op-14', name: 'Wasana (Body-Op-14)', skills: buildSkills(['MANUAL'], { QC: 0.84 }) },
  { id: 'bo-op-15', name: 'Dilhani (Body-Op-15)', skills: buildSkills(['QC'], { MANUAL: 0.88 }) },
  { id: 'bo-op-16', name: 'Piumi (Body-Op-16)', skills: buildSkills(['QC', 'MANUAL'], { FLATLOCK: 0.78 }) },
];

const BO_ASSIGNMENTS: Assignment[] = [
  // Op 1 (FLFB 0.552): 1 full
  { operatorId: 'bo-op-01', operationId: 'bo-01', machineId: 'bo-M-FL-01' },
  // bo-op-02 couples Op 2 (Join right shoulder 0.321, 52%) + Op 5 (Close side left shoulder 0.300, 48%)
  { operatorId: 'bo-op-02', operationId: 'bo-02', machineId: 'bo-M-OL-01', share: 0.52 },
  { operatorId: 'bo-op-02', operationId: 'bo-05', machineId: 'bo-M-OL-02', share: 0.48 },
  // Op 3 (ZZAG 0.586): 1 full + 0.15 from bo-op-04
  { operatorId: 'bo-op-03', operationId: 'bo-03', machineId: 'bo-M-ZZ-01' },
  { operatorId: 'bo-op-04', operationId: 'bo-03', machineId: 'bo-M-ZZ-02', share: 0.2 },
  // bo-op-04 also covers Op 4 (Tack side left shoulder 0.200, 40%) + Op 10 (Leg elastic ZZAG 0.724, 40%)
  { operatorId: 'bo-op-04', operationId: 'bo-04', machineId: 'bo-M-SN-01', share: 0.4 },
  { operatorId: 'bo-op-04', operationId: 'bo-10', machineId: 'bo-M-ZZ-04', share: 0.4 },
  // Op 6 (Join sleeve 0.800): 1 full + 0.50 from bo-op-06
  { operatorId: 'bo-op-05', operationId: 'bo-06', machineId: 'bo-M-OL-03' },
  { operatorId: 'bo-op-06', operationId: 'bo-06', machineId: 'bo-M-OL-04', share: 0.5 },
  // Op 7 (Close side seam 1.300): 2 full + 0.50 from bo-op-06 = 2.5 effective stations across 3 OL2N workplaces!
  { operatorId: 'bo-op-06', operationId: 'bo-07', machineId: 'bo-M-OL-05', share: 0.5 },
  { operatorId: 'bo-op-07', operationId: 'bo-07', machineId: 'bo-M-OL-06' },
  { operatorId: 'bo-op-08', operationId: 'bo-07', machineId: 'bo-M-OL-07' },
  // bo-op-09 couples Op 8 (Tack gusset front 0.313, 52%) + Op 9 (Tack gusset back 0.295, 48%)
  { operatorId: 'bo-op-09', operationId: 'bo-08', machineId: 'bo-M-SN-02', share: 0.52 },
  { operatorId: 'bo-op-09', operationId: 'bo-09', machineId: 'bo-M-SN-03', share: 0.48 },
  // Op 10 (ZZAG 0.724): 1 full (+ 0.40 above = 1.40)
  { operatorId: 'bo-op-10', operationId: 'bo-10', machineId: 'bo-M-ZZ-03' },
  // Op 11 (Snap hook SNLS 1.068): 2 full operators!
  { operatorId: 'bo-op-11', operationId: 'bo-11', machineId: 'bo-M-SN-04' },
  { operatorId: 'bo-op-12', operationId: 'bo-11', machineId: 'bo-M-SN-05' },
  // bo-op-13 couples Op 12 (BTMC 0.333, 59%) + Op 13 (BTMC 0.233, 41%) ON THE SAME BTMC MACHINE!
  { operatorId: 'bo-op-13', operationId: 'bo-12', machineId: 'bo-M-BT-01', share: 0.59 },
  { operatorId: 'bo-op-13', operationId: 'bo-13', machineId: 'bo-M-BT-01', share: 0.41 },
  // Op 14 (Trimming 0.500): 1 full
  { operatorId: 'bo-op-14', operationId: 'bo-14', machineId: 'bo-M-TB-01' },
  // Op 15 (Checking 0.666): 1 full + 0.25 from bo-op-16
  { operatorId: 'bo-op-15', operationId: 'bo-15', machineId: 'bo-M-QC-01' },
  { operatorId: 'bo-op-16', operationId: 'bo-15', machineId: 'bo-M-QC-02', share: 0.2 },
  // Op 16 (Packing 0.500): 0.80 from bo-op-16
  { operatorId: 'bo-op-16', operationId: 'bo-16', machineId: 'bo-M-TB-02', share: 0.8 },
];

export const LINE_GSD_BODY: ProductionLine = {
  id: 'line-gsd-body',
  name: 'GSD-BODY-01 — Snap-Hook Bra/Body (16 Ops · 16 Mo)',
  style: GSD_BODY_BO_STYLE,
  operators: BO_OPERATORS,
  machines: BO_MACHINES,
  assignments: BO_ASSIGNMENTS,
  wipCap: 20,
  shiftMinutes: 480,
  dataSource: 'real',
};

/** Default demo shocks per GSD line for 1-click floor disruption testing. */
export const GSD_DEMO_SHOCKS_BY_LINE: Record<string, ShockEvent[]> = {
  'line-gsd-bra': [
    { type: 'MACHINE_DOWN', machineId: 'kti-M-OL-04' },
    { type: 'ABSENT', operatorId: 'kti-op-11' },
    { type: 'ABSENT', operatorId: 'kti-op-14' },
  ],
  'line-gsd-brief': [
    { type: 'MACHINE_DOWN', machineId: 'sn-M-FL-04' },
    { type: 'ABSENT', operatorId: 'sn-op-08' },
  ],
  'line-gsd-body': [
    { type: 'MACHINE_DOWN', machineId: 'bo-M-OL-06' },
    { type: 'ABSENT', operatorId: 'bo-op-01' },
  ],
};

/** Matching realistic Export PO targets per GSD line (3 working days = 24h cutoff). */
export function createLineDemoPo(
  lineId: string,
  cutoffDate: string
): ProductionOrder | null {
  if (lineId === 'line-gsd-bra') {
    return {
      id: 'PO-BRA-01',
      styleId: 'gsd-bra-01',
      lineId,
      quantity: 2600,
      completedQty: 800,
      cutoffDate,
    };
  }
  if (lineId === 'line-gsd-brief') {
    return {
      id: 'PO-BRIEF-01',
      styleId: 'gsd-brief-01',
      lineId,
      quantity: 2800,
      completedQty: 800,
      cutoffDate,
    };
  }
  if (lineId === 'line-gsd-body') {
    return {
      id: 'PO-BODY-01',
      styleId: 'gsd-body-01',
      lineId,
      quantity: 2200,
      completedQty: 600,
      cutoffDate,
    };
  }
  return null;
}
