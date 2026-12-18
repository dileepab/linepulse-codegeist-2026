import React, { useEffect, useRef, useState } from 'react';
import { invoke, view } from '@forge/bridge';
import CustomStyleDialog from './CustomStyleDialog';
import DagFlowGraph from './DagFlowGraph';
import FloorCallDialog from './FloorCallDialog';
import FloorSheetDialog from './FloorSheetDialog';
import { CURRENCY_OPTIONS, formatMoney, riskBadgeClass, splitMachineDowntime } from './formatUtils';
import GlossaryDialog from './GlossaryDialog';
import HandoverTab from './HandoverTab';
import InfoTip from './InfoTip';
import IssuePanelView from './IssuePanelView';
import LinePulseLogo from './LinePulseLogo';
import OperatorMatrixTab from './OperatorMatrixTab';
import ULineLayout from './ULineLayout';

const FEATURED_PRESETS = [
  { id: 'line-gsd-bra', shortLabel: 'GSD-BRA-01 · Bra (14 Ops · 16 Mo)' },
  { id: 'line-gsd-brief', shortLabel: 'GSD-BRIEF-01 · Brief (8 Mo → 11 Ops)' },
  { id: 'line-gsd-body', shortLabel: 'GSD-BODY-01 · Bodysuit (16 Ops · 16 Mo)' },
  { id: 'line-a', shortLabel: 'Line A · Crew-neck Tee (Demo)' },
];

// Same window the server enforces for the vessel cutoff (today - 30 days .. today + 366 days, UTC).
const cutoffInputBounds = (() => {
  const shift = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
  return { min: shift(-30), max: shift(366) };
})();

const WARNING_BANNER_STYLE = { background: '#fffae6', color: '#974f0c', borderColor: '#ffe380' };

/**
 * The card shown when the first load fails. `onRetry` (Try again) loads it again, e.g. after a
 * temporary Jira error. On the dashboard (`onReset` given) it also offers the toolbar's two-click Reset,
 * as the last resort for a plant state the dashboard cannot load.
 */
export function LoadErrorCard({ error, busy = false, resetArmed = false, onRetry, onReset }) {
  return (
    <div className="lp-shell">
      <div className="lp-card">
        <div className="lp-error">{error}</div>
        {(onRetry || onReset) && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '10px' }}>
            {onRetry && (
              <button type="button" className="lp-btn lp-btn-primary" disabled={busy} onClick={onRetry}>
                Try again
              </button>
            )}
            {onReset && (
              <>
                <button
                  type="button"
                  className={`lp-btn ${resetArmed ? 'lp-btn-danger' : ''}`}
                  disabled={busy}
                  onClick={onReset}
                  title="Resets the demo state and deletes the seeded LinePulse Jira issues (needs a second click)"
                >
                  {resetArmed ? 'Click again to reset' : 'Reset'}
                </button>
                <span className="lp-kpi-sub">
                  Only if the error keeps coming back: Reset starts again from the demo lines (the seeded Jira
                  issues are deleted and custom GSD styles are removed).
                </span>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Shocks the rebalance engine failed on, left out of the payload's figures (empty normally). */
export function skippedShocksOf(data) {
  return Array.isArray(data?.skippedShocks) ? data.skippedShocks : [];
}

/**
 * Step 2's chip state, built from ALL the line's stored shocks: those in the figures (data.shocks) and
 * those the rebalance engine failed on (skippedShocks). So a left-out shock's chip stays lit and a
 * click on it clears it, and toggling any other chip keeps it in the list sent to runCustomSimulation.
 */
export function floorShockChips(data) {
  const allShocks = (Array.isArray(data?.shocks) ? data.shocks : []).concat(skippedShocksOf(data));
  const absentSet = new Set(allShocks.filter((s) => s.type === 'ABSENT').map((s) => s.operatorId));
  // Any MACHINE_DOWN shock (full or timed) is removed by a chip click; only full-shift downs light the chip red.
  const downSet = new Set(allShocks.filter((s) => s.type === 'MACHINE_DOWN').map((s) => s.machineId));
  const { fullDown, stopMin } = splitMachineDowntime(allShocks, data?.activeLine?.shiftMinutes || 480);
  return {
    allShocks,
    absentSet,
    fullDownSet: fullDown,
    stopMinByMachine: stopMin,
    /** The shock list with the operator's absence toggled. */
    withAbsentToggled: (operatorId) =>
      absentSet.has(operatorId)
        ? allShocks.filter((s) => !(s.type === 'ABSENT' && s.operatorId === operatorId))
        : [...allShocks, { type: 'ABSENT', operatorId }],
    /** The shock list with the machine's breakdown toggled. */
    withMachineDownToggled: (machineId) =>
      downSet.has(machineId)
        ? allShocks.filter((s) => !(s.type === 'MACHINE_DOWN' && s.machineId === machineId))
        : [...allShocks, { type: 'MACHINE_DOWN', machineId }],
  };
}

/**
 * The Handover tab on the dashboard. While the engine leaves shocks out, posting the sheet is off: it
 * would leave them out too (the server refuses it as well; the warning banner above names them).
 */
export function DashboardHandoverTab({ data, busy, ...props }) {
  return <HandoverTab data={data} busy={busy || skippedShocksOf(data).length > 0} {...props} />;
}

/** The dashboard's amber banner for the payload's engineWarning (nothing when there is none). */
export function EngineWarningBanner({ text }) {
  if (!text) return null;
  return (
    <div className="lp-banner" role="alert" style={WARNING_BANNER_STYLE}>
      <span>{text}</span>
    </div>
  );
}

function App() {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [actionNotice, setActionNotice] = useState('');
  const [activeTab, setActiveTab] = useState('dag');
  const [visualMode, setVisualMode] = useState('uline');
  const [isIssuePanel, setIsIssuePanel] = useState(false);
  const [panelIssueKey, setPanelIssueKey] = useState(null);
  const [smvDrafts, setSmvDrafts] = useState({});
  const [poQtyDraft, setPoQtyDraft] = useState('');
  const [poCutoffDraft, setPoCutoffDraft] = useState('');
  const [spareCode, setSpareCode] = useState('OL2N');
  const [siteUrl, setSiteUrl] = useState('');
  const [floorSheetRequest, setFloorSheetRequest] = useState({ mode: 'after', seq: 0 });
  const [resetArmed, setResetArmed] = useState(false);
  const glossaryRef = useRef(null);
  const customStyleRef = useRef(null);
  const floorSheetRef = useRef(null);
  const floorCallRef = useRef(null);
  const resetTimerRef = useRef(null);

  useEffect(
    () => () => {
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    },
    []
  );

  const openModalDialog = (dialogRef) => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute('open', '');
    }
    window.scrollTo?.({ top: 0, behavior: 'smooth' });
  };

  const openFloorSheet = (mode = 'after') => {
    // A new seq on every open makes the dialog switch to the requested mode even when it was left on another one.
    setFloorSheetRequest((prev) => ({ mode, seq: prev.seq + 1 }));
    openModalDialog(floorSheetRef);
  };

  const handleCreateCustomStyle = async (payload) => {
    setBusy(true);
    setError('');
    setActionNotice('');
    try {
      const res = await invoke('createCustomStyle', payload);
      if (res && res.actionNotice) {
        setActionNotice(res.actionNotice);
      }
      setData(res);
      syncDraftsFromPayload(res);
      return { ok: true };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      setError(msg);
      return { ok: false, error: msg };
    } finally {
      setBusy(false);
    }
  };

  const handleDispatchFloorCall = async (payload) => {
    setBusy(true);
    setError('');
    setActionNotice('');
    try {
      const res = await invoke('dispatchFloorCall', payload);
      if (res && res.actionNotice) {
        setActionNotice(res.actionNotice);
      }
      applyPayload(res, false);
      return { ok: true };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      setError(msg);
      return { ok: false, error: msg };
    } finally {
      setBusy(false);
    }
  };

  const syncDraftsFromPayload = (payload) => {
    const nextSmvs = {};
    for (const op of payload.activeLine.style.operations) {
      nextSmvs[op.id] = String(op.smvMin);
    }
    setSmvDrafts(nextSmvs);
    setPoQtyDraft(String(payload.po.quantity));
    setPoCutoffDraft(payload.po.cutoffDate);
  };

  // Step 1 drafts (SMV overrides, Order Qty, Cutoff) survive chip toggles, spares, currency and Jira
  // actions until the user presses Run Custom Simulation. They resync only when the active line
  // changes or when the action itself sets them (syncDrafts: run custom simulation, select line, reset, seed).
  const applyPayload = (res, syncDrafts) => {
    const lineChanged = !data?.activeLine || data.activeLine.id !== res?.activeLine?.id;
    setData(res);
    if (syncDrafts || lineChanged) {
      syncDraftsFromPayload(res);
    }
  };

  const callAction = async (fnName, payload, refreshIssuePanel = false, syncDrafts = false) => {
    setBusy(true);
    setError('');
    setActionNotice('');
    try {
      let res = await invoke(fnName, payload);
      const serverNotice = res && res.actionNotice ? res.actionNotice : '';
      if (serverNotice) {
        setActionNotice(serverNotice);
      }
      if ((isIssuePanel || refreshIssuePanel) && panelIssueKey && fnName !== 'getIssuePanelContext') {
        res = await invoke('getIssuePanelContext', { issueKey: panelIssueKey });
        if (fnName === 'applyRebalance' && !serverNotice) {
          setActionNotice(`Rebalance applied & commented on linked PO / ${panelIssueKey}.`);
        }
      }
      applyPayload(res, syncDrafts);
    } catch (err) {
      setError(err && err.message ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // The first load, and Try again on the load-error card.
  const loadInitialState = async (isCancelled = () => false) => {
    try {
      const ctx = await view.getContext();
      const ext = ctx && ctx.extension ? ctx.extension : {};
      const issueKey = ext.issue && ext.issue.key ? ext.issue.key : null;
      const issueMode = ext.type === 'jira:issuePanel' || Boolean(issueKey);
      if (!isCancelled()) {
        setIsIssuePanel(issueMode);
        setPanelIssueKey(issueKey);
        if (ctx && typeof ctx.siteUrl === 'string' && ctx.siteUrl) {
          setSiteUrl(ctx.siteUrl.replace(/\/+$/, ''));
        }
      }
      const initialFn = issueMode ? 'getIssuePanelContext' : 'getDashboardState';
      const res = await invoke(initialFn, issueKey ? { issueKey } : undefined);
      if (!isCancelled()) {
        setData(res);
        syncDraftsFromPayload(res);
      }
    } catch (err) {
      if (!isCancelled()) {
        setError(err && err.message ? err.message : String(err));
      }
    }
  };

  useEffect(() => {
    let cancelled = false;
    loadInitialState(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, []);

  const handleRetryLoad = async () => {
    setBusy(true);
    setError('');
    try {
      await loadInitialState();
    } finally {
      setBusy(false);
    }
  };

  // Two-step Reset (no window.confirm in the Forge iframe): the first click arms it for 5 s. The toolbar
  // and the load-error card both use it.
  const handleResetClick = () => {
    if (resetTimerRef.current) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
    if (!resetArmed) {
      setResetArmed(true);
      resetTimerRef.current = setTimeout(() => {
        resetTimerRef.current = null;
        setResetArmed(false);
      }, 5000);
      return;
    }
    setResetArmed(false);
    callAction('resetDemoScenario', undefined, false, true);
  };

  if (!data) {
    if (error) {
      return (
        <LoadErrorCard
          error={error}
          busy={busy}
          resetArmed={resetArmed}
          onRetry={handleRetryLoad}
          onReset={isIssuePanel ? undefined : handleResetClick}
        />
      );
    }
    return (
      <div className="lp-shell">
        <div className="lp-card">Loading LinePulse Execution Twin...</div>
      </div>
    );
  }

  if (isIssuePanel) {
    return (
      <IssuePanelView
        data={data}
        siteUrl={siteUrl || data.siteUrl || ''}
        busy={busy}
        error={error}
        actionNotice={actionNotice}
        onRefresh={() => callAction('getIssuePanelContext', { issueKey: panelIssueKey }, true)}
        onSetCurrency={(nextCurrency) => callAction('setCurrency', { currency: nextCurrency }, true)}
        onPostPlan={(issueKey) => callAction('postIssuePlan', { issueKey }, true)}
        onApplyRebalance={(issueKey, lineId) => callAction('applyRebalance', { issueKey, lineId }, true)}
        onPostHandover={(issueKey, lineId) =>
          callAction(
            'postHandoverToJira',
            { issueKey, lineId: lineId || data.activeLineId, currency: data.currency },
            true
          )
        }
      />
    );
  }

  const {
    projects,
    selectedProjectKey,
    activeLineId,
    currency,
    lines,
    activeLine,
    shocks,
    po,
    payroll,
    seeded,
    recentEvents,
    baseline,
    naiveFix,
    rebalancePreview,
    gsdBaseline,
    gsdAfter,
    sampleShocks,
  } = data;

  const { plan, afterEconomics, economicsDiff, afterPoRisk } = rebalancePreview;
  // Shocks the rebalance engine failed on: the figures leave them out (engineWarning says so), so
  // Apply Rebalance (and posting the handover sheet) stays off until they are cleared.
  const engineBlocked = skippedShocksOf(data).length > 0;
  const fx = payroll.fxLkrPerUsd;
  const effectiveNaive = naiveFix || (plan && plan.naiveFix ? { ...plan.naiveFix, poRisk: afterPoRisk } : null);
  const effectiveSupervisor =
    data.supervisorFix || (plan && plan.supervisorFix ? { ...plan.supervisorFix, poRisk: afterPoRisk } : null);
  const showSupervisorTier =
    Boolean(effectiveSupervisor) &&
    Boolean(effectiveNaive) &&
    Math.abs(effectiveSupervisor.sim.outputPerHour - effectiveNaive.sim.outputPerHour) > 0.05;
  const formatGainVsSupervisor = () => {
    if (!effectiveSupervisor) return '';
    if (plan.outputGainVsSupervisorPct !== null && plan.outputGainVsSupervisorPct > 0.5) {
      return `+${plan.outputGainVsSupervisorPct.toFixed(0)}% vs supervisor rule`;
    }
    if (effectiveSupervisor.sim.outputPerHour < 1e-9 && plan.after.sim.outputPerHour > 1e-9) {
      return 'supervisor rule stalls at 0';
    }
    return '';
  };
  const showNaiveTier =
    Boolean(effectiveNaive) &&
    plan.naiveFix &&
    (plan.naiveFix.moves.length > 0 || Math.abs(plan.after.sim.outputPerHour - baseline.sim.outputPerHour) > 0.05);

  // The chips show (and toggle) every stored shock, also those the engine failed on (skippedShocks).
  const chips = floorShockChips(data);
  const { absentSet, fullDownSet, stopMinByMachine } = chips;

  const toggleAbsent = (operatorId) => {
    callAction('runCustomSimulation', { lineId: activeLineId, shocks: chips.withAbsentToggled(operatorId) });
  };

  const toggleMachineDown = (machineId) => {
    callAction('runCustomSimulation', { lineId: activeLineId, shocks: chips.withMachineDownToggled(machineId) });
  };

  const loadSampleDisruption = () => {
    const next = Array.isArray(sampleShocks) ? sampleShocks : [];
    callAction('runCustomSimulation', { lineId: activeLineId, shocks: next });
  };

  const clearShocks = () => {
    callAction('runCustomSimulation', { lineId: activeLineId, shocks: [] });
  };

  const applyCustomEdits = () => {
    const overrides = {};
    for (const op of activeLine.style.operations) {
      const parsed = Number(smvDrafts[op.id]);
      if (Number.isFinite(parsed) && parsed > 0) {
        overrides[op.id] = parsed;
      }
    }
    const qty = Number(poQtyDraft);
    callAction('runCustomSimulation', {
      lineId: activeLineId,
      operationSmvOverrides: overrides,
      po: {
        quantity: Number.isFinite(qty) && qty > 0 ? Math.round(qty) : po.quantity,
        cutoffDate: poCutoffDraft || po.cutoffDate,
      },
    }, false, true);
  };

  const stationByOp = {};
  for (const s of plan.after.sim.stations) {
    if (!stationByOp[s.operationId]) {
      stationByOp[s.operationId] = { starvedSec: 0, blockedSec: 0, downSec: 0, pieces: 0 };
    }
    stationByOp[s.operationId].starvedSec += s.starvedSec;
    stationByOp[s.operationId].blockedSec += s.blockedSec;
    stationByOp[s.operationId].downSec += s.downSec;
    stationByOp[s.operationId].pieces += s.pieces;
  }

  const isCustomGsd = activeLine.id.startsWith('line-custom-');
  const isRealGsd = !isCustomGsd && activeLine.dataSource === 'real';

  return (
    <div className="lp-shell">
      <div className="lp-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <LinePulseLogo size={38} />
          <div>
            <div className="lp-title-row">
              <h1 className="lp-title">LinePulse Execution Twin</h1>
              <span className={`lp-badge ${isRealGsd ? 'lp-badge-green' : 'lp-badge-blue'}`}>
                {isCustomGsd
                  ? 'Custom GSD Style'
                  : isRealGsd
                    ? 'Anonymized Real GSD Data'
                    : 'Representative Data'}
              </span>
              <InfoTip term="dataSource" />
            </div>
            <p className="lp-subtitle">
              GSD Sewing Line Simulator, Couple O:P Multi-Operation Balancer, U-Line Layout &amp; Jira Sync
            </p>
          </div>
        </div>

        <div className="lp-controls">
          <select
            className="lp-select"
            value={activeLineId}
            disabled={busy}
            onChange={(e) => callAction('selectLine', { lineId: e.target.value }, false, true)}
          >
            {lines.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>

          <select
            className="lp-select"
            value={currency}
            disabled={busy}
            aria-label="Select floor payroll currency"
            onChange={(e) => callAction('setCurrency', { currency: e.target.value })}
          >
            {CURRENCY_OPTIONS.map((c) => (
              <option key={c.code} value={c.code}>
                {c.label}
              </option>
            ))}
          </select>

          <select
            className="lp-select"
            value={selectedProjectKey || ''}
            disabled={busy}
            onChange={(e) => callAction('selectProject', { projectKey: e.target.value })}
          >
            {projects.length === 0 && <option value="">No Jira projects</option>}
            {projects.map((p) => (
              <option key={p.id} value={p.key}>
                {p.key} — {p.name}
              </option>
            ))}
          </select>

          <button
            className="lp-btn lp-btn-primary"
            disabled={busy || !selectedProjectKey}
            onClick={() =>
              callAction('seedDemoScenario', { projectKey: selectedProjectKey, lineId: activeLineId }, false, true)
            }
          >
            Seed Jira Demo
          </button>

          <button
            className="lp-btn"
            disabled={busy || !selectedProjectKey}
            onClick={() => callAction('syncJiraIssues', { projectKey: selectedProjectKey })}
          >
            Sync Jira Issues
          </button>

          <button
            className={`lp-btn ${resetArmed ? 'lp-btn-danger' : ''}`}
            disabled={busy}
            onClick={handleResetClick}
            title="Resets the demo state and deletes the seeded LinePulse Jira issues (needs a second click)"
          >
            {resetArmed ? 'Click again to reset' : 'Reset'}
          </button>
          <button
            type="button"
            className="lp-btn"
            onClick={() => openFloorSheet('after')}
            aria-haspopup="dialog"
          >
            Print Floor Sheet
          </button>
          <button
            type="button"
            className="lp-btn"
            onClick={() => openFloorSheet('qr')}
            aria-haspopup="dialog"
            title="Print sewing machine QR labels for instant Jira breakdown logging"
          >
            Machine QR
          </button>
          <button
            type="button"
            className="lp-btn"
            onClick={() => openModalDialog(glossaryRef)}
            aria-haspopup="dialog"
          >
            ⓘ What does this mean?
          </button>
        </div>
      </div>

      {/* Quick Style Preset Bar */}
      <div className="lp-preset-bar">
        <strong style={{ fontSize: '11px', color: '#5e6c84' }}>
          QUICK STYLE PRESETS:
          <InfoTip term="presetLabel" />
        </strong>
        {FEATURED_PRESETS.filter((fp) => lines.some((l) => l.id === fp.id)).map((fp) => (
          <button
            key={fp.id}
            type="button"
            disabled={busy}
            className={`lp-preset-pill ${activeLineId === fp.id ? 'active' : ''}`}
            onClick={() => callAction('selectLine', { lineId: fp.id }, false, true)}
          >
            {fp.shortLabel}
          </button>
        ))}
        {lines
          .filter((l) => l.id.startsWith('line-custom-'))
          .map((cl) => (
            <button
              key={cl.id}
              type="button"
              disabled={busy}
              className={`lp-preset-pill ${activeLineId === cl.id ? 'active' : ''}`}
              onClick={() => callAction('selectLine', { lineId: cl.id }, false, true)}
            >
              {cl.name}
            </button>
          ))}
        <button
          type="button"
          className="lp-btn lp-btn-primary"
          disabled={busy}
          onClick={() => openModalDialog(customStyleRef)}
          aria-haspopup="dialog"
        >
          + Custom GSD Style
        </button>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '6px' }}>
          <button
            type="button"
            className="lp-btn"
            disabled={busy}
            onClick={loadSampleDisruption}
          >
            Test Sample Disruption
          </button>
          {chips.allShocks.length > 0 && (
            <button
              type="button"
              className="lp-btn"
              disabled={busy}
              onClick={clearShocks}
            >
              Clear Shocks ({chips.allShocks.length})
            </button>
          )}
        </div>
      </div>

      {error && <div className="lp-error">{error}</div>}
      {actionNotice && (
        <div
          className="lp-banner"
          style={
            actionNotice.includes('Warning:')
              ? WARNING_BANNER_STYLE
              : { background: '#e3fcef', color: '#006644', borderColor: '#abf5d1' }
          }
        >
          <span>{actionNotice}</span>
        </div>
      )}
      <EngineWarningBanner text={data.engineWarning} />

      {seeded && (
        <div className="lp-banner">
          <div>
            <strong>Connected Jira Context ({seeded.projectKey}):</strong> Export Order{' '}
            <strong>{seeded.poIssueKey}</strong> · Floor Disruption{' '}
            <strong>{seeded.shockIssueKey}</strong>
          </div>
          <span className="lp-badge lp-badge-blue">Autonomous Trigger Active</span>
        </div>
      )}

      <div className="lp-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'dag'}
          className={`lp-tab ${activeTab === 'dag' ? 'active' : ''}`}
          onClick={() => setActiveTab('dag')}
        >
          Operations, U-Line Layout &amp; GSD Twin
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'skills'}
          className={`lp-tab ${activeTab === 'skills' ? 'active' : ''}`}
          onClick={() => setActiveTab('skills')}
        >
          Operator Roster &amp; Skill Matrix ({activeLine.operators.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'handover'}
          className={`lp-tab ${activeTab === 'handover' ? 'active' : ''}`}
          onClick={() => setActiveTab('handover')}
        >
          Shift Handover &amp; Fair Bonus Sheet
        </button>
      </div>

      {activeTab === 'handover' ? (
        <DashboardHandoverTab
          data={data}
          busy={busy}
          onOpenFloorSheet={() => openFloorSheet('after')}
          // No issueKey: the server posts to the Export PO issue seeded for this line, or refuses.
          onPostHandover={() => callAction('postHandoverToJira', { lineId: activeLineId, currency })}
        />
      ) : activeTab === 'skills' ? (
        <OperatorMatrixTab
          activeLine={activeLine}
          shocks={shocks}
          busy={busy}
          onUpdateOperator={(payload) => callAction('updateOperatorProfile', payload)}
        />
      ) : (
        <>
          {/* Clear 3-Step Workflow Guide */}
          <div className="lp-steps-guide">
            <div className="lp-step-box">
              <div className="lp-step-num">Step 1 · Style GSD &amp; Order Inputs</div>
              <div>
                Pick a garment style, check <strong>Total SMV / Pitch / Target Pcs</strong>, or edit any{' '}
                <strong>SMV</strong> &amp; <strong>Order Qty</strong> below.
              </div>
            </div>
            <div className="lp-step-box">
              <div className="lp-step-num">Step 2 · Attendance &amp; Machine Shocks</div>
              <div>
                Toggle <strong>Absent Operators</strong> (even fewer operators than operations!) or{' '}
                <strong>Machine Breakdowns</strong>, or sync Jira tickets.
              </div>
            </div>
            <div className="lp-step-box">
              <div className="lp-step-num">Step 3 · U-Line Output &amp; Couple O:P Plan</div>
              <div>
                Inspect <strong>Raw → Naive → Supervisor → LinePulse</strong> KPIs, U-shaped machine seats,{' '}
                <strong>Couple O:P</strong> walking paths, and click <strong>Apply Rebalance</strong>.
              </div>
            </div>
          </div>

          {/* STEP 3 HEADLINE KPIs */}
          <div className="lp-kpis">
            <div className="lp-card">
              <div className="lp-kpi-label">
                {showNaiveTier
                  ? showSupervisorTier
                    ? 'Line Output (Raw → Naive → Supervisor → LinePulse)'
                    : 'Line Output (Raw → Naive → LinePulse)'
                  : 'Line Output (Before → After)'}
                <InfoTip term="rawNaiveLinePulse" />
              </div>
              <div className="lp-kpi-value" style={showNaiveTier ? { fontSize: showSupervisorTier ? '17px' : '19px' } : undefined}>
                {showNaiveTier
                  ? showSupervisorTier
                    ? `${baseline.sim.outputPerHour.toFixed(1)} → ${effectiveNaive.sim.outputPerHour.toFixed(1)} → ${effectiveSupervisor.sim.outputPerHour.toFixed(1)} → ${plan.after.sim.outputPerHour.toFixed(1)} pcs/h`
                    : `${baseline.sim.outputPerHour.toFixed(1)} → ${effectiveNaive.sim.outputPerHour.toFixed(1)} → ${plan.after.sim.outputPerHour.toFixed(1)} pcs/h`
                  : `${baseline.sim.outputPerHour.toFixed(1)} → ${plan.after.sim.outputPerHour.toFixed(1)} pcs/h`}
              </div>
              <div className="lp-kpi-sub">
                Shift Total: {baseline.sim.totalOutput} → {plan.after.sim.totalOutput} pcs{' '}
                {(() => {
                  // Name only the tiers the headline shows (Supervisor needs both flags, as above).
                  const parts = [];
                  const supText = showNaiveTier && showSupervisorTier ? formatGainVsSupervisor() : '';
                  if (supText) parts.push(supText);
                  if (showNaiveTier && plan.outputGainVsNaivePct !== null && plan.outputGainVsNaivePct > 0.5) {
                    parts.push(`+${plan.outputGainVsNaivePct.toFixed(0)}% vs naive swap`);
                  }
                  return parts.length > 0 ? `(${parts.join(' · ')})` : `(+${economicsDiff.extraPieces} pcs)`;
                })()}
              </div>
            </div>

            <div className="lp-card">
              <div className="lp-kpi-label">
                Operator Wait Time
                <InfoTip term="wait" />
              </div>
              <div className="lp-kpi-value">
                {baseline.sim.operatorWaitPct.toFixed(1)}% → {plan.after.sim.operatorWaitPct.toFixed(1)}%
              </div>
              <div className="lp-kpi-sub">
                {effectiveNaive && Math.abs(effectiveNaive.sim.operatorWaitPct - baseline.sim.operatorWaitPct) > 0.1
                  ? `${showNaiveTier && showSupervisorTier ? `Supervisor rule: ${effectiveSupervisor.sim.operatorWaitPct.toFixed(1)}%` : `Naive swap: ${effectiveNaive.sim.operatorWaitPct.toFixed(1)}%`} · Eff: ${baseline.sim.lineEfficiencyPct.toFixed(1)}% → ${plan.after.sim.lineEfficiencyPct.toFixed(1)}%`
                  : `Line Efficiency: ${baseline.sim.lineEfficiencyPct.toFixed(1)}% → ${plan.after.sim.lineEfficiencyPct.toFixed(1)}%`}
              </div>
            </div>

            <div className="lp-card">
              <div className="lp-kpi-label">
                Vessel Cutoff ({po.id} · {po.cutoffDate})
                <InfoTip term="vesselCutoff" />
              </div>
              <div className="lp-kpi-value" style={{ fontSize: '18px' }}>
                <span className={riskBadgeClass(baseline.poRisk.status)}>{baseline.poRisk.status}</span>
                {effectiveNaive &&
                  (effectiveNaive.poRisk.status !== afterPoRisk.status ||
                    effectiveNaive.poRisk.status !== baseline.poRisk.status) && (
                    <>
                      {' '}→{' '}
                      <span className={riskBadgeClass(effectiveNaive.poRisk.status)}>
                        Naive: {effectiveNaive.poRisk.status}
                      </span>
                    </>
                  )}
                {' '}→ <span className={riskBadgeClass(afterPoRisk.status)}>{afterPoRisk.status}</span>
              </div>
              <div className="lp-kpi-sub">
                Remaining: {Math.max(0, po.quantity - po.completedQty)} pcs · Slack:{' '}
                {/* -Infinity (zero output) arrives as null after JSON: a LATE order has no slack, never ∞. */}
                {Number.isFinite(afterPoRisk.slackHours)
                  ? `${afterPoRisk.slackHours.toFixed(1)}h`
                  : afterPoRisk.status === 'LATE'
                    ? 'none'
                    : '∞'}
              </div>
            </div>

            <div className="lp-card">
              <div className="lp-kpi-label">
                Shift Economics ({currency})
                <InfoTip term="fob" />
              </div>
              <div className="lp-kpi-value">
                {economicsDiff.extraRevenueUSD < 0 ? '−' : '+'}
                {formatMoney(Math.abs(economicsDiff.extraRevenueUSD) * fx, currency, fx)} FOB
              </div>
              <div className="lp-kpi-sub">
                Unit Labour:{' '}
                {formatMoney(afterEconomics.labourCostPerPieceLKR, currency, fx)} · Bonus Pool:{' '}
                {formatMoney(afterEconomics.teamIncentivePoolLKR, currency, fx)}
              </div>
            </div>
          </div>

          {/* GSD BALANCING DETAILS + TARGET PCS TABLE */}
          {gsdBaseline && (
            <div className="lp-gsd-summary-grid">
              <div className="lp-card">
                <div className="lp-section-title" style={{ marginBottom: '4px' }}>
                  <span>
                    GSD Balancing Details ({activeLine.style.name})
                    <InfoTip term="gsd" />
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                    <span className="lp-badge lp-badge-purple">
                      Couple O:P: {(gsdAfter || gsdBaseline).coupledOperatorIds.length} Shared Operator(s)
                    </span>
                    <InfoTip term="couple" />
                  </span>
                </div>
                <div className="lp-gsd-kv-grid">
                  <div className="lp-gsd-kv">
                    <div className="lp-gsd-kv-lbl">
                      Total SMV
                      <InfoTip term="totalSmv" />
                    </div>
                    <div className="lp-gsd-kv-val">{gsdBaseline.totalSmv.toFixed(3)} m</div>
                  </div>
                  <div className="lp-gsd-kv">
                    <div className="lp-gsd-kv-lbl">
                      Balancing Time (Pitch)
                      <InfoTip term="pitch" />
                    </div>
                    <div className="lp-gsd-kv-val">{gsdBaseline.balancingTimeMin.toFixed(2)} m</div>
                  </div>
                  <div className="lp-gsd-kv">
                    <div className="lp-gsd-kv-lbl">
                      Present Operators (Mo)
                      <InfoTip term="mo" />
                    </div>
                    <div className="lp-gsd-kv-val">
                      {gsdBaseline.manpower} / {activeLine.operators.length}{' '}
                      <span style={{ fontSize: '11px', fontWeight: 600, color: '#5e6c84' }}>
                        ({activeLine.style.operations.length} ops)
                      </span>
                    </div>
                  </div>
                  <div className="lp-gsd-kv">
                    <div className="lp-gsd-kv-lbl">
                      Active Workplaces (W/P)
                      <InfoTip term="wp" />
                    </div>
                    <div className="lp-gsd-kv-val">
                      {(gsdAfter || gsdBaseline).activeWorkplaces} / {gsdBaseline.totalWorkplaces}
                    </div>
                  </div>
                  <div className="lp-gsd-kv">
                    <div className="lp-gsd-kv-lbl">
                      100% GSD Target
                      <InfoTip term="target" />
                    </div>
                    <div className="lp-gsd-kv-val">
                      {gsdBaseline.targetRows[0] ? `${gsdBaseline.targetRows[0].pct100} pcs/h` : '—'}
                    </div>
                  </div>
                  <div className="lp-gsd-kv">
                    <div className="lp-gsd-kv-lbl">
                      Simulated Output
                      <InfoTip term="simulatedOutput" />
                    </div>
                    <div className="lp-gsd-kv-val" style={{ color: '#006644' }}>
                      {plan.after.sim.outputPerHour.toFixed(1)} pcs/h
                    </div>
                  </div>
                </div>
              </div>

              <div className="lp-card">
                <div className="lp-section-title" style={{ marginBottom: '6px' }}>
                  <span>
                    GSD TARGET. Pcs (By Manpower &amp; Efficiency %)
                    <InfoTip term="target" />
                  </span>
                </div>
                <table className="lp-table">
                  <thead>
                    <tr>
                      <th>
                        Mo (Ops)
                        <InfoTip term="mo" />
                      </th>
                      <th>120%</th>
                      <th className="lp-target-highlight">100%</th>
                      <th>80%</th>
                      <th>70%</th>
                    </tr>
                  </thead>
                  <tbody>
                    {gsdBaseline.targetRows.map((row, idx) => (
                      <tr key={row.manpower} style={idx === 0 ? { fontWeight: 700 } : undefined}>
                        <td>{row.manpower}</td>
                        <td>{row.pct120}</td>
                        <td className="lp-target-highlight">{row.pct100}</td>
                        <td>{row.pct80}</td>
                        <td>{row.pct70}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* View Switcher: U-Shaped Machine Layout vs Dependency DAG */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center' }}>
              <span className="lp-badge lp-badge-blue">STEP 3 · FLOOR LAYOUT &amp; FLOW TWIN</span>
              <InfoTip term="uLine" />
            </span>
            <div className="lp-segmented">
              <button
                type="button"
                className={`lp-seg-btn ${visualMode === 'uline' ? 'active after' : ''}`}
                onClick={() => setVisualMode('uline')}
              >
                U-Shaped Machine Layout (GSD)
              </button>
              <button
                type="button"
                className={`lp-seg-btn ${visualMode === 'dag' ? 'active after' : ''}`}
                onClick={() => setVisualMode('dag')}
              >
                Operation Flow Graph (DAG)
              </button>
            </div>
          </div>

          {visualMode === 'uline' ? (
            <ULineLayout
              activeLine={activeLine}
              baseline={baseline}
              naiveFix={effectiveNaive}
              plan={plan}
              shocks={shocks}
              busy={busy}
              onRemoveSpareMachine={(machineId) =>
                callAction('removeSpareMachine', { lineId: activeLineId, machineId })
              }
            />
          ) : (
            <DagFlowGraph
              activeLine={activeLine}
              baseline={baseline}
              naiveFix={effectiveNaive}
              plan={plan}
              shocks={shocks}
            />
          )}

          <div className="lp-grid-2">
            {/* STEP 1: GSD OPERATION BREAKDOWN & ORDER INPUTS */}
            <div className="lp-card">
              <div className="lp-section-title">
                <span>
                  <span className="lp-badge lp-badge-blue" style={{ marginRight: '6px' }}>STEP 1</span>
                  GSD Operation Breakdown ({activeLine.style.name}) — Bottleneck:{' '}
                  <code>{plan.after.capacity.bottleneckOperationId}</code>
                  <InfoTip term="bottleneck" />
                  {plan.moves.length > 0 && (
                    <span className="lp-badge lp-badge-green" style={{ marginLeft: '6px' }}>
                      Rebalanced Preview
                    </span>
                  )}
                </span>
                <button
                  className="lp-btn lp-btn-primary"
                  disabled={busy}
                  onClick={applyCustomEdits}
                >
                  Run Custom Simulation
                </button>
              </div>

              <div className="lp-form-row">
                <label className="lp-field">
                  Order Qty (pcs)
                  <input
                    className="lp-input lp-input-sm"
                    type="number"
                    value={poQtyDraft}
                    onChange={(e) => setPoQtyDraft(e.target.value)}
                  />
                </label>
                <label className="lp-field">
                  Vessel Cutoff Date
                  <input
                    className="lp-input"
                    type="date"
                    min={cutoffInputBounds.min}
                    max={cutoffInputBounds.max}
                    value={poCutoffDraft}
                    onChange={(e) => setPoCutoffDraft(e.target.value)}
                  />
                </label>
              </div>

              <table className="lp-table">
                <thead>
                  <tr>
                    <th>
                      SQ
                      <InfoTip term="sq" />
                    </th>
                    <th>Operation</th>
                    <th>
                      M/C
                      <InfoTip term="machineCodes" />
                    </th>
                    <th>
                      SMV (min)
                      <InfoTip term="smv" />
                    </th>
                    <th>
                      Calc W/P
                      <InfoTip term="calcWp" />
                    </th>
                    <th>
                      Act Eff.
                      <InfoTip term="actEff" />
                    </th>
                    <th>
                      Cap (pcs/h)
                      <InfoTip term="capacity" />
                    </th>
                    <th>
                      Wait (m)
                      <InfoTip term="wait" />
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {activeLine.style.operations.map((op, idx) => {
                    const afterCap = plan.after.capacity.perOperation[op.id];
                    const calcWp = gsdBaseline?.calcWpByOp?.[op.id];
                    const actWpCount = (gsdAfter || gsdBaseline)?.actWpByOp?.[op.id] ?? 0;
                    const st = stationByOp[op.id] || { starvedSec: 0, blockedSec: 0 };
                    const isBottleneck = op.id === plan.after.capacity.bottleneckOperationId;
                    const effStations = afterCap ? afterCap.stations : 0;
                    return (
                      <tr key={op.id} className={isBottleneck ? 'lp-row-bottleneck' : ''}>
                        <td>{op.seqNo ?? idx + 1}</td>
                        <td>
                          <strong>{op.name}</strong>
                          {isBottleneck && (
                            <>
                              {' '}
                              <span className="lp-badge lp-badge-red">Bottleneck</span>
                            </>
                          )}
                        </td>
                        <td>{op.machineCode || op.machineType}</td>
                        <td>
                          <input
                            className="lp-input-sm"
                            type="number"
                            step="0.01"
                            min="0.05"
                            value={smvDrafts[op.id] ?? op.smvMin}
                            onChange={(e) =>
                              setSmvDrafts({ ...smvDrafts, [op.id]: e.target.value })
                            }
                          />
                        </td>
                        <td>{calcWp !== undefined ? calcWp.toFixed(2) : '—'}</td>
                        <td>
                          {Number(effStations).toFixed(2)}
                          {actWpCount > 0 && Math.abs(actWpCount - effStations) > 0.05
                            ? ` (${actWpCount} W/P)`
                            : ''}
                        </td>
                        <td>{afterCap ? afterCap.piecesPerHour.toFixed(1) : '0.0'}</td>
                        <td>{((st.starvedSec + st.blockedSec) / 60).toFixed(1)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {/* STEP 2: FLOOR SHOCKS */}
              <div className="lp-card">
                <div className="lp-section-title">
                  <span>
                    <span className="lp-badge lp-badge-blue" style={{ marginRight: '6px' }}>STEP 2</span>
                    What-If Floor Shocks (Attendance &amp; Machines)
                    <InfoTip term="shocks" />
                  </span>
                  <span className="lp-badge lp-badge-amber">{chips.allShocks.length} active</span>
                </div>

                <div className="lp-kpi-label">
                  Toggle Absent Operators ({activeLine.operators.length - absentSet.size} /{' '}
                  {activeLine.operators.length} Present)
                </div>
                <div className="lp-chips">
                  {activeLine.operators.map((op) => (
                    <button
                      key={op.id}
                      type="button"
                      disabled={busy}
                      className={`lp-chip ${absentSet.has(op.id) ? 'active' : ''}`}
                      onClick={() => toggleAbsent(op.id)}
                    >
                      {op.name}
                    </button>
                  ))}
                </div>

                <div className="lp-kpi-label">Toggle Machine Breakdowns ({activeLine.machines.length} W/P)</div>
                <div className="lp-chips">
                  {activeLine.machines.map((m) => {
                    const stopMin = fullDownSet.has(m.id) ? 0 : stopMinByMachine.get(m.id) || 0;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        disabled={busy}
                        className={`lp-chip ${fullDownSet.has(m.id) ? 'active' : stopMin > 0 ? 'stoppage' : ''}`}
                        title={
                          stopMin > 0
                            ? `Timed stoppage (${Math.round(stopMin)} min) — click to clear it`
                            : undefined
                        }
                        onClick={() => toggleMachineDown(m.id)}
                      >
                        {m.id} ({m.machineCode || m.type})
                        {stopMin > 0 ? ` ⏸ ${Math.round(stopMin)}m` : ''}
                      </button>
                    );
                  })}
                </div>

                <div className="lp-kpi-label" style={{ marginTop: '8px' }}>
                  Add Standby Spare Machine
                </div>
                <div className="lp-spare-bar">
                  <select
                    className="lp-select"
                    value={spareCode}
                    disabled={busy}
                    onChange={(e) => setSpareCode(e.target.value)}
                  >
                    {['OL2N', 'OL1N', 'FLFB', 'DNFC', 'ZZAG', 'SNLS', 'DNLS', 'BTMC', 'MANU', 'QC'].map((code) => (
                      <option key={code} value={code}>
                        {code}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="lp-btn"
                    disabled={busy}
                    onClick={() =>
                      callAction('addSpareMachine', {
                        lineId: activeLineId,
                        machineCode: spareCode,
                        count: 1,
                      })
                    }
                  >
                    + Add Spare Machine
                  </button>
                </div>
              </div>

              {/* STEP 3: RECOMMENDED REBALANCE PLAN */}
              <div className="lp-card">
                <div className="lp-section-title">
                  <span>
                    <span className="lp-badge lp-badge-blue" style={{ marginRight: '6px' }}>STEP 3</span>
                    Recommended Rebalance &amp; Couple O:P Moves ({plan.moves.length})
                    <InfoTip term="moveTypes" />
                  </span>
                  <button
                    className="lp-btn lp-btn-success"
                    disabled={busy || engineBlocked || plan.moves.length === 0 || plan.after.sim.outputPerHour <= 0}
                    title={engineBlocked ? 'Clear the shocks named in the warning above first.' : undefined}
                    onClick={() => callAction('applyRebalance')}
                  >
                    Apply Rebalance
                  </button>
                </div>

                {plan.moves.length === 0 ? (
                  <div className="lp-kpi-sub">
                    No station moves needed — current assignment matches optimal capacity.
                  </div>
                ) : (
                  plan.moves.map((m, idx) => (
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

              <div className="lp-card">
                <div className="lp-section-title">
                  <span>Autonomous Jira Trigger Log</span>
                  <button
                    type="button"
                    className="lp-btn"
                    disabled={busy || !selectedProjectKey}
                    onClick={() => openModalDialog(floorCallRef)}
                    aria-haspopup="dialog"
                    title="Dispatch a Mechanic, Trim/Needle Room, or QC call to Jira with off-standard delay attribution"
                  >
                    + Floor Call (Andon)
                  </button>
                </div>
                {recentEvents.length === 0 ? (
                  <div className="lp-kpi-sub">
                    Create a Jira issue with <code>[BREAKDOWN] M-OL-02</code>, <code>[SUPPLY] Thread / Needle</code>, or{' '}
                    <code>[ABSENT] op-09</code> (or click <strong>+ Floor Call (Andon)</strong> /{' '}
                    <strong>Seed Jira Demo</strong>).
                  </div>
                ) : (
                  recentEvents.slice(0, 5).map((ev) => (
                    <div key={ev.id} className="lp-move-item">
                      <strong>{ev.issueKey}</strong> ({ev.poRiskStatus})
                      {ev.departmentBadge && (
                        <span className="lp-badge lp-badge-blue" style={{ marginLeft: '6px' }}>
                          {ev.departmentBadge}
                        </span>
                      )}{' '}
                      — {ev.summary}
                      <div className="lp-kpi-sub">
                        Commented on: {ev.commentedIssueKeys.join(', ') || 'none'}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </>
      )}
      <GlossaryDialog ref={glossaryRef} />
      <FloorSheetDialog
        ref={floorSheetRef}
        data={data}
        siteUrl={siteUrl || data.siteUrl || ''}
        initialMode={floorSheetRequest.mode}
        openRequestId={floorSheetRequest.seq}
      />
      <CustomStyleDialog
        ref={customStyleRef}
        busy={busy}
        defaultCutoffDate={po.cutoffDate}
        onCreate={handleCreateCustomStyle}
      />
      <FloorCallDialog
        ref={floorCallRef}
        activeLine={activeLine}
        selectedProjectKey={selectedProjectKey}
        busy={busy}
        onDispatch={handleDispatchFloorCall}
      />
    </div>
  );
}

export default App;
