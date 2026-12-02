import React, { useEffect, useState } from 'react';
import { invoke, view } from '@forge/bridge';
import DagFlowGraph from './DagFlowGraph';
import { formatMoney, riskBadgeClass } from './formatUtils';
import HandoverTab from './HandoverTab';
import IssuePanelView from './IssuePanelView';

function App() {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [actionNotice, setActionNotice] = useState('');
  const [activeTab, setActiveTab] = useState('dag');
  const [isIssuePanel, setIsIssuePanel] = useState(false);
  const [panelIssueKey, setPanelIssueKey] = useState(null);
  const [smvDrafts, setSmvDrafts] = useState({});
  const [poQtyDraft, setPoQtyDraft] = useState('');
  const [poCutoffDraft, setPoCutoffDraft] = useState('');

  const syncDraftsFromPayload = (payload) => {
    const nextSmvs = {};
    for (const op of payload.activeLine.style.operations) {
      nextSmvs[op.id] = String(op.smvMin);
    }
    setSmvDrafts(nextSmvs);
    setPoQtyDraft(String(payload.po.quantity));
    setPoCutoffDraft(payload.po.cutoffDate);
  };

  const callAction = async (fnName, payload, refreshIssuePanel = false) => {
    setBusy(true);
    setError('');
    setActionNotice('');
    try {
      let res = await invoke(fnName, payload);
      if (res && res.actionNotice) {
        setActionNotice(res.actionNotice);
      }
      if ((isIssuePanel || refreshIssuePanel) && panelIssueKey && fnName !== 'getIssuePanelContext') {
        res = await invoke('getIssuePanelContext', { issueKey: panelIssueKey });
        if (fnName === 'applyRebalance') {
          setActionNotice(`Rebalance applied & commented on linked PO / ${panelIssueKey}.`);
        }
      }
      setData(res);
      syncDraftsFromPayload(res);
    } catch (err) {
      setError(err && err.message ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const ctx = await view.getContext();
        const ext = ctx && ctx.extension ? ctx.extension : {};
        const issueKey = ext.issue && ext.issue.key ? ext.issue.key : null;
        const issueMode = ext.type === 'jira:issuePanel' || Boolean(issueKey);
        if (!cancelled) {
          setIsIssuePanel(issueMode);
          setPanelIssueKey(issueKey);
        }
        const initialFn = issueMode ? 'getIssuePanelContext' : 'getDashboardState';
        const res = await invoke(initialFn, issueKey ? { issueKey } : undefined);
        if (!cancelled) {
          setData(res);
          syncDraftsFromPayload(res);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err && err.message ? err.message : String(err));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!data) {
    return (
      <div className="lp-shell">
        <div className="lp-card">
          {error ? <div className="lp-error">{error}</div> : 'Loading LinePulse Execution Twin...'}
        </div>
      </div>
    );
  }

  if (isIssuePanel) {
    return (
      <IssuePanelView
        data={data}
        busy={busy}
        error={error}
        actionNotice={actionNotice}
        onRefresh={() => callAction('getIssuePanelContext', { issueKey: panelIssueKey }, true)}
        onPostPlan={(issueKey) => callAction('postIssuePlan', { issueKey }, true)}
        onApplyRebalance={(issueKey) => callAction('applyRebalance', { issueKey }, true)}
        onPostHandover={(issueKey) =>
          callAction('postHandoverToJira', { issueKey, lineId: data.activeLineId, currency: data.currency }, true)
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
  } = data;

  const { plan, afterEconomics, economicsDiff, afterPoRisk } = rebalancePreview;
  const fx = payroll.fxLkrPerUsd;
  const effectiveNaive = naiveFix || (plan && plan.naiveFix ? { ...plan.naiveFix, poRisk: afterPoRisk } : null);
  const showNaiveTier =
    Boolean(effectiveNaive) &&
    plan.naiveFix &&
    plan.naiveFix.moves.length > 0 &&
    Math.abs(effectiveNaive.sim.outputPerHour - baseline.sim.outputPerHour) > 0.05;

  const absentSet = new Set(shocks.filter((s) => s.type === 'ABSENT').map((s) => s.operatorId));
  const downSet = new Set(shocks.filter((s) => s.type === 'MACHINE_DOWN').map((s) => s.machineId));

  const toggleAbsent = (operatorId) => {
    const next = absentSet.has(operatorId)
      ? shocks.filter((s) => !(s.type === 'ABSENT' && s.operatorId === operatorId))
      : [...shocks, { type: 'ABSENT', operatorId }];
    callAction('runCustomSimulation', { lineId: activeLineId, shocks: next });
  };

  const toggleMachineDown = (machineId) => {
    const next = downSet.has(machineId)
      ? shocks.filter((s) => !(s.type === 'MACHINE_DOWN' && s.machineId === machineId))
      : [...shocks, { type: 'MACHINE_DOWN', machineId }];
    callAction('runCustomSimulation', { lineId: activeLineId, shocks: next });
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
    });
  };

  const stationByOp = {};
  for (const s of baseline.sim.stations) {
    if (!stationByOp[s.operationId]) {
      stationByOp[s.operationId] = { starvedSec: 0, blockedSec: 0, downSec: 0, pieces: 0 };
    }
    stationByOp[s.operationId].starvedSec += s.starvedSec;
    stationByOp[s.operationId].blockedSec += s.blockedSec;
    stationByOp[s.operationId].downSec += s.downSec;
    stationByOp[s.operationId].pieces += s.pieces;
  }

  const simOpById = {};
  for (const opSim of baseline.sim.operations) {
    simOpById[opSim.operationId] = opSim;
  }

  return (
    <div className="lp-shell">
      <div className="lp-header">
        <div>
          <div className="lp-title-row">
            <h1 className="lp-title">LinePulse Execution Twin</h1>
            <span className="lp-badge lp-badge-blue">{activeLine.dataSource} data</span>
          </div>
          <p className="lp-subtitle">
            Deterministic Apparel Line Simulator, Jira Exception Sync &amp; Operator Economics
          </p>
        </div>

        <div className="lp-controls">
          <select
            className="lp-select"
            value={activeLineId}
            disabled={busy}
            onChange={(e) => callAction('selectLine', { lineId: e.target.value })}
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
            onChange={(e) => callAction('setCurrency', { currency: e.target.value })}
          >
            <option value="USD">USD ($)</option>
            <option value="LKR">LKR (Rs.)</option>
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
            onClick={() => callAction('seedDemoScenario', { projectKey: selectedProjectKey })}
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
            className="lp-btn"
            disabled={busy}
            onClick={() => callAction('resetDemoScenario')}
          >
            Reset
          </button>
        </div>
      </div>

      {error && <div className="lp-error">{error}</div>}
      {actionNotice && (
        <div className="lp-banner" style={{ background: '#e3fcef', color: '#006644', borderColor: '#abf5d1' }}>
          <span>{actionNotice}</span>
        </div>
      )}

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
          Operations &amp; DAG Twin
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
        <HandoverTab
          data={data}
          busy={busy}
          onPostHandover={(issueKey) =>
            callAction('postHandoverToJira', { issueKey, lineId: activeLineId, currency })
          }
        />
      ) : (
        <>
          <div className="lp-kpis">
            <div className="lp-card">
              <div className="lp-kpi-label">
                {showNaiveTier ? 'Line Output (Raw → Naive → LinePulse)' : 'Line Output (Before → After)'}
              </div>
              <div className="lp-kpi-value" style={showNaiveTier ? { fontSize: '19px' } : undefined}>
                {showNaiveTier
                  ? `${baseline.sim.outputPerHour.toFixed(1)} → ${effectiveNaive.sim.outputPerHour.toFixed(1)} → ${plan.after.sim.outputPerHour.toFixed(1)} pcs/h`
                  : `${baseline.sim.outputPerHour.toFixed(1)} → ${plan.after.sim.outputPerHour.toFixed(1)} pcs/h`}
              </div>
              <div className="lp-kpi-sub">
                Shift Total: {baseline.sim.totalOutput} → {plan.after.sim.totalOutput} pcs{' '}
                {plan.outputGainVsNaivePct !== null && plan.outputGainVsNaivePct > 0.5
                  ? `(+${plan.outputGainVsNaivePct.toFixed(0)}% vs naive machine swap)`
                  : `(+${economicsDiff.extraPieces} pcs)`}
              </div>
            </div>

            <div className="lp-card">
              <div className="lp-kpi-label">Operator Wait Time</div>
              <div className="lp-kpi-value">
                {baseline.sim.operatorWaitPct.toFixed(1)}% → {plan.after.sim.operatorWaitPct.toFixed(1)}%
              </div>
              <div className="lp-kpi-sub">
                {effectiveNaive && Math.abs(effectiveNaive.sim.operatorWaitPct - baseline.sim.operatorWaitPct) > 0.1
                  ? `Naive swap: ${effectiveNaive.sim.operatorWaitPct.toFixed(1)}% · Eff: ${baseline.sim.lineEfficiencyPct.toFixed(1)}% → ${plan.after.sim.lineEfficiencyPct.toFixed(1)}%`
                  : `Line Efficiency: ${baseline.sim.lineEfficiencyPct.toFixed(1)}% → ${plan.after.sim.lineEfficiencyPct.toFixed(1)}%`}
              </div>
            </div>

            <div className="lp-card">
              <div className="lp-kpi-label">
                Vessel Cutoff ({po.id} · {po.cutoffDate})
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
                {Number.isFinite(afterPoRisk.slackHours) ? `${afterPoRisk.slackHours.toFixed(1)}h` : '∞'}
              </div>
            </div>

            <div className="lp-card">
              <div className="lp-kpi-label">Shift Economics ({currency})</div>
              <div className="lp-kpi-value">
                +${economicsDiff.extraRevenueUSD.toFixed(2)} FOB
              </div>
              <div className="lp-kpi-sub">
                Unit Labour:{' '}
                {formatMoney(afterEconomics.labourCostPerPieceLKR, currency, fx)} · Bonus Pool:{' '}
                {formatMoney(afterEconomics.teamIncentivePoolLKR, currency, fx)}
              </div>
            </div>
          </div>

          <DagFlowGraph
            activeLine={activeLine}
            baseline={baseline}
            naiveFix={effectiveNaive}
            plan={plan}
            shocks={shocks}
          />

          <div className="lp-grid-2">
        <div className="lp-card">
          <div className="lp-section-title">
            <span>
              Style DAG Stations ({activeLine.style.name}) — Bottleneck:{' '}
              <code>{baseline.capacity.bottleneckOperationId}</code>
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
              Order Qty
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
                value={poCutoffDraft}
                onChange={(e) => setPoCutoffDraft(e.target.value)}
              />
            </label>
          </div>

          <table className="lp-table">
            <thead>
              <tr>
                <th>Operation</th>
                <th>Machine</th>
                <th>SMV (min)</th>
                <th>Stations</th>
                <th>Cap (pcs/h)</th>
                <th>Wait (min)</th>
                <th>Max WIP</th>
              </tr>
            </thead>
            <tbody>
              {activeLine.style.operations.map((op) => {
                const cap = baseline.capacity.perOperation[op.id];
                const simOp = simOpById[op.id];
                const st = stationByOp[op.id] || { starvedSec: 0, blockedSec: 0 };
                const isBottleneck = op.id === baseline.capacity.bottleneckOperationId;
                return (
                  <tr key={op.id} className={isBottleneck ? 'lp-row-bottleneck' : ''}>
                    <td>
                      <strong>{op.name}</strong>
                      {isBottleneck && (
                        <>
                          {' '}
                          <span className="lp-badge lp-badge-red">Bottleneck</span>
                        </>
                      )}
                    </td>
                    <td>{op.machineType}</td>
                    <td>
                      <input
                        className="lp-input-sm"
                        type="number"
                        step="0.05"
                        min="0.05"
                        value={smvDrafts[op.id] ?? op.smvMin}
                        onChange={(e) =>
                          setSmvDrafts({ ...smvDrafts, [op.id]: e.target.value })
                        }
                      />
                    </td>
                    <td>{cap ? cap.stations : 0}</td>
                    <td>{cap ? cap.piecesPerHour.toFixed(1) : '0.0'}</td>
                    <td>{((st.starvedSec + st.blockedSec) / 60).toFixed(1)}</td>
                    <td>{simOp ? simOp.maxQueue : 0}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div className="lp-card">
            <div className="lp-section-title">
              <span>What-If Floor Shocks</span>
              <span className="lp-badge lp-badge-amber">{shocks.length} active</span>
            </div>

            <div className="lp-kpi-label">Toggle Absent Operators</div>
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

            <div className="lp-kpi-label">Toggle Machine Breakdowns</div>
            <div className="lp-chips">
              {activeLine.machines.slice(0, 12).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  disabled={busy}
                  className={`lp-chip ${downSet.has(m.id) ? 'active' : ''}`}
                  onClick={() => toggleMachineDown(m.id)}
                >
                  {m.id} ({m.type})
                </button>
              ))}
            </div>
          </div>

          <div className="lp-card">
            <div className="lp-section-title">
              <span>Recommended Rebalance Moves ({plan.moves.length})</span>
              <button
                className="lp-btn lp-btn-success"
                disabled={busy || plan.moves.length === 0}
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
                <div key={`${m.operatorId}-${idx}`} className="lp-move-item">
                  <strong>{m.kind}</strong>: {m.reason}
                </div>
              ))
            )}
          </div>

          <div className="lp-card">
            <div className="lp-section-title">
              <span>Autonomous Jira Trigger Log</span>
            </div>
            {recentEvents.length === 0 ? (
              <div className="lp-kpi-sub">
                Create a Jira issue with <code>[BREAKDOWN] M-OL-02</code> or{' '}
                <code>[ABSENT] op-09</code> (or click Seed Jira Demo) to see live trigger alerts.
              </div>
            ) : (
              recentEvents.slice(0, 5).map((ev) => (
                <div key={ev.id} className="lp-move-item">
                  <strong>{ev.issueKey}</strong> ({ev.poRiskStatus}) — {ev.summary}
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
    </div>
  );
}

export default App;
