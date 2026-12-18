import React, { useRef, useState } from 'react';
import FloorSheetDialog from './FloorSheetDialog';
import { CURRENCY_OPTIONS, formatMoney, riskBadgeClass } from './formatUtils';
import InfoTip from './InfoTip';
import LinePulseLogo from './LinePulseLogo';

export default function IssuePanelView({
  data,
  siteUrl = '',
  busy,
  error,
  actionNotice,
  onSetCurrency,
  onPostPlan,
  onApplyRebalance,
  onPostHandover,
  onRefresh,
}) {
  const floorSheetRef = useRef(null);
  const [sheetMode, setSheetMode] = useState('after');
  const ctx = data.issueContext;

  const openSheet = (mode = 'after') => {
    setSheetMode(mode);
    const dlg = floorSheetRef.current;
    if (!dlg) return;
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute('open', '');
    }
  };

  if (!ctx) {
    return (
      <div className="lp-shell lp-issue-shell">
        <div className="lp-card">No Jira issue context detected. Open from a Jira work item.</div>
      </div>
    );
  }

  const issueKey = ctx.issueKey;
  const currency = data.currency || 'USD';
  const fx = data.payroll?.fxLkrPerUsd || 305;
  const extraRevenueLkr = Number(ctx.extraRevenueUsd || 0) * fx;
  const opNameById = new Map((data.activeLine?.style?.operations || []).map((o) => [o.id, o.name]));
  const opLabel = (id) => (id ? opNameById.get(id) || id : '—');
  const isDone = Boolean(ctx.isDone);
  // Shocks the rebalance engine failed on are left out of the figures (data.engineWarning says so):
  // Analyze, Apply and the handover sheet would fail on them (or leave them out), so they stay off.
  const engineBlocked = Array.isArray(data.skippedShocks) && data.skippedShocks.length > 0;
  const engineBlockedTitle = 'LinePulse cannot rebalance this line with all its shocks: see the warning above.';
  const doneTitle = isDone
    ? `${issueKey} is Done: its station hold is already cleared.`
    : engineBlocked
      ? engineBlockedTitle
      : undefined;
  // Any Done issue (also a Done Export PO or an unrelated issue, which isDone leaves out): the server
  // refuses to analyze it.
  const statusDone = isDone || Boolean(ctx.statusDone);
  const analyzeTitle = statusDone ? `${issueKey} is Done: reopen it to analyze it` : doneTitle;

  return (
    <div className="lp-shell lp-issue-shell">
      <div className="lp-banner" style={{ marginBottom: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <LinePulseLogo size={30} />
          <div>
            <strong>LinePulse Issue Twin</strong> · <code>{issueKey}</code>{' '}
            {ctx.isPoIssue && <span className="lp-badge lp-badge-blue">Export PO</span>}
            {ctx.isDisruption && !isDone && <span className="lp-badge lp-badge-red">Floor Shock</span>}
            {isDone && <span className="lp-badge lp-badge-green">Resolved</span>}
            <div className="lp-kpi-sub" style={{ marginTop: '2px' }}>
              {ctx.lineName} ({data.activeLine.id.startsWith('line-custom-') ? 'custom GSD' : data.activeLine.dataSource} data)
            </div>
          </div>
        </div>
        <div className="lp-controls">
          {onSetCurrency && (
            <select
              className="lp-select"
              value={currency}
              disabled={busy}
              aria-label="Select issue panel currency"
              onChange={(e) => onSetCurrency(e.target.value)}
            >
              {CURRENCY_OPTIONS.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.label}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="lp-btn"
            onClick={() => openSheet('after')}
            aria-haspopup="dialog"
          >
            Print Floor Sheet
          </button>
          <button
            type="button"
            className="lp-btn"
            onClick={() => openSheet('qr')}
            aria-haspopup="dialog"
          >
            Machine QR
          </button>
          <button type="button" className="lp-btn" disabled={busy} onClick={onRefresh}>
            Refresh
          </button>
        </div>
      </div>

      {error && <div className="lp-error">{error}</div>}
      {isDone && (
        <div className="lp-card" role="status" style={{ marginBottom: '10px' }}>
          <strong>Resolved — station hold cleared.</strong>{' '}
          <span className="lp-kpi-sub">
            {issueKey} is {ctx.statusName || 'Done'}, so LinePulse removed its shocks from {ctx.lineName}. The figures
            below show the line without them; reopen the issue to analyze it again.
          </span>
        </div>
      )}
      {actionNotice && (
        <div
          className={`lp-badge ${actionNotice.includes('Warning:') ? 'lp-badge-amber' : 'lp-badge-green'}`}
          style={{ display: 'block', padding: '8px 12px', marginBottom: '10px', textTransform: 'none' }}
        >
          {actionNotice}
        </div>
      )}
      {data.engineWarning && (
        <div
          className="lp-badge lp-badge-amber"
          role="alert"
          style={{ display: 'block', padding: '8px 12px', marginBottom: '10px', textTransform: 'none' }}
        >
          {data.engineWarning}
        </div>
      )}

      <div className="lp-kpis" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
        <div className="lp-card">
          <div className="lp-kpi-label">
            Line Output
            <InfoTip term="rawNaiveLinePulse" />
          </div>
          <div className="lp-kpi-value" style={{ fontSize: '18px' }}>
            {ctx.beforeOutputPerHour.toFixed(1)} → {ctx.afterOutputPerHour.toFixed(1)} pcs/h
          </div>
          <div className="lp-kpi-sub">
            {ctx.naiveOutputPerHour !== undefined
              ? `Naive swap: ${ctx.naiveOutputPerHour.toFixed(1)} pcs/h${
                  ctx.supervisorOutputPerHour !== undefined
                    ? ` · Supervisor rule: ${ctx.supervisorOutputPerHour.toFixed(1)} pcs/h`
                    : ` (${ctx.naivePoRisk || ''})`
                }${
                  ctx.gainVsSupervisorPct !== null &&
                  ctx.gainVsSupervisorPct !== undefined &&
                  ctx.gainVsSupervisorPct > 0.5
                    ? ` · +${ctx.gainVsSupervisorPct.toFixed(0)}% vs supervisor`
                    : ctx.gainVsNaivePct !== null && ctx.gainVsNaivePct > 0.5
                      ? ` · +${ctx.gainVsNaivePct.toFixed(0)}% vs naive`
                      : ''
                }`
              : `+${ctx.extraPieces} shift pcs`}
          </div>
        </div>

        <div className="lp-card">
          <div className="lp-kpi-label">
            Wait &amp; Bottleneck
            <InfoTip term="wait" />
          </div>
          <div className="lp-kpi-value" style={{ fontSize: '18px' }}>
            {ctx.beforeWaitPct.toFixed(1)}% → {ctx.afterWaitPct.toFixed(1)}%
          </div>
          <div className="lp-kpi-sub">
            Bottleneck: {opLabel(ctx.beforeBottleneck)} → {opLabel(ctx.afterBottleneck)}
          </div>
        </div>

        <div className="lp-card">
          <div className="lp-kpi-label">
            PO Cutoff ({data.po.id})
            <InfoTip term="vesselCutoff" />
          </div>
          <div className="lp-kpi-value" style={{ fontSize: '16px' }}>
            <span className={riskBadgeClass(ctx.beforePoRisk)}>{ctx.beforePoRisk}</span> →{' '}
            <span className={riskBadgeClass(ctx.afterPoRisk)}>{ctx.afterPoRisk}</span>
          </div>
          <div className="lp-kpi-sub">
            +{formatMoney(extraRevenueLkr, currency, fx)} FOB ({currency})
          </div>
        </div>
      </div>

      <div className="lp-card" style={{ marginBottom: '12px' }}>
        <div className="lp-section-title">
          <span>Recommended Floor Rebalance ({ctx.moves.length})</span>
          <div className="lp-controls">
            <button
              type="button"
              className="lp-btn lp-btn-primary"
              disabled={busy || statusDone || engineBlocked}
              title={analyzeTitle}
              onClick={() => onPostPlan(issueKey)}
            >
              Analyze &amp; Post Plan
            </button>
            <button
              type="button"
              className="lp-btn lp-btn-success"
              disabled={busy || isDone || engineBlocked || ctx.moves.length === 0}
              title={doneTitle}
              onClick={() => onApplyRebalance(issueKey, ctx.lineId)}
            >
              Apply Rebalance
            </button>
            <button
              type="button"
              className="lp-btn"
              disabled={busy || engineBlocked}
              title={engineBlocked ? engineBlockedTitle : undefined}
              onClick={() => onPostHandover(issueKey, ctx.lineId)}
            >
              Post Handover Sheet
            </button>
          </div>
        </div>

        {ctx.moves.length === 0 ? (
          <div className="lp-kpi-sub">
            Current floor station assignment matches optimal capacity for active shocks.
          </div>
        ) : (
          ctx.moves.map((m, idx) => (
            <div
              key={`${m.operatorId}-${idx}`}
              className={`lp-move-item ${m.kind === 'COUPLE' ? 'couple' : ''}`}
            >
              {m.kind === 'COUPLE' ? (
                <span className="lp-badge lp-badge-purple" style={{ marginRight: '6px' }}>
                  COUPLE O:P
                </span>
              ) : (
                <strong>{m.kind}: </strong>
              )}
              {m.reason}
            </div>
          ))
        )}
      </div>

      <FloorSheetDialog
        ref={floorSheetRef}
        data={data}
        siteUrl={siteUrl}
        initialMode={sheetMode}
      />
    </div>
  );
}
