import React from 'react';
import { formatMoney, riskBadgeClass } from './formatUtils';
import InfoTip from './InfoTip';

export default function HandoverTab({
  data,
  busy,
  onPostHandover,
  onOpenFloorSheet,
}) {
  const {
    activeLine,
    currency,
    po,
    payroll,
    seeded,
    handoverBrief,
  } = data;

  const fx = payroll.fxLkrPerUsd;
  const rows = handoverBrief?.operatorPayAndAssignments || [];
  const shiftEcon = handoverBrief?.shiftEconomics;

  return (
    <div>
      <div className="lp-banner">
        <div>
          <strong>Shift Handover &amp; Fair Operator Bonus Sheet</strong> ({activeLine.name} ·{' '}
          {activeLine.id.startsWith('line-custom-') ? 'custom GSD' : activeLine.dataSource} data)
          <div className="lp-kpi-sub">
            Export PO: {po.id} (Cutoff {po.cutoffDate}) · Target PO Issue:{' '}
            <strong>{seeded ? seeded.poIssueKey : 'Seed Jira Demo first'}</strong>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {onOpenFloorSheet && (
            <button type="button" className="lp-btn" onClick={() => onOpenFloorSheet('after')}>
              Print / Export Floor Sheet
            </button>
          )}
          <button
            type="button"
            className="lp-btn lp-btn-primary"
            disabled={busy || !seeded?.poIssueKey}
            onClick={() => onPostHandover(seeded?.poIssueKey)}
          >
            Post Shift Handover to Jira PO
          </button>
        </div>
      </div>

      <div className="lp-kpis">
        <div className="lp-card">
          <div className="lp-kpi-label">Projected Output (Rebalanced)</div>
          <div className="lp-kpi-value">
            {(handoverBrief?.projectedOutputPerHour ?? 0).toFixed(1)} pcs/h
          </div>
          <div className="lp-kpi-sub">
            PO Cutoff Status:{' '}
            <span className={riskBadgeClass(handoverBrief?.poRiskAfterRebalance)}>
              {handoverBrief?.poRiskAfterRebalance}
            </span>
          </div>
        </div>

        <div className="lp-card">
          <div className="lp-kpi-label">Total Shift Wage Bill ({currency})</div>
          <div className="lp-kpi-value">
            {formatMoney(shiftEcon?.totalWageBillLkr, currency, fx)}
          </div>
          <div className="lp-kpi-sub">
            Unit Labour Cost: {formatMoney(shiftEcon?.unitLabourCostLkr, currency, fx)} / pc
            <InfoTip term="unitLabourCost" />
          </div>
        </div>

        <div className="lp-card">
          <div className="lp-kpi-label">Fair Team Bonus Pool ({currency})</div>
          <div className="lp-kpi-value">
            {formatMoney(shiftEcon?.totalTeamBonusPoolLkr, currency, fx)}
          </div>
          <div className="lp-kpi-sub">
            Efficiency: {(handoverBrief?.lineEfficiencyPct ?? 0).toFixed(1)}% · Wait:{' '}
            {(handoverBrief?.operatorWaitPct ?? 0).toFixed(1)}%
          </div>
        </div>
      </div>

      <div className="lp-card">
        <div className="lp-section-title">
          <span>Operator Station Roster &amp; Fair Pay Ledger ({rows.length} operators)</span>
          <span className="lp-badge lp-badge-blue">7 Global Currencies · Active: {currency}</span>
        </div>

        <table className="lp-table">
          <thead>
            <tr>
              <th>Operator</th>
              <th>Assigned Operation</th>
              <th>Machine</th>
              <th>
                Base Pay
                <InfoTip term="basePay" />
              </th>
              <th>
                Attendance Bonus
                <InfoTip term="attendanceBonus" />
              </th>
              <th>
                Team Incentive
                <InfoTip term="teamIncentive" />
              </th>
              <th>Total ({currency})</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const totalLkr = row.totalPayLkr;
              const baseLkr = row.basePayLkr ?? row.basePayUsd * fx;
              const attLkr = row.attendanceBonusLkr ?? row.attendanceBonusUsd * fx;
              const pieceLkr = row.pieceBonusLkr ?? row.pieceBonusUsd * fx;
              return (
                <tr key={row.operatorId}>
                  <td>
                    <strong>{row.operatorName}</strong>
                  </td>
                  <td>
                    {row.isCoupled && (
                      <span className="lp-badge lp-badge-purple" style={{ marginRight: '6px' }}>
                        Couple O:P
                      </span>
                    )}
                    {row.operationName}
                  </td>
                  <td>
                    <code>{row.machineId}</code>
                  </td>
                  <td>{formatMoney(baseLkr, currency, fx)}</td>
                  <td>{formatMoney(attLkr, currency, fx)}</td>
                  <td>{formatMoney(pieceLkr, currency, fx)}</td>
                  <td>
                    <strong>{formatMoney(totalLkr, currency, fx)}</strong>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
