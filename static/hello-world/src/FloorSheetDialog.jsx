import React, { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import { formatMoney } from './formatUtils';

function escapeCsv(val) {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function normalizeGsdMachineCode(rawCode, machineType) {
  const c = String(rawCode || machineType || 'MANU').toUpperCase().trim();
  if (c === 'OVERLOCK' || c === 'OLEG' || c === 'OLRA') return 'OL2N';
  if (c === 'FLATLOCK' || c === 'FLAT' || c === 'FLFB' || c === 'FLPM' || c === 'FLCR' || c === 'FLCE') return 'FLSC';
  if (c === 'ZIGZAG' || c === 'ZZAC') return 'ZZAG';
  if (c === 'BARTACK') return 'BTMC';
  if (c === 'MANUAL' || c === 'MEDE') return 'MANU';
  if (c === '1NOL') return 'OL1N';
  if (c === '2NOL') return 'OL2N';
  if (c === 'NLAT' || c === 'NLC7') return 'NLSC';
  if (c === 'DNFC') return 'DNLS';
  return c;
}

function inferGarmentItemType(styleName = '', styleId = '') {
  const s = `${styleName} ${styleId}`.toLowerCase();
  if (s.includes('bodysuit') || s.includes('body')) return 'BODYSUIT';
  if (s.includes('brief') || s.includes('panty')) return 'BRIEF';
  if (s.includes('bra') || s.includes('cup')) return 'BRA';
  if (s.includes('tee') || s.includes('t-shirt') || s.includes('crew')) return 'KNIT TEE';
  if (s.includes('polo')) return 'POLO SHIRT';
  if (s.includes('hoodie') || s.includes('fleece')) return 'FLEECE';
  return 'APPAREL';
}

function inferSewingSetup(op, idx) {
  const mc = normalizeGsdMachineCode(op.machineCode, op.machineType);
  const desc = (op.name || '').toLowerCase();
  const desNo = op.desNo || String(100 + idx * 10);

  if (mc === 'MANU' || mc === 'TABLE' || mc === 'QC') {
    let attachment = '';
    if (desc.includes('mark')) attachment = 'TEMPLATE / MARKING PEN';
    else if (desc.includes('aql') || desc.includes('check')) attachment = 'MEASURE TAPE / AQL GAUGE';
    else if (desc.includes('pack') || desc.includes('hanger')) attachment = 'POLYBAG / FOLDING BOARD';
    return { desNo, mcDisplay: mc, spcm: '', bight: '', attachment };
  }

  if (mc === 'BTMC') {
    const attachment = desc.includes('plate') || desc.includes('match')
      ? 'WITH 3D PLATE'
      : 'VERTICAL FOOT';
    return { desNo, mcDisplay: 'BTMC', spcm: '', bight: '', attachment };
  }

  if (mc === 'ZZAG') {
    if (desc.includes('piping') || desc.includes('3st')) {
      return { desNo, mcDisplay: 'ZZAG', spcm: '12', bight: '6.0', attachment: 'PIPING FOLDER + DIVIDER' };
    }
    if (desc.includes('elastic')) {
      return { desNo, mcDisplay: 'ZZAG', spcm: '8', bight: '3.0', attachment: 'ELASTIC ATTACH FOOT + DEVICER' };
    }
    if (desc.includes('hook') || desc.includes('eye')) {
      return { desNo, mcDisplay: 'ZZAG', spcm: '8', bight: '2.0', attachment: 'HOOK ATTACH FOOT' };
    }
    return { desNo, mcDisplay: 'ZZAG', spcm: '8', bight: '3.0', attachment: 'C/R FOOT' };
  }

  if (mc === 'OL1N') {
    const isElastic = desc.includes('elastic');
    return {
      desNo,
      mcDisplay: 'OL1N',
      spcm: isElastic ? '7' : '12',
      bight: isElastic ? '3.0' : '2.0',
      attachment: isElastic ? 'ELASTIC ATTACH FOOT' : 'BABY OL STITCH',
    };
  }

  if (mc === 'OL2N') {
    return {
      desNo,
      mcDisplay: 'OL2N',
      spcm: '6',
      bight: '5.0',
      attachment: desc.includes('elastic')
        ? 'ELASTIC ATTACH FOOT'
        : desc.includes('rib')
          ? 'RIB GUIDE'
          : '',
    };
  }

  if (mc === 'FLSC') {
    return {
      desNo,
      mcDisplay: 'FLSC',
      spcm: '6',
      bight: desc.includes('tape') ? '4.8' : '5.6',
      attachment: desc.includes('tape')
        ? 'NECK TAPE BINDER'
        : desc.includes('hem')
          ? 'HEM GUIDE'
          : 'ELASTIC ATTACH FOOT',
    };
  }

  if (mc === 'DNLS') {
    return {
      desNo,
      mcDisplay: 'DNLS',
      spcm: '5',
      bight: '4.8',
      attachment: desc.includes('tube') ? 'TUBE ATTACH FOOT' : 'TWIN NEEDLE GAUGE',
    };
  }

  if (mc === 'NLSC') {
    return {
      desNo,
      mcDisplay: 'NLSC',
      spcm: '6',
      bight: '5.0',
      attachment: 'COMPENSATING FOOT',
    };
  }

  let attachment = 'STANDARD PRESSER FOOT';
  if (desc.includes('gather')) attachment = 'GATHERING FOOT';
  else if (desc.includes('3p') || desc.includes('armhole')) attachment = 'EDGE / INSETOR FOOT';
  else if (desc.includes('topstitch') || desc.includes('top stitch')) attachment = 'C/R FOOT';
  else if (desc.includes('label') || desc.includes('tack')) attachment = '';
  return { desNo, mcDisplay: 'SNLS', spcm: '6', bight: '', attachment };
}

export const STANDALONE_PRINT_CSS = `
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  html, body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; color: #091e42; margin: 0; padding: 0; font-size: 8.8px; background: #fff; }
  body { padding: 4mm; }
  .lp-gsd-brandbar { display: flex; justify-content: space-between; align-items: center; gap: 8px; background: #172b4d; color: #fff; padding: 3.5px 8px; font-size: 9px; font-weight: 800; letter-spacing: 0.03em; text-transform: uppercase; white-space: nowrap; }
  .lp-gsd-hdr-grid { display: grid; grid-template-columns: 1.2fr 0.95fr 1.15fr; border: 1.5px solid #172b4d; border-top: none; margin-bottom: 5px; background: #fff; break-inside: avoid; }
  .lp-gsd-hdr-col { padding: 3.5px 7px; border-right: 1px solid #172b4d; font-size: 8.5px; line-height: 1.3; }
  .lp-gsd-hdr-col:last-child { border-right: none; }
  .lp-gsd-hdr-center { display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; }
  .lp-gsd-hdr-title { font-size: 10.5px; font-weight: 900; text-decoration: underline; letter-spacing: 0.02em; color: #091e42; }
  .lp-gsd-kv-row { display: flex; justify-content: space-between; gap: 6px; border-bottom: 1px dotted #dfe1e6; padding: 1px 0; }
  .lp-gsd-kv-row > strong { white-space: nowrap; }
  .lp-gsd-kv-row:last-child { border-bottom: none; }
  .lp-gsd-ob-table { width: 100%; border-collapse: collapse; border: 1.5px solid #172b4d; font-size: 8.3px; }
  .lp-gsd-ob-table th, .lp-gsd-ob-table td { border: 1px solid #42526e; padding: 1.8px 4px; vertical-align: middle; line-height: 1.2; }
  .lp-gsd-ob-table thead th { background: #c1c7d0; color: #091e42; font-weight: 800; text-align: center !important; font-size: 7.8px; text-transform: uppercase; }
  .lp-gsd-ob-table tfoot td { background: #ebecf0; font-weight: 900; font-size: 8.8px; border-top: 1.5px solid #172b4d; }
  .lp-gsd-num { text-align: center !important; font-variant-numeric: tabular-nums; }
  .lp-gsd-mid-band { display: grid; grid-template-columns: 0.98fr 1.62fr 0.98fr; gap: 5px; margin-top: 5px; align-items: stretch; break-inside: avoid; page-break-inside: avoid; }
  .lp-gsd-panel { border: 1.2px solid #172b4d; background: #fff; font-size: 8px; }
  .lp-gsd-panel-hd { background: #dfe1e6; border-bottom: 1px solid #172b4d; padding: 2px 5px; font-weight: 900; font-size: 8px; text-decoration: underline; text-transform: uppercase; }
  .lp-gsd-mini-tbl { width: 100%; border-collapse: collapse; font-size: 7.9px; }
  .lp-gsd-mini-tbl th, .lp-gsd-mini-tbl td { border: 1px solid #7a869a; padding: 1.5px 4px; line-height: 1.2; }
  .lp-gsd-target-100 { background: #a5adba !important; color: #091e42; font-weight: 900; }
  .lp-gsd-layout-band { display: grid; grid-template-columns: auto 1fr; gap: 10px; margin-top: 5px; padding: 5px 8px; border: 1.2px solid #172b4d; background: #fafbfc; align-items: start; break-inside: avoid; page-break-inside: avoid; }
  .lp-gsd-layout-sec-ttl { text-align: center; font-weight: 900; font-size: 8.8px; text-decoration: underline; letter-spacing: 0.03em; margin-bottom: 3px; color: #091e42; }
  .lp-gsd-support-col { display: inline-flex; flex-direction: column; align-items: stretch; }
  .lp-gsd-u-grid { display: grid; grid-template-columns: 1fr auto; column-gap: 5px; align-items: center; }
  .lp-gsd-u-legs { display: flex; flex-direction: column; align-items: flex-end; min-width: 0; }
  .lp-gsd-u-turn { display: flex; align-items: center; gap: 4px; padding-top: 10px; }
  .lp-gsd-box-strip { display: inline-flex; flex-wrap: nowrap; align-items: stretch; justify-content: flex-end; }
  .lp-gsd-wbox-wrap { display: flex; flex-direction: column; align-items: center; width: 43px; flex: 0 1 43px; min-width: 30px; }
  .lp-gsd-wbox-wp { font-size: 7.5px; font-weight: 700; color: #42526e; height: 10px; line-height: 10px; text-align: center; }
  .lp-gsd-wbox { width: 100%; min-height: 36px; border: 1.2px solid #172b4d; border-right-width: 0; background: #ffffff; display: flex; flex-direction: column; justify-content: space-between; align-items: center; padding: 2px 1.5px; text-align: center; }
  .lp-gsd-wbox-wrap:last-child .lp-gsd-wbox, .lp-gsd-wbox.lp-gsd-wbox-solo { border-right-width: 1.2px; }
  .lp-gsd-wbox.coupled { background: #f3f0ff; }
  .lp-gsd-wbox.swapped { background: #e6fcff; }
  .lp-gsd-wbox.down { background: #ffebe6; border-color: #bf2600; }
  .lp-gsd-wbox.empty-pad { background: #dfe1e6; }
  .lp-gsd-wbox.table-end { background: #ebecf0; font-weight: 900; justify-content: center; }
  .lp-gsd-wbox-mc { font-size: 7.8px; font-weight: 900; color: #091e42; line-height: 1.05; }
  .lp-gsd-wbox-op { font-size: 6.8px; font-weight: 700; color: #403294; line-height: 1.05; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .lp-gsd-wbox-sq { font-size: 8px; font-weight: 900; color: #172b4d; line-height: 1.05; }
  .lp-gsd-flow-arrow { width: 100%; display: flex; align-items: center; justify-content: flex-end; gap: 4px; font-size: 7.8px; font-weight: 800; color: #172b4d; margin: 2px 0; white-space: nowrap; }
  .lp-gsd-arrow-line { flex: 1 1 auto; height: 1.2px; background: #172b4d; max-width: 280px; }
  .lp-gsd-mdetails-wrap { break-inside: avoid; page-break-inside: avoid; margin-top: 5px; }
  .lp-gsd-mdetails-hdr { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 2px; }
  .lp-gsd-mdetails-badge { border: 1.5px solid #172b4d; padding: 1.5px 12px; font-weight: 900; font-size: 8.5px; text-decoration: underline; background: #ebecf0; }
  .lp-gsd-mdetails-tbl { width: 100%; border-collapse: collapse; border: 1.5px solid #172b4d; font-size: 8px; table-layout: fixed; }
  .lp-gsd-mdetails-tbl th, .lp-gsd-mdetails-tbl td { border: 1px solid #172b4d; padding: 2px 2px; text-align: center !important; }
  .lp-gsd-mdetails-tbl th { background: #dfe1e6; font-weight: 800; }
  .lp-gsd-mdetails-tbl td { font-weight: 900; background: #fff; }
  .lp-gsd-sign-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-top: 5px; padding-top: 2px; font-size: 8px; color: #172b4d; break-inside: avoid; page-break-inside: avoid; }
  @page { size: A4 portrait; margin: 5mm; }
  @media print { body { padding: 0; margin: 0; } .lp-no-print { display: none !important; } }
`;

const MACHINE_DETAIL_COLUMNS = [
  'SNLS',
  'DNLS',
  'ZZAG',
  'OL1N',
  'OL2N',
  'FLSC',
  'BTMC',
  'NLSC',
  'QC',
  'MANU',
  'TABLE',
];

const FloorSheetDialog = forwardRef(function FloorSheetDialog({ data }, ref) {
  const [sheetMode, setSheetMode] = useState('after');
  const dialogElRef = useRef(null);

  const setDialogRef = useCallback(
    (node) => {
      dialogElRef.current = node;
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [ref]
  );

  const computed = useMemo(() => {
    if (!data) return null;

    const {
      activeLine,
      currency,
      po,
      payroll,
      shocks = [],
      baseline,
      naiveFix,
      supervisorFix,
      rebalancePreview,
      gsdBaseline,
      gsdAfter,
    } = data;

    const fx = payroll.fxLkrPerUsd;
    const plan = rebalancePreview.plan;

    const supTier = supervisorFix || plan.supervisorFix || null;
    const naiveTier = naiveFix || plan.naiveFix || null;

    let viewLine = plan.after.line;
    let viewSim = plan.after.sim;
    let viewCapMap = plan.after.capacity?.perOperation || {};
    let viewEcon = rebalancePreview.afterEconomics;
    let viewPoRisk = rebalancePreview.afterPoRisk;
    let viewGsd = gsdAfter || gsdBaseline;
    let editionLabel = 'LINEPULSE REBALANCED';

    if (sheetMode === 'supervisor' && supTier) {
      viewLine = plan.supervisorFix?.line || supTier.line || activeLine;
      viewSim = supTier.sim;
      viewCapMap = (supTier.capacity && supTier.capacity.perOperation) || {};
      viewEcon = supTier.economics || rebalancePreview.afterEconomics;
      viewPoRisk = supTier.poRisk || rebalancePreview.afterPoRisk;
      viewGsd = gsdBaseline;
      editionLabel = 'SUPERVISOR RULE';
    } else if (sheetMode === 'before') {
      viewLine = activeLine;
      viewSim = baseline.sim;
      viewCapMap = (baseline.capacity && baseline.capacity.perOperation) || {};
      viewEcon = baseline.economics;
      viewPoRisk = baseline.poRisk;
      viewGsd = gsdBaseline;
      editionLabel = 'RAW BASELINE';
    }

    const downSet = new Set(shocks.filter((s) => s.type === 'MACHINE_DOWN').map((s) => s.machineId));
    const absentSet = new Set(shocks.filter((s) => s.type === 'ABSENT').map((s) => s.operatorId));

    const opNameById = new Map(viewLine.operators.map((o) => [o.id, o.name]));
    const ops = viewLine.style.operations;
    const seqByOpId = new Map(ops.map((o, i) => [o.id, o.seqNo ?? i + 1]));
    const opById = new Map(ops.map((o, i) => [o.id, { ...o, displaySeq: o.seqNo ?? i + 1 }]));

    const activeAssigns = viewLine.assignments.filter((a) => !absentSet.has(a.operatorId));

    const opSeqsByWorker = new Map();
    for (const a of activeAssigns) {
      const sq = seqByOpId.get(a.operationId);
      const list = opSeqsByWorker.get(a.operatorId) || [];
      if (sq && !list.includes(sq)) list.push(sq);
      opSeqsByWorker.set(a.operatorId, list);
    }

    const totalSmv = ops.reduce((sum, o) => sum + o.smvMin, 0);
    const presentMo = viewLine.operators.filter((o) => !absentSet.has(o.id)).length;
    const pitch = presentMo > 0 ? totalSmv / presentMo : viewGsd?.balancingTimeMin || 0.5;

    const actWpByOpId = new Map();
    const sheetRows = ops.map((op, idx) => {
      const sq = op.seqNo ?? idx + 1;
      const setup = inferSewingSetup(op, idx);
      const assigns = activeAssigns.filter((a) => a.operationId === op.id);
      const uniqueMachines = new Set(assigns.map((a) => a.machineId));
      const actWp = uniqueMachines.size;
      actWpByOpId.set(op.id, actWp);
      const calcWp = pitch > 0 ? op.smvMin / pitch : 0;
      const cap = viewCapMap[op.id];

      const workerLabels = assigns.map((a) => {
        const rawName = opNameById.get(a.operatorId) || a.operatorId;
        const cleanName = rawName.split(' (')[0];
        const shortM = a.machineId.replace(/^[a-z0-9-]+-M-/i, '').replace(/^M-/i, '');
        const share = a.share !== undefined ? a.share : 1;
        const allSqs = opSeqsByWorker.get(a.operatorId) || [];
        if (share < 0.999 || allSqs.length > 1) {
          const bundle10m = Math.max(2, Math.round((10 * share) / Math.max(0.05, op.smvMin)));
          const others = allSqs.filter((n) => n !== sq);
          return `${cleanName} [${shortM} · ${Math.round(share * 100)}% ↔SQ${others.join(',')} · ~${bundle10m}pcs/10m]`;
        }
        const swappedMove =
          sheetMode === 'after' &&
          plan.moves.some((mv) => mv.kind === 'MACHINE_SWAP' && mv.toMachineId === a.machineId);
        return `${cleanName} (${shortM}${swappedMove ? ' SPARE' : ''})`;
      });

      return {
        sq,
        desNo: setup.desNo,
        opId: op.id,
        name: op.name,
        spcm: setup.spcm,
        mcCode: setup.mcDisplay,
        bight: setup.bight,
        attachment: setup.attachment,
        smv: op.smvMin,
        calcWp,
        actWp,
        capPerHour: cap && Number.isFinite(cap.piecesPerHour) ? cap.piecesPerHour : 0,
        workersText: workerLabels.length > 0 ? workerLabels.join(' + ') : 'UNSTAFFED (0 CAP)',
      };
    });

    const assignsByMachine = new Map();
    for (const a of activeAssigns) {
      const list = assignsByMachine.get(a.machineId) || [];
      list.push(a);
      assignsByMachine.set(a.machineId, list);
    }

    const swappedMachineIds = new Set(
      plan.moves.filter((m) => m.kind === 'MACHINE_SWAP' && m.toMachineId).map((m) => m.toMachineId)
    );

    const allSeats = viewLine.machines.map((m, rawIdx) => {
      const mAssigns = assignsByMachine.get(m.id) || [];
      const isDown = downSet.has(m.id);
      const seenOps = new Set();
      const seatOps = [];
      for (const a of mAssigns) {
        const op = opById.get(a.operationId);
        if (op && !seenOps.has(op.id)) {
          seenOps.add(op.id);
          seatOps.push(op);
        }
      }
      seatOps.sort((x, y) => x.displaySeq - y.displaySeq);
      const minSeq = seatOps.length > 0 ? seatOps[0].displaySeq : 900 + rawIdx;
      const mcNorm = normalizeGsdMachineCode(m.machineCode, m.type);

      const workerShort = Array.from(new Set(mAssigns.map((a) => a.operatorId))).map((wId) => {
        const fullName = opNameById.get(wId) || wId;
        const firstName = fullName.split(/[\s(]/)[0];
        const allSqs = opSeqsByWorker.get(wId) || [];
        return allSqs.length > 1 ? `${firstName}↔` : firstName;
      });
      const isCoupled = mAssigns.some(
        (a) => (a.share !== undefined && a.share < 0.999) || (opSeqsByWorker.get(a.operatorId) || []).length > 1
      );

      const sqLabel = seatOps.length > 0 ? seatOps.map((o) => o.displaySeq).join(' ') : isDown ? 'DOWN' : 'FREE';
      const wpHeader =
        seatOps.length > 0 ? Math.max(...seatOps.map((o) => actWpByOpId.get(o.id) || 1)) : 0;

      return {
        machineId: m.id,
        shortId: m.id.replace(/^[a-z0-9-]+-M-/i, '').replace(/^M-/i, ''),
        mcNorm,
        isDown,
        isSwapped: sheetMode === 'after' && swappedMachineIds.has(m.id),
        isCoupled,
        minSeq,
        seatOps,
        sqLabel,
        wpHeader,
        workerTag: workerShort.join('+'),
      };
    });

    const activeUSeats = allSeats
      .filter((s) => s.seatOps.length > 0)
      .sort((a, b) => a.minSeq - b.minSeq);
    const supportPoolSeats = allSeats.filter((s) => s.seatOps.length === 0);

    let uTop = [];
    let uTurn = null;
    let uBottom = [];
    if (activeUSeats.length <= 4) {
      uTop = activeUSeats;
    } else {
      const half = Math.ceil((activeUSeats.length - 1) / 2);
      uTop = activeUSeats.slice(0, half);
      uTurn = activeUSeats[half] || null;
      uBottom = activeUSeats.slice(half + 1).reverse();
    }

    // Exact 1-to-1 Machine Details tally matching every active workplace box on the U-line
    const tally = Object.fromEntries(MACHINE_DETAIL_COLUMNS.map((c) => [c, 0]));
    for (const s of activeUSeats) {
      if (tally[s.mcNorm] !== undefined) {
        tally[s.mcNorm] += 1;
      } else {
        tally.SNLS += 1;
      }
    }
    const totalMachineCount = Object.values(tally).reduce((acc, v) => acc + v, 0);

    const smvValues = ops.map((o) => o.smvMin);
    const smvVariation =
      smvValues.length > 0 ? Math.max(...smvValues) - Math.min(...smvValues) : 0;

    const shockSummary =
      shocks.length === 0
        ? 'Nominal Shift (No active shocks)'
        : shocks
            .map((s) =>
              s.type === 'MACHINE_DOWN'
                ? `${s.machineId} DOWN`
                : s.type === 'ABSENT'
                  ? `${(opNameById.get(s.operatorId) || s.operatorId).split(' (')[0]} ABSENT`
                  : `${s.operationId} REWORK`
            )
            .join(', ');

    const mcChangeMoves = plan.moves
      .filter((m) => m.kind === 'MACHINE_SWAP')
      .map((m) => `${m.fromMachineId || 'Down'} → ${m.toMachineId}`)
      .join('; ');

    const placeChangeMoves = plan.moves
      .filter((m) => m.kind === 'REASSIGN' || m.kind === 'SWAP')
      .map((m) => `${(opNameById.get(m.operatorId) || m.operatorId).split(' ')[0]} (${m.kind})`)
      .join('; ');

    const coupledWorkersSummary = Array.from(opSeqsByWorker.entries())
      .filter(([, sqs]) => sqs.length > 1)
      .map(([wId, sqs]) => `${(opNameById.get(wId) || wId).split(' ')[0]}: SQ ${sqs.join('↔')}`)
      .join('; ');

    const naiveRate = naiveTier ? naiveTier.sim.outputPerHour.toFixed(1) : baseline.sim.outputPerHour.toFixed(1);
    const supRate = supTier ? supTier.sim.outputPerHour.toFixed(1) : baseline.sim.outputPerHour.toFixed(1);
    const benchmarkLine = `Raw ${baseline.sim.outputPerHour.toFixed(1)} → Naive ${naiveRate} → Sup ${supRate} → LinePulse ${plan.after.sim.outputPerHour.toFixed(1)} pcs/h`;

    const now = new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    const printingDate = `${pad2(now.getDate())}/${pad2(now.getMonth() + 1)}/${now.getFullYear()} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;

    return {
      currency,
      po,
      fx,
      plan,
      viewLine,
      viewSim,
      viewEcon,
      viewPoRisk,
      viewGsd,
      editionLabel,
      itemType: inferGarmentItemType(viewLine.style.name, viewLine.style.styleId),
      totalSmv,
      presentMo,
      pitch,
      smvVariation,
      sheetRows,
      activeUSeats,
      supportPoolSeats,
      uTop,
      uTurn,
      uBottom,
      tally,
      totalMachineCount,
      shockSummary,
      mcChangeMoves: mcChangeMoves || '—',
      placeChangeMoves: placeChangeMoves || '—',
      coupledWorkersSummary: coupledWorkersSummary || '—',
      benchmarkLine,
      printingDate,
      hasSupervisorTier: Boolean(supTier),
      supRateDisplay: supRate,
    };
  }, [data, sheetMode]);

  const hasData = Boolean(computed);

  useEffect(() => {
    const dlg = dialogElRef.current;
    if (!dlg || typeof document === 'undefined') return undefined;

    const syncOpenClass = () => {
      const isOpen = Boolean(dlg.open || dlg.hasAttribute('open'));
      document.body.classList.toggle('lp-floorsheet-open', isOpen);
    };

    syncOpenClass();
    const observer = new MutationObserver(syncOpenClass);
    observer.observe(dlg, { attributes: true, attributeFilter: ['open'] });
    dlg.addEventListener('close', syncOpenClass);

    return () => {
      observer.disconnect();
      dlg.removeEventListener('close', syncOpenClass);
      document.body.classList.remove('lp-floorsheet-open');
    };
  }, [hasData]);

  if (!computed) return null;

  const {
    currency,
    po,
    fx,
    plan,
    viewLine,
    viewSim,
    viewEcon,
    viewPoRisk,
    viewGsd,
    editionLabel,
    itemType,
    totalSmv,
    presentMo,
    pitch,
    smvVariation,
    sheetRows,
    activeUSeats,
    supportPoolSeats,
    uTop,
    uTurn,
    uBottom,
    tally,
    totalMachineCount,
    shockSummary,
    mcChangeMoves,
    placeChangeMoves,
    coupledWorkersSummary,
    benchmarkLine,
    printingDate,
    hasSupervisorTier,
    supRateDisplay,
  } = computed;

  const closeDialog = () => {
    if (typeof document !== 'undefined') {
      document.body.classList.remove('lp-floorsheet-open');
    }
    const dlg = dialogElRef.current;
    if (!dlg) return;
    if (typeof dlg.close === 'function' && dlg.open) {
      dlg.close();
    } else {
      dlg.removeAttribute('open');
    }
  };

  const handleExportCsv = () => {
    const header = [
      'SQ_NO',
      'DES_NO',
      'OPERATION_DESCRIPTION',
      'SPCM',
      'MC_TYPE',
      'BIGHT_MM',
      'ATTACHMENTS',
      'SMV_MIN',
      'CALC_WP',
      'ACT_WP',
      'CAP_PCS_PER_HR',
      'REMARKS_OPERATOR_COUPLE_RULE',
    ];
    const lines = [
      `# LinePulse GSD Operation Breakdown & U-Line Floor Sheet (${editionLabel})`,
      `# Style: ${viewLine.style.name} (${viewLine.style.styleId}) | Item: ${itemType} | Export PO: ${po.id} (Cutoff ${po.cutoffDate} - ${viewPoRisk.status})`,
      `# Total SMV: ${totalSmv.toFixed(3)} min | Pitch: ${pitch.toFixed(2)} min | Operators (Mo): ${presentMo} | Active Workplaces: ${activeUSeats.length} | Simulated: ${viewSim.outputPerHour.toFixed(1)} pcs/h | Currency: ${currency}`,
      header.join(','),
      ...sheetRows.map((r) =>
        [
          r.sq,
          escapeCsv(r.desNo),
          escapeCsv(r.name),
          escapeCsv(r.spcm),
          escapeCsv(r.mcCode),
          escapeCsv(r.bight),
          escapeCsv(r.attachment),
          r.smv.toFixed(3),
          r.calcWp.toFixed(2),
          r.actWp || '',
          r.capPerHour.toFixed(1),
          escapeCsv(r.workersText),
        ].join(',')
      ),
      `TOTAL,,,,,,,"${totalSmv.toFixed(3)}","${presentMo}","${activeUSeats.length}","${viewSim.outputPerHour.toFixed(1)}","${escapeCsv(benchmarkLine)}"`,
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LinePulse-GSD-Sheet-${viewLine.style.styleId}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handlePrint = () => {
    try {
      if (typeof document !== 'undefined') {
        document.body.classList.add('lp-floorsheet-open');
      }
      window.print();
    } catch {
      // Fallback available via Printable A4 HTML button
    }
  };

  const handleDownloadPrintableHtml = () => {
    const sheetEl = document.getElementById('lp-printable-floor-sheet');
    if (!sheetEl) return;
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>GSD Operation Breakdown Sheet — ${viewLine.style.styleId}</title><style>${STANDALONE_PRINT_CSS}</style></head><body onload="window.print()">${sheetEl.innerHTML}</body></html>`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LinePulse-Printable-A4-GSD-${viewLine.style.styleId}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const supportDisplayCells = [...supportPoolSeats];
  while (supportDisplayCells.length < 4) {
    supportDisplayCells.push({ emptyPad: true, key: `pad-${supportDisplayCells.length}` });
  }

  const renderWorkplaceBox = (seat, isSolo = false) => {
    const cls = [
      'lp-gsd-wbox',
      isSolo ? 'lp-gsd-wbox-solo' : '',
      seat.isDown ? 'down' : seat.isCoupled ? 'coupled' : seat.isSwapped ? 'swapped' : '',
    ]
      .filter(Boolean)
      .join(' ');
    return (
      <div key={seat.machineId} className="lp-gsd-wbox-wrap" title={`${seat.machineId} (${seat.mcNorm}) — SQ ${seat.sqLabel}`}>
        <div className="lp-gsd-wbox-wp">{seat.wpHeader > 0 ? seat.wpHeader : ''}</div>
        <div className={cls}>
          <div className="lp-gsd-wbox-mc">{seat.mcNorm}</div>
          {seat.workerTag && <div className="lp-gsd-wbox-op">{seat.workerTag}</div>}
          <div className="lp-gsd-wbox-sq">{seat.sqLabel}</div>
        </div>
      </div>
    );
  };

  const sheetInnerMarkup = (
    <>
      {/* Crisp Single-Line Top Industrial Brand Bar */}
      <div className="lp-gsd-brandbar">
          <span>LINEPULSE · GSD INDUSTRIAL ENGINEERING SHEET</span>
          <span>
            {editionLabel} · {po.id} ({viewPoRisk.status})
          </span>
        </div>

        {/* 3-Column GSD Header Block */}
        <div className="lp-gsd-hdr-grid">
          <div className="lp-gsd-hdr-col">
            <div className="lp-gsd-kv-row">
              <strong>STYLE NO:</strong>
              <span>
                <strong>{viewLine.style.styleId.toUpperCase()}</strong> (
                {viewLine.style.name.replace(new RegExp(`^${viewLine.style.styleId}\\s*[—-]\\s*`, 'i'), '')})
              </span>
            </div>
            <div className="lp-gsd-kv-row">
              <strong>EXPORT PO / QTY:</strong>
              <span>
                {po.id} · {po.quantity} PCS (Rem: {Math.max(0, po.quantity - po.completedQty)})
              </span>
            </div>
            <div className="lp-gsd-kv-row">
              <strong>VESSEL CUTOFF:</strong>
              <span>
                {po.cutoffDate} · <strong>{viewPoRisk.status}</strong>
              </span>
            </div>
          </div>

          <div className="lp-gsd-hdr-col lp-gsd-hdr-center">
            <div className="lp-gsd-hdr-title">OPERATION BREAKDOWN SHEET</div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', marginTop: '2px' }}>
              <svg width="76" height="20" viewBox="0 0 76 20" aria-hidden="true">
                <polygon points="2,10 16,2 20,10 16,18" fill="#172b4d" />
                <text x="22" y="14.5" fontFamily="Arial, sans-serif" fontWeight="900" fontSize="13.5" fill="#091e42">
                  GSD
                </text>
              </svg>
              <span style={{ fontSize: '8px', fontWeight: 700, color: '#42526e' }}>
                General Sewing Data
              </span>
            </div>
          </div>

          <div className="lp-gsd-hdr-col">
            <div className="lp-gsd-kv-row">
              <strong>ITEM:</strong>
              <span>
                <strong>{itemType}</strong>
              </span>
            </div>
            <div className="lp-gsd-kv-row">
              <strong>SIMULATED OUTPUT:</strong>
              <span>
                <strong>{viewSim.outputPerHour.toFixed(1)} pcs/h</strong> ({viewSim.totalOutput} pcs/shift)
              </span>
            </div>
            <div className="lp-gsd-kv-row">
              <strong>UNIT LABOUR ({currency}):</strong>
              <span>
                {formatMoney(viewEcon.labourCostPerPieceLKR, currency, fx)} · Bonus:{' '}
                {formatMoney(viewEcon.teamIncentivePoolLKR, currency, fx)}
              </span>
            </div>
          </div>
        </div>

        {/* Main GSD Operation Breakdown Table */}
        <table className="lp-gsd-ob-table">
          <thead>
            <tr>
              <th style={{ width: '28px' }}>SQ.<br />NO</th>
              <th style={{ width: '34px' }}>DES.<br />NO</th>
              <th>OPERATION DESCRIPTION</th>
              <th style={{ width: '32px' }}>SPCM</th>
              <th style={{ width: '40px' }}>M/C<br />TYPE</th>
              <th style={{ width: '34px' }}>BIGHT</th>
              <th style={{ width: '132px' }}>ATTACHMENT(S)</th>
              <th style={{ width: '42px' }}>SMV</th>
              <th style={{ width: '40px' }}>CALC<br />W/P</th>
              <th style={{ width: '36px' }}>ACT.<br />W/P</th>
              <th>REMARKS (OPERATOR &amp; COUPLE O:P RULE)</th>
            </tr>
          </thead>
          <tbody>
            {sheetRows.map((r) => (
              <tr key={r.opId}>
                <td className="lp-gsd-num">
                  <strong>{r.sq}</strong>
                </td>
                <td className="lp-gsd-num" style={{ color: '#42526e' }}>
                  {r.desNo}
                </td>
                <td>{r.name}</td>
                <td className="lp-gsd-num">{r.spcm}</td>
                <td className="lp-gsd-num">
                  <strong>{r.mcCode}</strong>
                </td>
                <td className="lp-gsd-num">{r.bight}</td>
                <td style={{ fontSize: '8px', color: '#172b4d' }}>{r.attachment}</td>
                <td className="lp-gsd-num">{r.smv.toFixed(3)}</td>
                <td className="lp-gsd-num">{r.calcWp.toFixed(2)}</td>
                <td className="lp-gsd-num">
                  <strong>{r.actWp > 0 ? r.actWp : ''}</strong>
                </td>
                <td style={{ fontSize: '8.2px' }}>{r.workersText}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={7} style={{ textAlign: 'center', letterSpacing: '0.06em' }}>
                TOTAL
              </td>
              <td className="lp-gsd-num">{totalSmv.toFixed(3)}</td>
              <td className="lp-gsd-num">{presentMo}</td>
              <td className="lp-gsd-num">{activeUSeats.length}</td>
              <td style={{ fontSize: '8.3px' }}>
                Simulated: {viewSim.outputPerHour.toFixed(1)} pcs/h ({viewSim.totalOutput} pcs / {viewLine.shiftMinutes}m shift)
              </td>
            </tr>
          </tfoot>
        </table>

        {/* 3-Panel Middle GSD Summary Band: BALANCING DETAILS | COMMENT | TARGET. Pcs */}
        <div className="lp-gsd-mid-band">
          <div className="lp-gsd-panel">
            <div className="lp-gsd-panel-hd">BALANCING DETAILS</div>
            <table className="lp-gsd-mini-tbl">
              <tbody>
                <tr>
                  <td><strong>BALANCING TIME (PITCH)</strong></td>
                  <td className="lp-gsd-num"><strong>{pitch.toFixed(2)}</strong></td>
                </tr>
                <tr>
                  <td><strong>NO. OF OPERATORS (Mo)</strong></td>
                  <td className="lp-gsd-num">
                    <strong>{presentMo}</strong> / {viewLine.operators.length}
                  </td>
                </tr>
                <tr>
                  <td><strong>NO. OF WORK PLACE</strong></td>
                  <td className="lp-gsd-num">
                    <strong>{activeUSeats.length}</strong> / {viewLine.machines.length}
                  </td>
                </tr>
                <tr>
                  <td><strong>LINE EFFICIENCY / WAIT</strong></td>
                  <td className="lp-gsd-num">
                    {viewSim.lineEfficiencyPct.toFixed(1)}% · Wait {viewSim.operatorWaitPct.toFixed(1)}%
                  </td>
                </tr>
                <tr>
                  <td><strong>SMV VARIATION</strong></td>
                  <td className="lp-gsd-num">{smvVariation.toFixed(3)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="lp-gsd-panel">
            <div className="lp-gsd-panel-hd" style={{ textAlign: 'center' }}>
              COMMENT &amp; LINEPULSE REBALANCE LOG
            </div>
            <table className="lp-gsd-mini-tbl">
              <tbody>
                <tr>
                  <td style={{ width: '116px' }}><strong>DISRUPTION SHOCKS:</strong></td>
                  <td>{shockSummary}</td>
                </tr>
                <tr>
                  <td><strong>M/C CHANGE L/O OP:</strong></td>
                  <td>{mcChangeMoves}</td>
                </tr>
                <tr>
                  <td><strong>PLACE CHANGE L/O OP:</strong></td>
                  <td>{placeChangeMoves}</td>
                </tr>
                <tr>
                  <td><strong>COUPLE L/O OP:</strong></td>
                  <td><strong>{coupledWorkersSummary}</strong></td>
                </tr>
                <tr>
                  <td><strong>4-TIER BENCHMARK:</strong></td>
                  <td><strong>{benchmarkLine}</strong></td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="lp-gsd-panel">
            <div className="lp-gsd-panel-hd">TARGET. Pcs</div>
            <table className="lp-gsd-mini-tbl">
              <thead>
                <tr>
                  <th className="lp-gsd-num">Mo</th>
                  <th className="lp-gsd-num">120%</th>
                  <th className="lp-gsd-num lp-gsd-target-100">100%</th>
                  <th className="lp-gsd-num">80%</th>
                  <th className="lp-gsd-num">70%</th>
                </tr>
              </thead>
              <tbody>
                {(viewGsd?.targetRows || []).map((tr, i) => {
                  const moVal = tr.manpower ?? tr.operators ?? presentMo - i;
                  return (
                    <tr key={moVal}>
                      <td className="lp-gsd-num"><strong>{moVal}</strong></td>
                      <td className="lp-gsd-num">{tr.pct120}</td>
                      <td className="lp-gsd-num lp-gsd-target-100">{tr.pct100}</td>
                      <td className="lp-gsd-num">{tr.pct80}</td>
                      <td className="lp-gsd-num">{tr.pct70}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Side-by-Side Shop-Floor Schematic: SUPPORT MODULE (left) + Geometrically Locked U-Line MACHINE LAY OUT (right) */}
        <div className="lp-gsd-layout-band">
          <div>
            <div className="lp-gsd-layout-sec-ttl">SUPPORT MODULE / STANDBY</div>
            <div className="lp-gsd-support-col">
              <div className="lp-gsd-box-strip" style={{ justifyContent: 'flex-start' }}>
                {supportDisplayCells.map((cell) =>
                  cell.emptyPad ? (
                    <div key={cell.key} className="lp-gsd-wbox-wrap" style={{ width: '38px', flex: '0 0 38px' }}>
                      <div className="lp-gsd-wbox-wp">&nbsp;</div>
                      <div className="lp-gsd-wbox empty-pad">&nbsp;</div>
                    </div>
                  ) : (
                    <div key={cell.machineId} className="lp-gsd-wbox-wrap" style={{ width: '44px', flex: '0 0 44px' }}>
                      <div className="lp-gsd-wbox-wp">{cell.isDown ? '0' : 'SB'}</div>
                      <div className={`lp-gsd-wbox ${cell.isDown ? 'down' : ''}`}>
                        <div className="lp-gsd-wbox-mc">{cell.mcNorm}</div>
                        <div className="lp-gsd-wbox-op">{cell.shortId}</div>
                        <div className="lp-gsd-wbox-sq">{cell.isDown ? 'DOWN' : 'FREE'}</div>
                      </div>
                    </div>
                  )
                )}
              </div>
              <div className="lp-gsd-flow-arrow" style={{ justifyContent: 'center' }}>
                <span className="lp-gsd-arrow-line" />
                <span>►</span>
              </div>
            </div>
          </div>

          <div>
            <div className="lp-gsd-layout-sec-ttl">MACHINE LAY OUT (CLOCKWISE U-SHAPED SEWING LINE)</div>

            <div className="lp-gsd-u-grid">
              <div className="lp-gsd-u-legs">
                {/* Top U-Leg (Left -> Right flush to Turn bend) */}
                <div className="lp-gsd-box-strip">
                  {uTop.map((seat) => renderWorkplaceBox(seat, false))}
                </div>

                <div className="lp-gsd-flow-arrow">
                  <span>CUT IN</span>
                  <span className="lp-gsd-arrow-line" />
                  <span>►</span>
                </div>

                {uBottom.length > 0 && (
                  <>
                    <div className="lp-gsd-flow-arrow">
                      <span>◄</span>
                      <span className="lp-gsd-arrow-line" />
                      <span>RETURN TO PACK</span>
                    </div>

                    {/* Bottom Return Leg (Right -> Left ending at DISPATCH TABLE chute) */}
                    <div className="lp-gsd-box-strip">
                      <div className="lp-gsd-wbox-wrap">
                        <div className="lp-gsd-wbox-wp">&nbsp;</div>
                        <div className="lp-gsd-wbox table-end" title="End-of-line inspection & packing dispatch table">
                          <div className="lp-gsd-wbox-mc">OUT</div>
                          <div className="lp-gsd-wbox-op">PACK</div>
                        </div>
                      </div>
                      {uBottom.map((seat) => renderWorkplaceBox(seat, false))}
                    </div>
                  </>
                )}
              </div>

              {/* Right Turn Bend Box locked directly beside Top & Bottom right edges */}
              {uTurn && (
                <div className="lp-gsd-u-turn">
                  <div style={{ fontSize: '9px', fontWeight: 900, color: '#172b4d', lineHeight: 1.05, textAlign: 'center' }}>
                    ┐<br />│<br />▼<br />┘
                  </div>
                  {renderWorkplaceBox(uTurn, true)}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Bottom Mechanic MACHINE DETAILS Tally Table + Printing Date */}
        <div className="lp-gsd-mdetails-wrap">
          <div className="lp-gsd-mdetails-hdr">
            <div className="lp-gsd-mdetails-badge">MACHINE DETAILS</div>
            <div style={{ fontSize: '8.8px', fontWeight: 700, color: '#172b4d' }}>
              Printing date =&nbsp;&nbsp;<strong>{printingDate}</strong>
            </div>
          </div>
          <table className="lp-gsd-mdetails-tbl">
            <thead>
              <tr>
                {MACHINE_DETAIL_COLUMNS.map((mc) => (
                  <th key={mc}>{mc}</th>
                ))}
                <th>TOTAL</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                {MACHINE_DETAIL_COLUMNS.map((mc) => (
                  <td key={mc}>{tally[mc]}</td>
                ))}
                <td style={{ background: '#ebecf0' }}>{totalMachineCount}</td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Industrial Sign-Off Row */}
        <div className="lp-gsd-sign-row">
          <div>
            <strong>PREPARED BY (IE):</strong>
            <div style={{ marginTop: '12px', borderBottom: '1px solid #42526e' }} />
          </div>
          <div>
            <strong>LINE SUPERVISOR SIGN-OFF:</strong>
            <div style={{ marginTop: '12px', borderBottom: '1px solid #42526e' }} />
          </div>
          <div>
            <strong>LINE MECHANIC (M/C SETUP):</strong>
            <div style={{ marginTop: '12px', borderBottom: '1px solid #42526e' }} />
          </div>
          <div>
            <strong>IN-LINE QC VERIFIED:</strong>
            <div style={{ marginTop: '12px', borderBottom: '1px solid #42526e' }} />
          </div>
        </div>
    </>
  );

  return (
    <>
      <dialog
        ref={setDialogRef}
        className="lp-modal lp-floorsheet-modal lp-no-print"
        aria-labelledby="lp-floorsheet-title"
        onClick={(e) => {
          if (e.target === e.currentTarget) closeDialog();
        }}
      >
        <div className="lp-glossary-head lp-no-print">
          <div>
            <h2 id="lp-floorsheet-title" className="lp-glossary-title">
              GSD Operation Breakdown &amp; U-Line Machine Layout Sheet
            </h2>
            <p className="lp-glossary-sub">
              Single-page A4 industrial sheet with SPCM/Bight/Attachments, Target. Pcs matrix, clockwise U-Line{' '}
              <strong>MACHINE LAY OUT</strong>, and Mechanic <strong>MACHINE DETAILS</strong> tally.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
            <select
              className="lp-select"
              value={sheetMode}
              aria-label="Select floor sheet tier"
              onChange={(e) => setSheetMode(e.target.value)}
            >
              <option value="after">LinePulse Rebalanced ({plan.after.sim.outputPerHour.toFixed(1)} pcs/h)</option>
              {hasSupervisorTier && <option value="supervisor">Supervisor Rule ({supRateDisplay} pcs/h)</option>}
              <option value="before">Raw Shock Baseline</option>
            </select>
            <button type="button" className="lp-btn lp-btn-primary" onClick={handlePrint}>
              Print / Save PDF
            </button>
            <button type="button" className="lp-btn" onClick={handleDownloadPrintableHtml}>
              Printable A4 HTML
            </button>
            <button type="button" className="lp-btn" onClick={handleExportCsv}>
              Export CSV
            </button>
            <button type="button" className="lp-btn" onClick={closeDialog}>
              Close ×
            </button>
          </div>
        </div>

        <div className="lp-glossary-body" id="lp-printable-floor-sheet">
          {sheetInnerMarkup}
        </div>
      </dialog>
      {typeof document !== 'undefined' &&
        ReactDOM.createPortal(
          <div className="lp-print-portal-sheet" aria-hidden="true">
            {sheetInnerMarkup}
          </div>,
          document.body
        )}
    </>
  );
});

export default FloorSheetDialog;
