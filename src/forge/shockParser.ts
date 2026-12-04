import type { ProductionLine, ProductionOrder, ShockEvent } from '../domain';

export interface ParsedDisruption {
  isDisruption: boolean;
  lineId: string;
  shocks: ShockEvent[];
  linkedPoRef: string | null;
  summary: string;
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

function normalizeMachineAlias(text: string, line: ProductionLine): string[] {
  const found = new Set<string>();
  const upper = text.toUpperCase();

  for (const m of line.machines) {
    if (upper.includes(m.id.toUpperCase())) {
      found.add(m.id);
    }
  }

  // Friendly aliases like "Overlock #2", "Overlock 2", "SNLS #1", "Flatlock #3" (supports presets + custom lines)
  const aliasRules: Array<[RegExp, string, ProductionLine['machines'][number]['type']]> = [
    [/OVERLOCK\s*#?\s*0?(\d+)/gi, 'M-OL-', 'OVERLOCK'],
    [/FLATLOCK\s*#?\s*0?(\d+)/gi, 'M-FL-', 'FLATLOCK'],
    [/ZIGZAG\s*#?\s*0?(\d+)/gi, 'M-ZZ-', 'ZIGZAG'],
    [/ZZAG\s*#?\s*0?(\d+)/gi, 'M-ZZ-', 'ZIGZAG'],
    [/SNLS\s*#?\s*0?(\d+)/gi, 'M-SN-', 'SNLS'],
    [/DNLS\s*#?\s*0?(\d+)/gi, 'M-DN-', 'DNLS'],
    [/BARTACK\s*#?\s*0?(\d+)/gi, 'M-BT-', 'BARTACK'],
    [/BTMC\s*#?\s*0?(\d+)/gi, 'M-BT-', 'BARTACK'],
    [/QC\s*#?\s*0?(\d+)/gi, 'M-QC-', 'QC'],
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
 * ("op-09", "Op-09"), and rework spikes ("[REWORK] side-seam 25%").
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

  // Determine target line
  let targetLine = lines.find((l) => l.id === defaultLineId) ?? lines[0]!;
  for (const l of lines) {
    const lineTag = l.id.toLowerCase();
    const shortTag = l.id.replace(/-/g, ' ').toLowerCase();
    const styleCode = l.style.styleId.replace(/^gsd-(?:custom-)?/i, '').toLowerCase();
    const lineNameLower = l.name.toLowerCase();
    const styleNameLower = l.style.name.toLowerCase();
    const strippedLineTitle = lineNameLower
      .split('—')
      .slice(1)
      .join('—')
      .replace(/\(.*\)$/, '')
      .trim();
    if (
      lower.includes(lineTag) ||
      lower.includes(shortTag) ||
      (styleCode.length >= 5 && lower.includes(styleCode)) ||
      (lineNameLower.length >= 4 && lower.includes(lineNameLower)) ||
      (styleNameLower.length >= 4 && lower.includes(styleNameLower)) ||
      (strippedLineTitle.length >= 4 && lower.includes(strippedLineTitle))
    ) {
      targetLine = l;
      break;
    }
  }

  const shocks: ShockEvent[] = [];

  const mentionsBreakdown =
    lower.includes('[breakdown]') ||
    lower.includes('breakdown') ||
    lower.includes('machine down') ||
    lower.includes('down') ||
    labelsLower.includes('linepulse-breakdown');

  if (mentionsBreakdown) {
    const machineIds = normalizeMachineAlias(fullText, targetLine);
    const durMatch = fullText.match(/(\d+)\s*(?:min|mins|minute|minutes)\b/i);
    const fromMatch = fullText.match(/from\s+(\d+)\s*(?:min|m)\b/i);
    const durationMin = durMatch ? Number(durMatch[1]) : undefined;
    const fromMinute = fromMatch ? Number(fromMatch[1]) : undefined;

    for (const machineId of machineIds) {
      shocks.push({
        type: 'MACHINE_DOWN',
        machineId,
        ...(fromMinute !== undefined ? { fromMinute } : {}),
        ...(durationMin !== undefined ? { durationMin } : {}),
      });
    }
  }

  const mentionsAbsent =
    lower.includes('[absent]') ||
    lower.includes('absent') ||
    lower.includes('leave') ||
    labelsLower.includes('linepulse-absent');

  if (mentionsAbsent) {
    const matchedOps = new Set<string>();
    const escapeRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const op of targetLine.operators) {
      const candidateTokens = [
        op.id,
        ...(op.name ? [op.name, ...op.name.split(/[()·,/]+/).map((t) => t.trim())] : []),
      ].filter((t) => t.length >= 3);

      const hit = candidateTokens.some((tok) => new RegExp(`\\b${escapeRx(tok)}\\b`, 'i').test(fullText));
      if (hit && !matchedOps.has(op.id)) {
        matchedOps.add(op.id);
        shocks.push({ type: 'ABSENT', operatorId: op.id });
      }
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
    for (const operation of targetLine.style.operations) {
      if (lower.includes(operation.id.toLowerCase()) || lower.includes(operation.name.toLowerCase())) {
        shocks.push({ type: 'REWORK_SPIKE', operationId: operation.id, reworkRate: rate });
      }
    }
  }

  // Fallback: if issue is tagged [BREAKDOWN] without explicit machine id, hit first Overlock machine in line
  if (shocks.length === 0 && (lower.includes('[breakdown]') || labelsLower.includes('linepulse-breakdown'))) {
    const fallbackMachine = targetLine.machines.find((m) => m.type === 'OVERLOCK') ?? targetLine.machines[0];
    if (fallbackMachine) {
      shocks.push({ type: 'MACHINE_DOWN', machineId: fallbackMachine.id });
    }
  }

  const poMatch = fullText.match(/\b(PO-\d+|[A-Z]{2,10}-\d+)\b/);
  return {
    isDisruption: shocks.length > 0,
    lineId: targetLine.id,
    shocks,
    linkedPoRef: poMatch?.[1] ?? null,
    summary: params.summary,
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
  const payload = JSON.stringify({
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
