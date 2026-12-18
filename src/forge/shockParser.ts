import type { ProductionLine, ProductionOrder, ShockEvent } from '../domain';
import { stableStringify } from './stableJson';

export type DisruptionDepartmentCode =
  | 'MECHANIC'
  | 'STORES_TRIM'
  | 'HR_SUPERVISION'
  | 'QUALITY_QC';

export interface DepartmentAttribution {
  code: DisruptionDepartmentCode;
  departmentLabel: string;
  slaMinutes: number;
  jiraLabel: string;
  offStandardPolicy: string;
}

export interface ParsedDisruption {
  isDisruption: boolean;
  lineId: string;
  shocks: ShockEvent[];
  linkedPoRef: string | null;
  summary: string;
  departments?: DepartmentAttribution[];
  /**
   * A line id the text names that is not a line of the plant (e.g. a custom line removed by Reset),
   * when it names no line of the plant by id. The issue is then not a disruption: no shocks are read
   * and `lineId` is only the default line.
   */
  unknownLineId?: string;
}

/** Extracts plain text recursively from a Jira ADF document or plain string. */
export function extractAdfText(node: unknown): string {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (typeof node !== 'object') return '';
  const rec = node as { text?: unknown; content?: unknown[] };
  const parts: string[] = [];
  if (typeof rec.text === 'string') {
    parts.push(rec.text);
  }
  if (Array.isArray(rec.content)) {
    for (const child of rec.content) {
      const t = extractAdfText(child);
      if (t) parts.push(t);
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Position of `token` in `text` as a whole id token, or -1. Letters, digits and "-" extend an id, so
 * Line A's "M-OL-02" is not found inside Line B's "b-M-OL-02" (and vice versa), nor "line-a" inside "line-abc".
 */
function findIdToken(text: string, token: string): number {
  return text.search(new RegExp(`(?<![a-z0-9-])${escapeRegExp(token)}(?![a-z0-9-])`, 'i'));
}

/** An operator's id, display name and its parts ("B-Janani (Op-09)" → "B-Janani", "Op-09"), as text may name them. */
function operatorTokens(op: ProductionLine['operators'][number]): string[] {
  return [op.id, ...(op.name ? [op.name, ...op.name.split(/[()·,/]+/).map((t) => t.trim())] : [])].filter(
    (t) => t.length >= 3
  );
}

/**
 * Longest of the line's machine ids / operator ids / operator names found as a whole token in `text`
 * and its position ({ len: 0, idx: -1 } if none), so Line B's "B-Janani (Op-09)" outweighs the
 * Line A id "op-09" that its "(Op-09)" part also matches.
 */
function longestLineAsset(text: string, line: ProductionLine): { len: number; idx: number } {
  let best = { len: 0, idx: -1 };
  for (const tok of [...line.machines.map((m) => m.id), ...line.operators.flatMap(operatorTokens)]) {
    const idx = findIdToken(text, tok);
    if (idx >= 0 && (tok.length > best.len || (tok.length === best.len && idx < best.idx))) {
      best = { len: tok.length, idx };
    }
  }
  return best;
}

/**
 * A line id as LinePulse writes it in issue text: "line-a", "line-gsd-bra", "line-custom-polo01-2". A
 * custom id's 12-character slug can end in "-" ("line-custom-export-polo-", "line-custom-summer-polo--2").
 */
const LINE_ID_TOKEN_RE =
  /(?<![a-z0-9-])line-(?:custom-[a-z0-9][a-z0-9-]*|gsd-[a-z0-9]+(?:-[a-z0-9]+)*|[a-z])(?![a-z0-9-])/g;

/**
 * The first line id in `lower` that is not a line of the plant, when the text names no line of the
 * plant by its id; else null. Such an issue was written for a line the plant no longer has (a custom
 * line removed by Reset): its machines and operators are not guessed on another line.
 */
function unknownLineIdToken(lower: string, lines: ProductionLine[]): string | null {
  const named = lower.match(LINE_ID_TOKEN_RE) ?? [];
  if (named.length === 0 || lines.some((l) => findIdToken(lower, l.id.toLowerCase()) >= 0)) {
    return null;
  }
  return named[0]!;
}

/** Line whose `find` position is earliest (>= 0) in the text, or null. */
function earliestLine(lines: ProductionLine[], find: (l: ProductionLine) => number): ProductionLine | null {
  let best: ProductionLine | null = null;
  let bestIdx = -1;
  for (const l of lines) {
    const idx = find(l);
    if (idx >= 0 && (bestIdx < 0 || idx < bestIdx)) {
      best = l;
      bestIdx = idx;
    }
  }
  return best;
}

/**
 * Picks the line an issue is about, most specific evidence first:
 * 1. an exact line id token ("(line-gsd-bra)", "line-b ·");
 * 2. a word-bounded short tag ("Line B"; "Inline AQL" is not "Line A");
 * 3. the longest matching style code / line name / style name / line title, so Line B's full name
 *    "Line B — Crew-neck Tee" beats Line A's shorter "Crew-neck Tee";
 * 4. if that leaves a tie (Lines A/B/C share a style) or no match: the longest whole machine id /
 *    operator id / operator name ("b-M-OL-02", "B-Janani (Op-09)"); if that ties too (a bare "Op-09"
 *    is on Lines A/B/C): the active line, then the earliest match; if nothing matches: the active line,
 *    then the first candidate (as before).
 */
function detectTargetLine(lower: string, lines: ProductionLine[], defaultLineId: string): ProductionLine {
  const byLineId = earliestLine(lines, (l) => findIdToken(lower, l.id.toLowerCase()));
  if (byLineId) return byLineId;

  const byShortTag = earliestLine(lines, (l) =>
    lower.search(new RegExp(`\\b${escapeRegExp(l.id.replace(/-/g, ' ').toLowerCase())}\\b`))
  );
  if (byShortTag) return byShortTag;

  let candidates = lines;
  let bestLen = 0;
  for (const l of lines) {
    const styleCode = l.style.styleId.replace(/^gsd-(?:custom-)?/i, '').toLowerCase();
    const lineNameLower = l.name.toLowerCase();
    const styleNameLower = l.style.name.toLowerCase();
    const strippedLineTitle = lineNameLower
      .split('—')
      .slice(1)
      .join('—')
      .replace(/\(.*\)$/, '')
      .trim();
    const matchLen = Math.max(
      0,
      ...[
        styleCode.length >= 5 ? styleCode : '',
        lineNameLower.length >= 4 ? lineNameLower : '',
        styleNameLower.length >= 4 ? styleNameLower : '',
        strippedLineTitle.length >= 4 ? strippedLineTitle : '',
      ]
        .filter((name) => name && lower.includes(name))
        .map((name) => name.length)
    );
    if (matchLen > bestLen) {
      bestLen = matchLen;
      candidates = [l];
    } else if (matchLen > 0 && matchLen === bestLen) {
      candidates = [...candidates, l];
    }
  }
  if (candidates.length === 1) return candidates[0]!;

  const assets = candidates.map((l) => ({ l, ...longestLineAsset(lower, l) }));
  const assetLen = Math.max(0, ...assets.map((a) => a.len));
  if (assetLen > 0) {
    const top = assets.filter((a) => a.len === assetLen);
    return (top.find((a) => a.l.id === defaultLineId) ?? top.reduce((a, b) => (b.idx < a.idx ? b : a))).l;
  }
  return candidates.find((l) => l.id === defaultLineId) ?? candidates[0]!;
}

function normalizeMachineAlias(text: string, line: ProductionLine): string[] {
  const found = new Set<string>();

  for (const m of line.machines) {
    if (findIdToken(text, m.id) >= 0) {
      found.add(m.id);
    }
  }

  // Friendly aliases like "Overlock #2", "Overlock 2", "SNLS #1", "Flatlock #3" (supports presets + custom lines)
  const aliasRules: Array<[RegExp, string, ProductionLine['machines'][number]['type']]> = [
    [/\bOVERLOCK\s*#?\s*0?(\d+)/gi, 'M-OL-', 'OVERLOCK'],
    [/\bFLATLOCK\s*#?\s*0?(\d+)/gi, 'M-FL-', 'FLATLOCK'],
    [/\bZIGZAG\s*#?\s*0?(\d+)/gi, 'M-ZZ-', 'ZIGZAG'],
    [/\bZZAG\s*#?\s*0?(\d+)/gi, 'M-ZZ-', 'ZIGZAG'],
    [/\bSNLS\s*#?\s*0?(\d+)/gi, 'M-SN-', 'SNLS'],
    [/\bDNLS\s*#?\s*0?(\d+)/gi, 'M-DN-', 'DNLS'],
    [/\bBARTACK\s*#?\s*0?(\d+)/gi, 'M-BT-', 'BARTACK'],
    [/\bBTMC\s*#?\s*0?(\d+)/gi, 'M-BT-', 'BARTACK'],
    [/\bQC\s*#?\s*0?(\d+)/gi, 'M-QC-', 'QC'],
  ];

  const rawLineKey = line.id.replace(/^line-/, '').replace(/^gsd-/, '');
  const linePrefix = line.id === 'line-a' ? '' : `${rawLineKey === 'bra' ? 'kti' : rawLineKey === 'brief' ? 'sn' : rawLineKey === 'body' ? 'bo' : rawLineKey}-`;
  for (const [regex, prefix, machineType] of aliasRules) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const num = match[1]?.padStart(2, '0') ?? '';
      const candidateId = `${linePrefix}${prefix}${num}`;
      const directMatch = line.machines.find((m) => m.id === candidateId);
      if (directMatch) {
        found.add(directMatch.id);
      } else if (num) {
        const suffixMatch = line.machines.find(
          (m) => m.type === machineType && new RegExp(`-${num}$`, 'i').test(m.id)
        );
        if (suffixMatch) {
          found.add(suffixMatch.id);
        }
      }
    }
  }

  return Array.from(found);
}

/**
 * Parses a Jira issue summary, description, and labels into domain ShockEvents.
 * Recognizes machine IDs / friendly aliases ("Overlock #2", "M-OL-02"), absent operators
 * ("op-09", "Op-09"), and rework spikes ("[REWORK] side-seam 25%"). An issue whose text names only line
 * ids the plant no longer has is not a disruption (`unknownLineId`), so no line or machine is guessed.
 */
export function parseJiraIssueToShocks(
  params: {
    summary: string;
    description?: unknown;
    labels?: string[];
  },
  lines: ProductionLine[],
  defaultLineId = 'line-a'
): ParsedDisruption {
  const descText = extractAdfText(params.description);
  const fullText = `${params.summary}\n${descText}`;
  const lower = fullText.toLowerCase();
  const labelsLower = (params.labels ?? []).map((l) => l.toLowerCase());
  const poMatch = fullText.match(/\b(PO-\d+|[A-Z]{2,10}-\d+)\b/);

  const unknownLineId = unknownLineIdToken(lower, lines);
  if (unknownLineId) {
    return {
      isDisruption: false,
      lineId: (lines.find((l) => l.id === defaultLineId) ?? lines[0]!).id,
      shocks: [],
      linkedPoRef: poMatch?.[1] ?? null,
      summary: params.summary,
      unknownLineId,
    };
  }

  const targetLine = detectTargetLine(lower, lines, defaultLineId);

  const shocks: ShockEvent[] = [];
  const deptMap = new Map<DisruptionDepartmentCode, DepartmentAttribution>();

  const mentionsSupply =
    lower.includes('[supply]') ||
    lower.includes('[trim]') ||
    lower.includes('[accessory]') ||
    lower.includes('[needle]') ||
    lower.includes('thread shortage') ||
    lower.includes('thread cone') ||
    lower.includes('broken needle') ||
    lower.includes('needle exchange') ||
    lower.includes('trim shortage') ||
    lower.includes('elastic shortage') ||
    labelsLower.includes('dept-stores') ||
    labelsLower.includes('linepulse-supply') ||
    labelsLower.includes('linepulse-trim');

  const mentionsBreakdown =
    lower.includes('[breakdown]') ||
    lower.includes('breakdown') ||
    lower.includes('machine down') ||
    (!mentionsSupply && lower.includes('down')) ||
    labelsLower.includes('linepulse-breakdown') ||
    labelsLower.includes('dept-mechanic');

  // The "(15 min response SLA)" template written by Andon dispatch is a response target, not a downtime
  // duration, and "from N min" is a start offset: strip both before reading "N min" as the duration,
  // so an Andon breakdown/supply call holds the station until its Jira issue is Done.
  const fromRe = /from\s+(\d+)\s*(?:min|mins|minute|minutes|m)\b/i;
  const durationText = fullText
    .replace(/\(\s*\d+\s*(?:min|mins|minute|minutes)\s+response\s+sla\s*\)/gi, ' ')
    .replace(new RegExp(fromRe.source, 'gi'), ' ');
  const durMatch = durationText.match(/(\d+)\s*(?:min|mins|minute|minutes)\b/i);
  const fromMatch = fullText.match(fromRe);
  const durationMin = durMatch ? Number(durMatch[1]) : undefined;
  const fromMinute = fromMatch ? Number(fromMatch[1]) : undefined;

  if (mentionsBreakdown) {
    const machineIds = normalizeMachineAlias(fullText, targetLine);
    for (const machineId of machineIds) {
      shocks.push({
        type: 'MACHINE_DOWN',
        machineId,
        ...(fromMinute !== undefined ? { fromMinute } : {}),
        ...(durationMin !== undefined ? { durationMin } : {}),
      });
    }
    deptMap.set('MECHANIC', {
      code: 'MECHANIC',
      departmentLabel: 'Engineering / Mechanic Dept',
      slaMinutes: 15,
      jiraLabel: 'dept-mechanic',
      offStandardPolicy:
        'Off-standard mechanical downtime attributed to the Mechanic department (beyond its response SLA).',
    });
  }

  if (mentionsSupply) {
    let supplyMachineIds = normalizeMachineAlias(fullText, targetLine);
    if (supplyMachineIds.length === 0) {
      // Match by operation name/ID or SQ # and hold the first assigned machine at that workstation
      const sqMatch = fullText.match(/\bsq\s*#?\s*(\d{1,2})\b/i);
      const sqNum = sqMatch ? Number(sqMatch[1]) : null;
      const hitOp = targetLine.style.operations.find(
        (op, i) =>
          (sqNum !== null && (op.seqNo ?? i + 1) === sqNum) ||
          lower.includes(op.id.toLowerCase()) ||
          lower.includes(op.name.toLowerCase())
      );
      if (hitOp) {
        const assign = targetLine.assignments.find((a) => a.operationId === hitOp.id);
        if (assign) {
          supplyMachineIds = [assign.machineId];
        }
      }
      if (supplyMachineIds.length === 0 && targetLine.machines[0]) {
        supplyMachineIds = [targetLine.machines[0].id];
      }
    }

    const existingDown = new Set(
      shocks
        .filter((s): s is Extract<ShockEvent, { type: 'MACHINE_DOWN' }> => s.type === 'MACHINE_DOWN')
        .map((s) => s.machineId)
    );
    for (const machineId of supplyMachineIds) {
      if (!existingDown.has(machineId)) {
        existingDown.add(machineId);
        shocks.push({
          type: 'MACHINE_DOWN',
          machineId,
          ...(fromMinute !== undefined ? { fromMinute } : {}),
          ...(durationMin !== undefined ? { durationMin } : {}),
        });
      }
    }
    deptMap.set('STORES_TRIM', {
      code: 'STORES_TRIM',
      departmentLabel: 'Trim Stores & Needle Room',
      slaMinutes: 10,
      jiraLabel: 'dept-stores',
      offStandardPolicy:
        'Off-standard material/needle wait attributed to Trim Stores & Needle Room (beyond its response SLA).',
    });
  }

  const mentionsAbsent =
    lower.includes('[absent]') ||
    lower.includes('absent') ||
    lower.includes('leave') ||
    labelsLower.includes('linepulse-absent');

  if (mentionsAbsent) {
    const matchedOps = new Set<string>();
    for (const op of targetLine.operators) {
      const candidateTokens = operatorTokens(op);

      // Token-bounded: Line A's "op-09" / "Kavindi" never match inside Line B's "b-op-09" / "B-Kavindi".
      const hit = candidateTokens.some((tok) => findIdToken(fullText, tok) >= 0);
      if (hit && !matchedOps.has(op.id)) {
        matchedOps.add(op.id);
        shocks.push({ type: 'ABSENT', operatorId: op.id });
      }
    }
    if (matchedOps.size > 0) {
      deptMap.set('HR_SUPERVISION', {
        code: 'HR_SUPERVISION',
        departmentLabel: 'Line Supervision / Floater Pool',
        slaMinutes: 15,
        jiraLabel: 'dept-supervision',
        offStandardPolicy: 'Absenteeism covered via multi-skill floater & Couple O:P rebalancing.',
      });
    }
  }

  const mentionsRework =
    lower.includes('[rework]') ||
    lower.includes('rework') ||
    lower.includes('qc spike') ||
    labelsLower.includes('linepulse-rework');

  if (mentionsRework) {
    const pctMatch = fullText.match(/(\d{1,2})\s*%/);
    const rate = pctMatch ? Math.min(0.5, Math.max(0.05, Number(pctMatch[1]) / 100)) : 0.2;
    let addedRework = false;
    for (const operation of targetLine.style.operations) {
      if (lower.includes(operation.id.toLowerCase()) || lower.includes(operation.name.toLowerCase())) {
        shocks.push({ type: 'REWORK_SPIKE', operationId: operation.id, reworkRate: rate });
        addedRework = true;
      }
    }
    if (!addedRework && targetLine.style.operations[0] && (lower.includes('[rework]') || labelsLower.includes('dept-qc'))) {
      shocks.push({
        type: 'REWORK_SPIKE',
        operationId: targetLine.style.operations[0].id,
        reworkRate: rate,
      });
      addedRework = true;
    }
    if (addedRework) {
      deptMap.set('QUALITY_QC', {
        code: 'QUALITY_QC',
        departmentLabel: 'Inline Quality / AQL Team',
        slaMinutes: 15,
        jiraLabel: 'dept-qc',
        offStandardPolicy: 'Quality hold attributed to Inline QC SLA while upstream balance adjusts.',
      });
    }
  }

  // Fallback: if issue is tagged [BREAKDOWN] without explicit machine id, hit first Overlock machine in line
  if (shocks.length === 0 && (lower.includes('[breakdown]') || labelsLower.includes('linepulse-breakdown'))) {
    const fallbackMachine = targetLine.machines.find((m) => m.type === 'OVERLOCK') ?? targetLine.machines[0];
    if (fallbackMachine) {
      shocks.push({ type: 'MACHINE_DOWN', machineId: fallbackMachine.id });
    }
  }

  const departments = Array.from(deptMap.values());
  return {
    isDisruption: shocks.length > 0,
    lineId: targetLine.id,
    shocks,
    linkedPoRef: poMatch?.[1] ?? null,
    summary: params.summary,
    ...(departments.length > 0 ? { departments } : {}),
  };
}

function canonicalShockSortKey(s: ShockEvent): string {
  if (s.type === 'ABSENT') {
    return `0:${s.operatorId}`;
  }
  if (s.type === 'MACHINE_DOWN') {
    return `1:${s.machineId}:${s.fromMinute ?? 0}:${s.durationMin ?? ''}`;
  }
  return `2:${s.operationId}:${s.reworkRate}`;
}

/** Deterministic FNV-1a hash used to prevent duplicate Jira trigger comments. */
export function computeAlertHash(
  line: ProductionLine,
  shocks: ShockEvent[],
  po: ProductionOrder
): string {
  const canonicalShocks = [...shocks].sort((a, b) =>
    canonicalShockSortKey(a).localeCompare(canonicalShockSortKey(b))
  );
  // Key order does not count: a PO or station loaded back from Forge KVS hashes as it did when saved.
  const payload = stableStringify({
    lineId: line.id,
    assignments: line.assignments,
    shocks: canonicalShocks,
    po,
  });
  let hash = 2166136261;
  for (let i = 0; i < payload.length; i++) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}
