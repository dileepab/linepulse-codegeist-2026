import {
  DomainError,
  type Assignment,
  type Machine,
  type MachineType,
  type Operation,
  type Operator,
  type ProductionLine,
  type StyleDAG,
} from './types';
import { validateLine } from './validation';

export interface CustomOperationInput {
  seqNo?: number;
  desNo?: string;
  name: string;
  spcm?: string;
  machineCode: string;
  bight?: string;
  attachment?: string;
  stitchNote?: string;
  smvMin: number;
}

export interface SpareMachineRequest {
  machineCode: string;
  count: number;
}

export interface CustomGsdStyleInput {
  styleName: string;
  styleCode?: string;
  manpower: number;
  operations: CustomOperationInput[];
  spareMachines?: SpareMachineRequest[];
  wipCap?: number;
  shiftMinutes?: number;
}

const MACHINE_CODE_TO_TYPE: Record<string, MachineType> = {
  SNLS: 'SNLS',
  '1SNL': 'SNLS',
  '1N': 'SNLS',
  LOCKSTITCH: 'SNLS',
  DNLS: 'DNLS',
  '2SNL': 'DNLS',
  '2N': 'DNLS',
  OL1N: 'OVERLOCK',
  OL2N: 'OVERLOCK',
  '2NOL': 'OVERLOCK',
  '3NOL': 'OVERLOCK',
  '4NOL': 'OVERLOCK',
  '5NOL': 'OVERLOCK',
  OL: 'OVERLOCK',
  OVERLOCK: 'OVERLOCK',
  FLFB: 'FLATLOCK',
  DNFC: 'FLATLOCK',
  NLAT: 'FLATLOCK',
  'F/L': 'FLATLOCK',
  FL: 'FLATLOCK',
  FLATLOCK: 'FLATLOCK',
  COVERSTITCH: 'FLATLOCK',
  ZZAG: 'ZIGZAG',
  ZZ: 'ZIGZAG',
  ZIGZAG: 'ZIGZAG',
  BTMC: 'BARTACK',
  BT: 'BARTACK',
  BARTACK: 'BARTACK',
  QC: 'QC',
  INSP: 'QC',
  CHECK: 'QC',
  INSPECTION: 'QC',
  TABLE: 'MANUAL',
  MANU: 'MANUAL',
  MANUAL: 'MANUAL',
  PACK: 'MANUAL',
  TRIM: 'MANUAL',
  PRESS: 'MANUAL',
  IRON: 'MANUAL',
};

const MACHINE_TYPE_TAG: Record<MachineType, string> = {
  SNLS: 'SN',
  DNLS: 'DN',
  OVERLOCK: 'OL',
  FLATLOCK: 'FL',
  ZIGZAG: 'ZZ',
  BARTACK: 'BT',
  QC: 'QC',
  MANUAL: 'TB',
};

/** Maps a factory machine code (e.g. OL2N, FLFB, 1SNL, BTMC, ZZAG, MANU) to its domain MachineType. */
export function mapMachineCodeToType(rawCode: string): {
  machineType: MachineType;
  machineCode: string;
} {
  const clean = (rawCode ?? '').trim().toUpperCase();
  if (!clean) {
    return { machineType: 'SNLS', machineCode: 'SNLS' };
  }
  if (MACHINE_CODE_TO_TYPE[clean]) {
    return { machineType: MACHINE_CODE_TO_TYPE[clean], machineCode: clean };
  }
  if (clean.includes('OL')) return { machineType: 'OVERLOCK', machineCode: clean };
  if (clean.includes('FL') || clean.includes('DNFC') || clean.includes('LAT')) {
    return { machineType: 'FLATLOCK', machineCode: clean };
  }
  if (clean.includes('ZZ')) return { machineType: 'ZIGZAG', machineCode: clean };
  if (clean.includes('BT')) return { machineType: 'BARTACK', machineCode: clean };
  if (clean.includes('DN')) return { machineType: 'DNLS', machineCode: clean };
  if (clean.includes('QC') || clean.includes('INSP')) return { machineType: 'QC', machineCode: clean };
  if (clean.includes('MAN') || clean.includes('TAB') || clean.includes('PACK')) {
    return { machineType: 'MANUAL', machineCode: clean };
  }
  return { machineType: 'SNLS', machineCode: clean };
}

export interface GsdPasteParseResult {
  operations: CustomOperationInput[];
  /** 1-based line numbers of data rows that could not be read as an operation (blank lines, `#` comments, headers and TOTAL rows are not counted). */
  skippedLines: number[];
}

/** Reads an SMV cell, accepting a comma decimal ("0,24" → 0.24). Returns NaN unless it is a positive number. */
function parseSmvCell(raw: string): number {
  const clean = (raw ?? '').trim();
  const smv = Number(/^\d*,\d+$/.test(clean) ? clean.replace(',', '.') : clean);
  return clean && Number.isFinite(smv) && smv > 0 ? smv : Number.NaN;
}

/** Splits one pasted row without trimming the line first, so a blank leading SQ cell keeps its column. */
function splitPasteRow(line: string): string[] {
  const delim = line.includes('\t') ? '\t' : line.includes('|') ? '|' : ',';
  return line.split(delim).map((c) => c.trim().replace(/^["']|["']$/g, ''));
}

/** Column-title and TOTAL / SUB TOTAL / GRAND TOTAL rows: ignored, not reported as skipped. */
function isHeaderOrTotalRow(cols: string[]): boolean {
  const first = cols.find((c) => c.length > 0) ?? '';
  if (/^(sq|(sub|grand)?[\s.-]*totals?)(?![a-z])/i.test(first)) {
    return true;
  }
  return cols.some((c) => /^smv(?![a-z])/i.test(c)) && !cols.some((c) => Number.isFinite(parseSmvCell(c)));
}

/**
 * Parses tab-separated (Excel copy-paste), CSV, or pipe-delimited GSD rows and reports the rows it skipped:
 * supports 8+ full GSD columns (`SQ, DES_NO, Operation, SPCM, M/C, Bight, Attachment, SMV[, Remarks]`),
 * 5 columns (`SQ, Operation, M/C, SMV, Attachment`),
 * 4 columns (`SQ, Operation, M/C, SMV`), and 3 columns (`Operation, M/C, SMV`).
 * A full-GSD-shaped row whose SMV (column 8) is blank, zero or not a number is skipped, never re-read as a 4-column row.
 * In a full GSD sheet, a row of 5–7 cells (trailing blanks dropped by the source) is read as a full row with the
 * missing cells blank, so a row with no SMV is skipped rather than re-read as `SQ, Operation, M/C, SMV`.
 */
export function parseGsdPasteRows(rawText: string): GsdPasteParseResult {
  const lines = (rawText ?? '').split(/\r?\n/);
  const isDataLine = (line: string) => {
    const t = line.trim();
    return t.length > 0 && !t.startsWith('#');
  };
  // A paste is a full GSD sheet when some row (header included) has 8+ columns with content past column 6;
  // narrower rows padded with empty cells keep their 3–6 column reading.
  const isFullGsdSheet = lines.some((line) => {
    if (!isDataLine(line)) return false;
    const cols = splitPasteRow(line);
    return cols.length >= 8 && cols.slice(6).some((c) => c.length > 0);
  });

  const parsed: CustomOperationInput[] = [];
  const skippedLines: number[] = [];
  for (const [lineIdx, line] of lines.entries()) {
    if (!isDataLine(line)) {
      continue;
    }
    const cols = splitPasteRow(line);
    if (isHeaderOrTotalRow(cols)) {
      continue;
    }
    if (cols.length < 3) {
      skippedLines.push(lineIdx + 1);
      continue;
    }

    let seqNo: number | undefined;
    let desNo: string | undefined;
    let name = '';
    let spcm: string | undefined;
    let machineCode = '';
    let bight: string | undefined;
    let attachment: string | undefined;
    let stitchNote: string | undefined;
    let smvRaw = '';

    // Full 8+ column GSD table: SQ, DES.NO, OPERATION, SPCM, M/C, BIGHT, ATTACHMENT(S), SMV[, CALC, ACT, CAP, REMARKS]
    // (a 5–7 cell row of such a sheet reads its missing cells as blank).
    if (isFullGsdSheet && cols.length >= 5) {
      if (/^\d+$/.test(cols[0]!)) seqNo = Number(cols[0]);
      desNo = cols[1] || undefined;
      name = cols[2] ?? '';
      spcm = cols[3] || undefined;
      machineCode = cols[4] ?? '';
      bight = cols[5] || undefined;
      attachment = cols[6] || undefined;
      smvRaw = cols[7] ?? '';
      const lastCol = [...cols.slice(8)].reverse().find((c) => c.length > 0) ?? '';
      if (lastCol && !Number.isFinite(Number(lastCol))) {
        stitchNote = lastCol;
      }
    } else if (cols.length >= 4 && /^\d+$/.test(cols[0]!)) {
      seqNo = Number(cols[0]);
      name = cols[1] ?? '';
      machineCode = cols[2] ?? '';
      smvRaw = cols[3] ?? '';
      attachment = cols[4] || undefined;
      stitchNote = cols[5] || undefined;
    } else if (cols.length >= 4 && Number.isFinite(parseSmvCell(cols[3]!))) {
      name = cols[1] ?? '';
      machineCode = cols[2] ?? '';
      smvRaw = cols[3] ?? '';
      attachment = cols[4] || undefined;
      stitchNote = cols[5] || undefined;
    } else {
      name = cols[0] ?? '';
      machineCode = cols[1] ?? '';
      smvRaw = cols[2] ?? '';
      attachment = cols[3] || undefined;
    }

    const smvMin = parseSmvCell(smvRaw);
    if (!name || !Number.isFinite(smvMin)) {
      skippedLines.push(lineIdx + 1);
      continue;
    }
    parsed.push({
      ...(seqNo !== undefined ? { seqNo } : {}),
      ...(desNo ? { desNo } : {}),
      name,
      ...(spcm ? { spcm } : {}),
      machineCode: machineCode || 'SNLS',
      ...(bight ? { bight } : {}),
      ...(attachment ? { attachment } : {}),
      ...(stitchNote ? { stitchNote } : {}),
      smvMin,
    });
  }

  return { operations: parsed, skippedLines };
}

/** Parses pasted GSD rows (see `parseGsdPasteRows`) and throws unless at least 2 operations were read. */
export function parseGsdPasteText(rawText: string): CustomOperationInput[] {
  const { operations, skippedLines } = parseGsdPasteRows(rawText);
  if (operations.length < 2) {
    const skippedNote = skippedLines.length > 0 ? ` Skipped rows: line ${skippedLines.join(', ')}.` : '';
    throw new DomainError(
      `Paste at least 2 valid GSD rows in the format "SQ, Operation, M/C, SMV" or "Operation, M/C, SMV".${skippedNote}`
    );
  }
  return operations;
}

function buildSlug(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 12);
  return slug || 'style';
}

function computeIntegerShares(ops: Operation[]): number[] {
  if (ops.length <= 1) return [1];
  const totalSmv = ops.reduce((s, o) => s + o.smvMin, 0) || ops.length;
  const weights = ops.map((o) => Math.max(o.smvMin, 0.05 * totalSmv));
  const weightSum = weights.reduce((s, w) => s + w, 0);
  const pts = weights.map((w) => Math.max(5, Math.round((w / weightSum) * 100)));
  let diff = 100 - pts.reduce((s, p) => s + p, 0);
  while (diff !== 0) {
    let bestIdx = 0;
    for (let i = 1; i < pts.length; i++) {
      if (diff > 0 ? pts[i]! > pts[bestIdx]! : pts[i]! > 5 && pts[i]! >= pts[bestIdx]!) {
        bestIdx = i;
      }
    }
    if (diff > 0) {
      pts[bestIdx] = pts[bestIdx]! + 1;
      diff -= 1;
    } else {
      if (pts[bestIdx]! <= 5) break;
      pts[bestIdx] = pts[bestIdx]! - 1;
      diff += 1;
    }
  }
  return pts.map((p) => Number((p / 100).toFixed(2)));
}

function extractMachinePrefix(line: ProductionLine): string {
  for (const m of line.machines) {
    const match = m.id.match(/^(.+-)?M-/i);
    if (match) {
      return match[1] ?? '';
    }
  }
  return `${line.id.replace(/^line-/, '').slice(0, 10)}-`;
}

function nextMachineNumbersByTag(machines: Machine[]): Record<string, number> {
  const maxByTag: Record<string, number> = {};
  for (const m of machines) {
    const tag = MACHINE_TYPE_TAG[m.type];
    const mNum = m.id.match(/(\d+)$/);
    const n = mNum ? Number(mNum[1]) : 0;
    maxByTag[tag] = Math.max(maxByTag[tag] ?? 0, n);
  }
  return maxByTag;
}

/**
 * Builds a balanced, validated ProductionLine from user-entered or pasted GSD operations,
 * automatically supporting both Mo >= Ops (parallel stations) and Mo < Ops (Couple O:P),
 * plus optional standby spare machines.
 */
export function buildCustomGsdLine(input: CustomGsdStyleInput): ProductionLine {
  const styleName = (input.styleName ?? '').trim();
  if (!styleName) {
    throw new DomainError('Style name is required.');
  }
  if (!Array.isArray(input.operations) || input.operations.length < 2 || input.operations.length > 30) {
    throw new DomainError('Custom GSD style must include between 2 and 30 operations.');
  }

  const minManpower = Math.ceil(input.operations.length / 3);
  const manpower = Math.round(Number(input.manpower));
  if (!Number.isInteger(manpower) || manpower < minManpower || manpower > 40) {
    throw new DomainError(
      `Present Operators (Mo) must be between ${minManpower} and 40 for ${input.operations.length} operations (max 3 coupled ops per operator).`
    );
  }

  const rawSlugSource = (input.styleCode ?? '').trim() || styleName;
  const slug = buildSlug(rawSlugSource);
  const prefix = `cus-${slug}`;
  const displayCode = (input.styleCode ?? '').trim().toUpperCase() || `GSD-${slug.toUpperCase()}`;

  const operations: Operation[] = input.operations.map((rawOp, idx) => {
    const opName = (rawOp.name ?? '').trim();
    if (!opName) {
      throw new DomainError(`Operation #${idx + 1} is missing a name.`);
    }
    const smvMin = Number(rawOp.smvMin);
    if (!Number.isFinite(smvMin) || smvMin <= 0 || smvMin > 60) {
      throw new DomainError(`Operation "${opName}" SMV must be > 0 and <= 60 min (got ${rawOp.smvMin}).`);
    }
    const mapped = mapMachineCodeToType(rawOp.machineCode);
    const trimOpt = (v?: string) => (v && v.trim().length > 0 ? v.trim().slice(0, 80) : undefined);
    return {
      id: `${prefix}-${String(idx + 1).padStart(2, '0')}`,
      seqNo: idx + 1,
      ...(trimOpt(rawOp.desNo) ? { desNo: trimOpt(rawOp.desNo) } : {}),
      name: opName,
      smvMin: Number(smvMin.toFixed(3)),
      machineType: mapped.machineType,
      machineCode: mapped.machineCode,
      ...(trimOpt(rawOp.spcm) ? { spcm: trimOpt(rawOp.spcm) } : {}),
      ...(trimOpt(rawOp.bight) ? { bight: trimOpt(rawOp.bight) } : {}),
      ...(trimOpt(rawOp.attachment) ? { attachment: trimOpt(rawOp.attachment) } : {}),
      ...(trimOpt(rawOp.stitchNote) ? { stitchNote: trimOpt(rawOp.stitchNote) } : {}),
      predecessors: idx === 0 ? [] : [`${prefix}-${String(idx).padStart(2, '0')}`],
    };
  });

  const style: StyleDAG = {
    styleId: `gsd-custom-${slug}`,
    name: `${displayCode} — ${styleName} (${manpower} Mo → ${operations.length} Ops)`,
    operations,
  };

  // Build balanced operator groups
  const groups: Array<{ ops: Operation[]; shares: number[] }> = [];

  if (manpower >= operations.length) {
    const counts = operations.map(() => 1);
    let extra = manpower - operations.length;
    while (extra > 0) {
      let bestIdx = 0;
      let bestPitch = operations[0]!.smvMin / counts[0]!;
      for (let i = 1; i < operations.length; i++) {
        const pitch = operations[i]!.smvMin / counts[i]!;
        if (pitch > bestPitch) {
          bestPitch = pitch;
          bestIdx = i;
        }
      }
      counts[bestIdx] = counts[bestIdx]! + 1;
      extra -= 1;
    }
    for (let i = 0; i < operations.length; i++) {
      for (let c = 0; c < counts[i]!; c++) {
        groups.push({ ops: [operations[i]!], shares: [1] });
      }
    }
  } else {
    // Contiguous greedy balanced partition of 1..3 operations per operator (Couple O:P)
    let opCursor = 0;
    let remainingTotalSmv = operations.reduce((s, o) => s + o.smvMin, 0);

    for (let k = 0; k < manpower; k++) {
      const remWorkers = manpower - k;
      const remOps = operations.length - opCursor;
      const minSize = Math.max(1, remOps - 3 * (remWorkers - 1));
      const maxSize = Math.min(3, remOps - (remWorkers - 1));
      const targetGroupSmv = remainingTotalSmv / remWorkers;

      let bestSize = minSize;
      let bestDelta = Number.POSITIVE_INFINITY;
      let bestGroupSmv = 0;
      for (let sz = minSize; sz <= maxSize; sz++) {
        const slice = operations.slice(opCursor, opCursor + sz);
        const smvSum = slice.reduce((s, o) => s + o.smvMin, 0);
        const delta = Math.abs(smvSum - targetGroupSmv);
        if (delta < bestDelta) {
          bestDelta = delta;
          bestSize = sz;
          bestGroupSmv = smvSum;
        }
      }

      const chosenOps = operations.slice(opCursor, opCursor + bestSize);
      groups.push({
        ops: chosenOps,
        shares: computeIntegerShares(chosenOps),
      });
      opCursor += bestSize;
      remainingTotalSmv -= bestGroupSmv;
    }
  }

  const operators: Operator[] = [];
  const machines: Machine[] = [];
  const assignments: Assignment[] = [];
  const seqCounters: Record<string, number> = {};

  const allocMachine = (type: MachineType, machineCode?: string): Machine => {
    const tag = MACHINE_TYPE_TAG[type];
    const nextNum = (seqCounters[tag] ?? 0) + 1;
    seqCounters[tag] = nextNum;
    const m: Machine = {
      id: `${prefix}-M-${tag}-${String(nextNum).padStart(2, '0')}`,
      type,
      machineCode: machineCode || type,
    };
    machines.push(m);
    return m;
  };

  const CUSTOM_FIRST_NAMES = [
    'Ashani', 'Bhagya', 'Chethana', 'Dasuni', 'Erandi', 'Fathima', 'Geethika', 'Hashini',
    'Indeewari', 'Jayani', 'Kalpani', 'Lihini', 'Maneesha', 'Navodya', 'Ovindi', 'Prabodha',
    'Ridmi', 'Sajani', 'Thilanka', 'Udayangani', 'Vindya', 'Wathsala', 'Yashodha', 'Zara',
  ];
  const labelShort = displayCode.replace(/[^A-Z0-9]/gi, '').slice(0, 6) || 'Cus';
  groups.forEach((group, idx) => {
    const opId = `${prefix}-op-${String(idx + 1).padStart(2, '0')}`;
    const firstName = CUSTOM_FIRST_NAMES[idx % CUSTOM_FIRST_NAMES.length]!;
    const opName = `${firstName} (${labelShort}-Op-${String(idx + 1).padStart(2, '0')})`;
    const skills: Partial<Record<MachineType, number>> = {
      OVERLOCK: 0.84,
      FLATLOCK: 0.84,
      SNLS: 0.84,
      MANUAL: 0.86,
      ZIGZAG: 0.82,
      BARTACK: 0.82,
      QC: 0.84,
    };
    group.ops.forEach((op, subIdx) => {
      skills[op.machineType] = 1.0;
      const machine = allocMachine(op.machineType, op.machineCode);
      const share = group.shares[subIdx]!;
      assignments.push({
        operatorId: opId,
        operationId: op.id,
        machineId: machine.id,
        ...(share < 0.9999 ? { share } : {}),
      });
    });
    operators.push({ id: opId, name: opName, skills });
  });

  // Add requested spare machines, or 1 default spare for the dominant machine code
  const spareRequests = input.spareMachines;
  if (spareRequests !== undefined) {
    for (const req of spareRequests) {
      const count = Math.max(0, Math.min(10, Math.round(Number(req.count) || 0)));
      const mapped = mapMachineCodeToType(req.machineCode);
      for (let i = 0; i < count; i++) {
        allocMachine(mapped.machineType, mapped.machineCode);
      }
    }
  } else {
    const freq = new Map<string, { code: string; count: number; type: MachineType }>();
    for (const op of operations) {
      if (op.machineType === 'MANUAL' || op.machineType === 'QC') continue;
      const code = op.machineCode || op.machineType;
      const cur = freq.get(code) || { code, count: 0, type: op.machineType };
      cur.count += 1;
      freq.set(code, cur);
    }
    const dominant = Array.from(freq.values()).sort((a, b) => b.count - a.count)[0];
    if (dominant) {
      allocMachine(dominant.type, dominant.code);
    }
  }

  const line: ProductionLine = {
    id: `line-custom-${slug}`,
    name: `${displayCode} — ${styleName} (${operations.length} Ops · ${manpower} Mo)`,
    style,
    operators,
    machines,
    assignments,
    wipCap: input.wipCap && input.wipCap >= 1 ? Math.round(input.wipCap) : 20,
    shiftMinutes: input.shiftMinutes && input.shiftMinutes > 0 ? Math.round(input.shiftMinutes) : 480,
    dataSource: 'real',
  };

  validateLine(line);
  return line;
}

/** Appends 1..5 standby spare machines of a given code/type onto an existing ProductionLine. */
export function addSpareMachineToLine(
  line: ProductionLine,
  rawCode: string,
  count = 1
): { line: ProductionLine; addedIds: string[] } {
  const qty = Math.round(Number(count));
  if (!Number.isInteger(qty) || qty < 1 || qty > 5) {
    throw new DomainError('Spare machine count to add must be between 1 and 5.');
  }
  const mapped = mapMachineCodeToType(rawCode);
  const tag = MACHINE_TYPE_TAG[mapped.machineType];
  const prefix = extractMachinePrefix(line);
  const counters = nextMachineNumbersByTag(line.machines);
  const nextMachines = [...line.machines];
  const addedIds: string[] = [];

  for (let i = 0; i < qty; i++) {
    const nextNum = (counters[tag] ?? 0) + 1;
    counters[tag] = nextNum;
    const id = `${prefix}M-${tag}-${String(nextNum).padStart(2, '0')}`;
    nextMachines.push({
      id,
      type: mapped.machineType,
      machineCode: mapped.machineCode,
    });
    addedIds.push(id);
  }

  const updated: ProductionLine = {
    ...line,
    machines: nextMachines,
  };
  validateLine(updated);
  return { line: updated, addedIds };
}

/** Removes an unassigned standby spare machine from an existing ProductionLine. */
export function removeSpareMachineFromLine(
  line: ProductionLine,
  machineId: string
): ProductionLine {
  const exists = line.machines.some((m) => m.id === machineId);
  if (!exists) {
    throw new DomainError(`Machine "${machineId}" does not exist on line "${line.id}".`);
  }
  const isAssigned = line.assignments.some((a) => a.machineId === machineId);
  if (isAssigned) {
    throw new DomainError(
      `Cannot remove machine "${machineId}" while it is assigned to an operation.`
    );
  }
  const updated: ProductionLine = {
    ...line,
    machines: line.machines.filter((m) => m.id !== machineId),
  };
  validateLine(updated);
  return updated;
}
