import React, { forwardRef } from 'react';
import { formatMoney } from './formatUtils';

function escapeCsv(val) {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

const FloorSheetDialog = forwardRef(function FloorSheetDialog({ data }, ref) {
  if (!data) return null;

  const {
    activeLine,
    currency,
    po,
    payroll,
    rebalancePreview,
    gsdBaseline,
    gsdAfter,
  } = data;

  const fx = payroll.fxLkrPerUsd;
  const plan = rebalancePreview.plan;
  const afterLine = plan.after.line;
  const afterSim = plan.after.sim;
  const afterEcon = rebalancePreview.afterEconomics;
  const afterPoRisk = rebalancePreview.afterPoRisk;
  const gsd = gsdAfter || gsdBaseline;

  const opNameById = new Map(afterLine.operators.map((o) => [o.id, o.name]));
  const machineCodeById = new Map(afterLine.machines.map((m) => [m.id, m.machineCode || m.type]));
  const ops = afterLine.style.operations;
  const seqByOpId = new Map(ops.map((o, i) => [o.id, o.seqNo ?? i + 1]));

  // Map coupled operators -> all sequence numbers they cover
  const opSeqsByWorker = new Map();
  for (const a of afterLine.assignments) {
    const sq = seqByOpId.get(a.operationId);
    const list = opSeqsByWorker.get(a.operatorId) || [];
    if (sq && !list.includes(sq)) list.push(sq);
    opSeqsByWorker.set(a.operatorId, list);
  }

  const capMap = (plan.after.capacity && plan.after.capacity.perOperation) || {};

  const sheetRows = ops.map((op, idx) => {
    const sq = op.seqNo ?? idx + 1;
    const assigns = afterLine.assignments.filter((a) => a.operationId === op.id);
    const actWp = new Set(assigns.map((a) => a.machineId)).size;
    const calcWp = gsd && gsd.balancingTimeMin > 0 ? op.smvMin / gsd.balancingTimeMin : 0;
    const cap = capMap[op.id];

    const workerLabels = assigns.map((a) => {
      const wName = opNameById.get(a.operatorId) || a.operatorId;
      const mCode = machineCodeById.get(a.machineId) || a.machineId;
      const share = a.share !== undefined ? a.share : 1;
      const allSqs = opSeqsByWorker.get(a.operatorId) || [];
      if (share < 0.999 || allSqs.length > 1) {
        const bundle10m = Math.max(2, Math.round((10 * share) / Math.max(0.05, op.smvMin)));
        const others = allSqs.filter((n) => n !== sq);
        return `${wName} [${a.machineId} · ${Math.round(share * 100)}% ↔ SQ ${others.join(',')} · ~${bundle10m} pcs/10m]`;
      }
      return `${wName} [${a.machineId} · ${mCode}]`;
    });

    return {
      sq,
      opId: op.id,
      name: op.name,
      mcCode: op.machineCode || op.machineType,
      smv: op.smvMin,
      calcWp,
      actWp,
      capPerHour: cap && Number.isFinite(cap.piecesPerHour) ? cap.piecesPerHour : 0,
      workersText: workerLabels.length > 0 ? workerLabels.join(' + ') : 'UNSTAFFED',
    };
  });

  const closeDialog = () => {
    const dlg = ref && 'current' in ref ? ref.current : null;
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
      'OPERATION_DESCRIPTION',
      'MC_TYPE',
      'SMV_MIN',
      'CALC_WP',
      'ACT_WP',
      'CAP_PCS_PER_HR',
      'REBALANCED_OPERATOR_AND_COUPLE_RULE',
    ];
    const lines = [
      `# LinePulse GSD Operation Breakdown & Rebalanced U-Line Sheet`,
      `# Style: ${afterLine.style.name} (${afterLine.style.styleId}) | Export PO: ${po.id} (Cutoff ${po.cutoffDate} - ${afterPoRisk.status})`,
      `# Total SMV: ${gsd ? gsd.totalSmv.toFixed(3) : ''} min | Pitch: ${gsd ? gsd.balancingTimeMin.toFixed(2) : ''} min | Simulated Output: ${afterSim.outputPerHour.toFixed(1)} pcs/h | Currency: ${currency}`,
      header.join(','),
      ...sheetRows.map((r) =>
        [
          r.sq,
          escapeCsv(r.name),
          escapeCsv(r.mcCode),
          r.smv.toFixed(3),
          r.calcWp.toFixed(2),
          r.actWp,
          r.capPerHour.toFixed(1),
          escapeCsv(r.workersText),
        ].join(',')
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LinePulse-Floor-Sheet-${afterLine.style.styleId}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handlePrint = () => {
    try {
      window.print();
    } catch {
      // Fallback: download standalone printable HTML if iframe blocks window.print()
    }
  };

  const handleDownloadPrintableHtml = () => {
    const sheetEl = document.getElementById('lp-printable-floor-sheet');
    if (!sheetEl) return;
    const html = `<!doctype html><html><head><meta charset="utf-8"/><title>GSD Floor Sheet — ${afterLine.style.styleId}</title>
<style>
  body{font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;color:#091e42;margin:20px;font-size:11px;}
  h2{margin:0 0 4px;font-size:16px;}
  table{width:100%;border-collapse:collapse;margin-top:10px;}
  th,td{border:1px solid #8993a4;padding:4px 6px;text-align:left;font-size:10.5px;}
  th{background:#ebecf0;font-weight:700;text-transform:uppercase;}
  .lp-fs-meta{display:grid;grid-template-columns:repeat(6,1fr);gap:6px;margin:10px 0;}
  .lp-fs-kv{border:1px solid #8993a4;padding:5px 7px;border-radius:4px;}
  .lp-fs-kv-l{font-size:9px;color:#5e6c84;text-transform:uppercase;font-weight:700;}
  .lp-fs-kv-v{font-size:13px;font-weight:800;margin-top:2px;}
  @media print { button { display:none; } body { margin: 8mm; } }
</style></head><body onload="window.print()">${sheetEl.innerHTML}</body></html>`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LinePulse-Printable-A4-${afterLine.style.styleId}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <dialog
      ref={ref}
      className="lp-modal lp-floorsheet-modal"
      aria-labelledby="lp-floorsheet-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeDialog();
      }}
    >
      <div className="lp-glossary-head lp-no-print">
        <div>
          <h2 id="lp-floorsheet-title" className="lp-glossary-title">
            GSD Operation Breakdown &amp; Rebalanced U-Line Floor Sheet
          </h2>
          <p className="lp-glossary-sub">
            Ready-to-post supervisor balancing sheet with Couple O:P 10-minute bundle switch rules &amp;{' '}
            {currency} shift costing.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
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
        <div className="lp-fs-banner">
          <div>
            <div style={{ fontSize: '15px', fontWeight: 800 }}>
              OPERATION BREAKDOWN &amp; LINE BALANCING SHEET — {afterLine.style.name.toUpperCase()}
            </div>
            <div style={{ fontSize: '11px', color: '#42526e', marginTop: '2px' }}>
              STYLE CODE: <strong>{afterLine.style.styleId}</strong> · EXPORT PO: <strong>{po.id}</strong>{' '}
              (Qty {po.quantity} pcs · Cutoff {po.cutoffDate} · <strong>{afterPoRisk.status}</strong>) ·
              Generated via LinePulse on Atlassian Forge
            </div>
          </div>
          <div style={{ textAlign: 'right', fontSize: '11px' }}>
            <div>
              <strong>SIMULATED OUTPUT:</strong> {afterSim.outputPerHour.toFixed(1)} pcs/h (
              {afterSim.totalOutput} pcs/shift)
            </div>
            <div>
              <strong>UNIT LABOUR ({currency}):</strong>{' '}
              {formatMoney(afterEcon.labourCostPerPieceLKR, currency, fx)} ·{' '}
              <strong>BONUS POOL:</strong> {formatMoney(afterEcon.teamIncentivePoolLKR, currency, fx)}
            </div>
          </div>
        </div>

        {gsd && (
          <div className="lp-fs-meta">
            <div className="lp-fs-kv">
              <div className="lp-fs-kv-l">Total SMV</div>
              <div className="lp-fs-kv-v">{gsd.totalSmv.toFixed(3)} min</div>
            </div>
            <div className="lp-fs-kv">
              <div className="lp-fs-kv-l">Balancing Pitch</div>
              <div className="lp-fs-kv-v">{gsd.balancingTimeMin.toFixed(2)} min</div>
            </div>
            <div className="lp-fs-kv">
              <div className="lp-fs-kv-l">Present Operators (Mo)</div>
              <div className="lp-fs-kv-v">
                {gsd.manpower} / {afterLine.operators.length}
              </div>
            </div>
            <div className="lp-fs-kv">
              <div className="lp-fs-kv-l">Active Workplaces</div>
              <div className="lp-fs-kv-v">
                {gsd.activeWorkplaces} / {gsd.totalWorkplaces}
              </div>
            </div>
            <div className="lp-fs-kv">
              <div className="lp-fs-kv-l">Couple O:P Shared</div>
              <div className="lp-fs-kv-v">{gsd.coupledOperatorIds.length} Ops</div>
            </div>
            <div className="lp-fs-kv">
              <div className="lp-fs-kv-l">100% / 80% Target</div>
              <div className="lp-fs-kv-v">
                {gsd.targetRows[0] ? `${gsd.targetRows[0].pct100} / ${gsd.targetRows[0].pct80}` : '—'} pcs/h
              </div>
            </div>
          </div>
        )}

        <table className="lp-table lp-fs-table">
          <thead>
            <tr>
              <th>SQ</th>
              <th>Operation Description</th>
              <th>M/C Type</th>
              <th>SMV</th>
              <th>Calc W/P</th>
              <th>Act W/P</th>
              <th>Cap/h</th>
              <th>Assigned Operator(s), Workplace &amp; Couple O:P Bundle Switch Rule</th>
            </tr>
          </thead>
          <tbody>
            {sheetRows.map((r) => (
              <tr key={r.opId}>
                <td>
                  <strong>{r.sq}</strong>
                </td>
                <td>{r.name}</td>
                <td>
                  <code>{r.mcCode}</code>
                </td>
                <td>{r.smv.toFixed(3)}</td>
                <td>{r.calcWp.toFixed(2)}</td>
                <td>{r.actWp}</td>
                <td>{r.capPerHour.toFixed(1)}</td>
                <td>{r.workersText}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {plan.moves.length > 0 && (
          <div style={{ marginTop: '12px' }}>
            <div style={{ fontSize: '11px', fontWeight: 800, marginBottom: '4px', color: '#172b4d' }}>
              SUPERVISOR REBALANCE INSTRUCTIONS ({plan.moves.length} MOVES):
            </div>
            {plan.moves.map((m, i) => (
              <div
                key={`${m.operatorId}-${i}`}
                style={{ fontSize: '11px', padding: '3px 0', borderBottom: '1px dotted #dfe1e6' }}
              >
                <strong>
                  {i + 1}. [{m.kind}]
                </strong>{' '}
                {m.reason}
              </div>
            ))}
          </div>
        )}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, 1fr)',
            gap: '12px',
            marginTop: '16px',
            paddingTop: '10px',
            borderTop: '1px solid #c1c7d0',
            fontSize: '10px',
            color: '#42526e',
          }}
        >
          <div>
            <strong>INDUSTRIAL ENGINEER (IE):</strong>
            <div style={{ marginTop: '14px', borderBottom: '1px solid #8993a4' }} />
          </div>
          <div>
            <strong>LINE SUPERVISOR SIGN-OFF:</strong>
            <div style={{ marginTop: '14px', borderBottom: '1px solid #8993a4' }} />
          </div>
          <div>
            <strong>IN-LINE QC VERIFIED:</strong>
            <div style={{ marginTop: '14px', borderBottom: '1px solid #8993a4' }} />
          </div>
          <div>
            <strong>SHIFT / DATE STAMP:</strong>
            <div style={{ marginTop: '4px', fontWeight: 700, color: '#091e42' }}>
              {new Date().toISOString().slice(0, 10)} · {afterLine.shiftMinutes}m Shift
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
});

export default FloorSheetDialog;
