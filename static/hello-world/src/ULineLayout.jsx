import React, { useEffect, useMemo, useRef, useState } from 'react';
import InfoTip from './InfoTip';
import { splitMachineDowntime } from './formatUtils';

export default function ULineLayout({
  activeLine,
  baseline,
  naiveFix,
  plan,
  shocks,
  onRemoveSpareMachine,
  busy = false,
}) {
  const [mode, setMode] = useState('after');
  const [selectedMachineId, setSelectedMachineId] = useState(null);
  const prevLineRef = useRef(activeLine.id);

  useEffect(() => {
    if (prevLineRef.current !== activeLine.id) {
      setMode('after');
      setSelectedMachineId(null);
      prevLineRef.current = activeLine.id;
    }
  }, [activeLine.id]);

  const naiveCap = naiveFix ? naiveFix.capacity : plan.naiveFix.capacity;
  const naiveSim = naiveFix ? naiveFix.sim : plan.naiveFix.sim;
  const supervisorPlan = plan.supervisorFix || null;
  const viewMode = mode === 'supervisor' && !supervisorPlan ? 'after' : mode;

  const simData =
    viewMode === 'before'
      ? baseline.sim
      : viewMode === 'naive'
        ? naiveSim
        : viewMode === 'supervisor'
          ? supervisorPlan.sim
          : plan.after.sim;
  const capObjMap =
    viewMode === 'before'
      ? baseline.capacity.perOperation
      : viewMode === 'naive'
        ? naiveCap.perOperation
        : viewMode === 'supervisor'
          ? supervisorPlan.capacity.perOperation
          : plan.after.capacity.perOperation;
  const lineView =
    viewMode === 'before'
      ? activeLine
      : viewMode === 'naive'
        ? plan.naiveFix.line
        : viewMode === 'supervisor'
          ? supervisorPlan.line
          : plan.after.line;

  // Only full-shift breakdowns count as DOWN; short timed stoppages keep the seat active with a note.
  const { fullDown: downSet, stopMin: stopMinByMachine } = useMemo(
    () => splitMachineDowntime(shocks, activeLine.shiftMinutes || 480),
    [shocks, activeLine.shiftMinutes]
  );
  const absentSet = useMemo(
    () => new Set(shocks.filter((s) => s.type === 'ABSENT').map((s) => s.operatorId)),
    [shocks]
  );

  const bottleneckId = simData.bottleneckOperationId;

  const { topRow, turnSeat, bottomRow, spareSeats, machineSummary, seatMap } = useMemo(() => {
    const opById = new Map(
      lineView.style.operations.map((op, idx) => [op.id, { ...op, displaySeq: op.seqNo ?? idx + 1 }])
    );
    const baselineOpById = new Map(
      activeLine.style.operations.map((op, idx) => [op.id, op.seqNo ?? idx + 1])
    );
    const baselineSeqByMachine = new Map();
    for (const a of activeLine.assignments) {
      const seq = baselineOpById.get(a.operationId);
      if (seq !== undefined) {
        const prev = baselineSeqByMachine.get(a.machineId);
        if (prev === undefined || seq < prev) {
          baselineSeqByMachine.set(a.machineId, seq);
        }
      }
    }
    const operatorById = new Map(lineView.operators.map((o) => [o.id, o]));
    const simPiecesByStationKey = new Map();
    for (const st of simData?.stations || []) {
      simPiecesByStationKey.set(`${st.operatorId}::${st.operationId}::${st.machineId}`, st.pieces);
    }
    const ROTATION_CYCLE_MIN = 10;
    const wipCap = lineView.wipCap || 20;

    // Track all active assignments per operator so we can show Couple O:P walking links
    const opsByOperator = new Map();
    for (const a of lineView.assignments) {
      if (absentSet.has(a.operatorId)) continue;
      const opInfo = opById.get(a.operationId);
      const list = opsByOperator.get(a.operatorId) || [];
      list.push({
        ...a,
        seq: opInfo ? opInfo.displaySeq : 99,
        opName: opInfo ? opInfo.name : a.operationId,
      });
      opsByOperator.set(a.operatorId, list);
    }

    const assignsByMachine = new Map();
    const coveredOpIds = new Set();
    for (const a of lineView.assignments) {
      if (absentSet.has(a.operatorId)) {
        continue;
      }
      const list = assignsByMachine.get(a.machineId) || [];
      list.push(a);
      assignsByMachine.set(a.machineId, list);
      coveredOpIds.add(a.operationId);
    }

    // Ensure EVERY unstaffed operation (in Baseline, Naive Swap where REMOVE_ABSENT stripped
    // assignments, or unstaffed states) stays anchored to its floor machine in red instead of
    // vanishing into the Standby / Spare Machine Pool!
    const unstaffedByMachine = new Map();
    for (const op of lineView.style.operations) {
      if (coveredOpIds.has(op.id)) continue;
      const origAssign =
        lineView.assignments.find(
          (a) => a.operationId === op.id && !assignsByMachine.has(a.machineId)
        ) ||
        activeLine.assignments.find(
          (a) => a.operationId === op.id && !assignsByMachine.has(a.machineId)
        );
      let hostMachineId = origAssign ? origAssign.machineId : null;
      if (!hostMachineId) {
        const candidateMachine = lineView.machines.find(
          (m) => m.type === op.machineType && !assignsByMachine.has(m.id)
        );
        hostMachineId = candidateMachine ? candidateMachine.id : null;
      }
      if (hostMachineId) {
        const uList = unstaffedByMachine.get(hostMachineId) || [];
        uList.push({
          operationId: op.id,
          operatorId: origAssign ? origAssign.operatorId : null,
          machineId: hostMachineId,
        });
        unstaffedByMachine.set(hostMachineId, uList);
      }
    }

    const dedupeSortOps = (rawAssigns) => {
      const seen = new Set();
      const result = [];
      for (const a of rawAssigns) {
        const op = opById.get(a.operationId);
        if (op && !seen.has(op.id)) {
          seen.add(op.id);
          result.push(op);
        }
      }
      return result.sort((x, y) => x.displaySeq - y.displaySeq);
    };

    const seats = lineView.machines.map((m, rawIdx) => {
      const mAssigns = assignsByMachine.get(m.id) || [];
      const mAbsentAssigns = mAssigns.length === 0 ? unstaffedByMachine.get(m.id) || [] : [];
      const isDown = downSet.has(m.id);
      const stopMin = isDown ? 0 : stopMinByMachine.get(m.id) || 0;
      const ops = dedupeSortOps(mAssigns.length > 0 ? mAssigns : mAbsentAssigns);
      // Only operators in the absent set are "Absent". A present operator left without a seat (the
      // domain unassigns them when their machine is down all shift and no free same-type machine exists)
      // is shown as unstaffed for lack of a machine.
      const absentNames = Array.from(
        new Set(
          mAbsentAssigns
            .map((a) => {
              if (!a.operatorId || !absentSet.has(a.operatorId)) return null;
              const o = operatorById.get(a.operatorId);
              return o ? o.name : a.operatorId;
            })
            .filter(Boolean)
        )
      );
      const isUnstaffedAbsent = mAssigns.length === 0 && mAbsentAssigns.length > 0;
      const unstaffedLabel =
        absentNames.length > 0
          ? `Absent: ${absentNames.join(', ')}`
          : isDown
            ? `Unstaffed: no free ${m.type}`
            : 'Unstaffed (0 pcs/h)';
      const minSeq =
        ops.length > 0
          ? Math.min(...ops.map((o) => o.displaySeq))
          : baselineSeqByMachine.get(m.id) ?? 100 + rawIdx;

      const groupedByOp = new Map();
      for (const a of mAssigns) {
        const list = groupedByOp.get(a.operatorId) || [];
        list.push(a);
        groupedByOp.set(a.operatorId, list);
      }

      const operatorBadges = Array.from(groupedByOp.entries()).map(([operatorId, entries]) => {
        const opObj = operatorById.get(operatorId);
        const sortedEntries = [...entries].sort(
          (x, y) =>
            (opById.get(x.operationId)?.displaySeq ?? 99) -
            (opById.get(y.operationId)?.displaySeq ?? 99)
        );
        const allForOp = opsByOperator.get(operatorId) || [];
        const otherMachineSeqs = Array.from(
          new Set(
            allForOp
              .filter((other) => other.machineId !== m.id)
              .map((other) => `SQ ${other.seq}`)
          )
        );
        let shareText = '';
        let inspectorShareText = '100%';
        if (sortedEntries.length > 1) {
          const parts = sortedEntries.map((e) => {
            const seq = opById.get(e.operationId)?.displaySeq ?? '?';
            return `SQ${seq}: ${Math.round((e.share ?? 1) * 100)}%`;
          });
          shareText = ` (${parts.join(' + ')})`;
          inspectorShareText = parts.join(' + ');
        } else {
          const pct = Math.round((sortedEntries[0].share ?? 1) * 100);
          shareText = pct < 100 ? ` (${pct}%)` : '';
          inspectorShareText = `${pct}%`;
        }

        const computeBatchPcs = (entry) => {
          const opInfo = opById.get(entry.operationId);
          const skill = opObj?.skills?.[opInfo?.machineType] ?? 1;
          const mins = (entry.share ?? 1) * ROTATION_CYCLE_MIN;
          const rawPcs = Math.max(1, Math.round((mins * skill) / (opInfo?.smvMin || 0.5)));
          return {
            pcs: Math.min(wipCap, rawPcs),
            mins: Number(mins.toFixed(1)),
            seq: opInfo?.displaySeq ?? '?',
            shiftPcs:
              simPiecesByStationKey.get(
                `${operatorId}::${entry.operationId}::${entry.machineId}`
              ) ?? 0,
          };
        };

        const isMultiOpOperator = allForOp.length > 1;
        let cardBatchLabel = '';
        let rotationSummary = '';
        if (isMultiOpOperator) {
          const localBatches = sortedEntries.map(computeBatchPcs);
          cardBatchLabel =
            localBatches.length > 1
              ? `Sew ~${localBatches.map((b) => b.pcs).join('+')} pcs → switch`
              : `Sew ~${localBatches[0].pcs} pcs → switch`;

          const sortedAll = [...allForOp].sort((x, y) => x.seq - y.seq);
          const allSteps = sortedAll.map((step) => {
            const b = computeBatchPcs(step);
            return `~${b.pcs} pcs @ SQ ${b.seq} (${b.mins}m, ${b.shiftPcs} pcs/shift)`;
          });
          rotationSummary = `${opObj ? opObj.name : operatorId}: ${allSteps.join(' → ')} → repeat`;
        } else {
          const soloShiftPcs =
            simPiecesByStationKey.get(
              `${operatorId}::${sortedEntries[0].operationId}::${sortedEntries[0].machineId}`
            ) ?? 0;
          if (soloShiftPcs > 0) {
            cardBatchLabel = `${soloShiftPcs} pcs/shift`;
          }
        }

        return {
          operatorId,
          operatorName: opObj ? opObj.name : operatorId,
          shareText,
          inspectorShareText,
          isCoupled: otherMachineSeqs.length > 0,
          isMultiOpOperator,
          cardBatchLabel,
          rotationSummary,
          walkTargetLabel: otherMachineSeqs.join(', '),
        };
      });

      const touchesBottleneck = ops.some((o) => o.id === bottleneckId);
      const touchesZero = ops.some((o) => (capObjMap?.[o.id]?.piecesPerHour ?? 0) <= 0.01);

      let tone = 'spare';
      if (isDown || isUnstaffedAbsent || touchesZero) {
        tone = 'down';
      } else if (touchesBottleneck && mAssigns.length > 0) {
        tone = 'bottleneck';
      } else if (mAssigns.length > 0) {
        tone = 'active';
      }

      return {
        machineId: m.id,
        shortId: m.id.replace(/^[a-z0-9-]+-M-/i, '').replace(/^M-/i, ''),
        code: m.machineCode || m.type,
        type: m.type,
        isDown,
        stopMin,
        isUnstaffedAbsent,
        absentNames,
        unstaffedLabel,
        minSeq,
        ops,
        operatorBadges,
        tone,
      };
    });

    // Order active/down machines strictly in operation sequence around the U-shape; keep spares in separate pool below
    const activeSeats = seats
      .filter((s) => s.ops.length > 0 || s.isDown)
      .sort((a, b) => a.minSeq - b.minSeq);
    const spares = seats.filter((s) => s.ops.length === 0 && !s.isDown);

    const byId = new Map(seats.map((s) => [s.machineId, s]));

    let top = [];
    let turn = null;
    let bottom = [];
    if (activeSeats.length <= 4) {
      top = activeSeats;
    } else {
      const half = Math.ceil((activeSeats.length - 1) / 2);
      top = activeSeats.slice(0, half);
      turn = activeSeats[half] || null;
      // Reverse bottom leg so physical flow reads clockwise: Top L->R, Turn Down, Bottom R->L to Packing Exit
      bottom = activeSeats.slice(half + 1).reverse();
    }

    // GSD Machine Details summary counts
    const counts = new Map();
    for (const m of lineView.machines) {
      const key = m.machineCode || m.type;
      const cur = counts.get(key) || { code: key, total: 0, active: 0, down: 0 };
      cur.total += 1;
      if (downSet.has(m.id)) cur.down += 1;
      else if ((assignsByMachine.get(m.id) || []).length > 0) cur.active += 1;
      counts.set(key, cur);
    }

    return {
      topRow: top,
      turnSeat: turn,
      bottomRow: bottom,
      spareSeats: spares,
      machineSummary: Array.from(counts.values()),
      seatMap: byId,
    };
  }, [activeLine, lineView, absentSet, downSet, stopMinByMachine, bottleneckId, capObjMap, simData]);

  const inspectedSeat =
    (selectedMachineId && seatMap.get(selectedMachineId)) ||
    topRow.find((s) => s.tone === 'bottleneck' || s.tone === 'down') ||
    bottomRow.find((s) => s.tone === 'bottleneck' || s.tone === 'down') ||
    topRow[0] ||
    null;

  const renderSeat = (seat) => {
    const isSelected = inspectedSeat && inspectedSeat.machineId === seat.machineId;
    const seqText =
      seat.ops.length > 0
        ? `SQ ${seat.ops.map((o) => o.displaySeq).join(' + ')}`
        : seat.isDown
          ? 'DOWN'
          : 'SPARE';

    return (
      <button
        key={seat.machineId}
        type="button"
        onClick={() => setSelectedMachineId(seat.machineId)}
        className={`lp-uline-seat lp-uline-${seat.tone} ${isSelected ? 'selected' : ''}`}
      >
        <div className="lp-uline-top">
          <span className="lp-uline-code">{seat.code}</span>
          <span className="lp-uline-id">{seat.shortId}</span>
        </div>
        <div className="lp-uline-seq">{seqText}</div>
        {seat.ops.map((o) => (
          <div key={o.id} className="lp-uline-opname" title={`SQ ${o.displaySeq}: ${o.name}`}>
            {seat.ops.length > 1 ? `${o.displaySeq}. ${o.name}` : o.name}
          </div>
        ))}
        {seat.stopMin > 0 && (
          <div className="lp-uline-stop-lbl" title="Short timed stoppage — machine stays in use for the rest of the shift">
            ⏸ {Math.round(seat.stopMin)}m stoppage
          </div>
        )}
        {seat.isUnstaffedAbsent && (
          <div className="lp-uline-absent-lbl">{seat.unstaffedLabel}</div>
        )}
        {seat.operatorBadges.map((b, idx) => (
          <div key={`${b.operatorId}-${idx}`} className="lp-uline-worker">
            <span>
              {b.operatorName}
              {b.shareText}
            </span>
            {b.isCoupled && (
              <span className="lp-uline-couple" title={`Coupled with ${b.walkTargetLabel}`}>
                ↔ {b.walkTargetLabel}
              </span>
            )}
            {b.cardBatchLabel && (
              <span
                className={`lp-uline-batch ${b.isMultiOpOperator ? 'coupled' : ''}`}
                title={b.rotationSummary || b.cardBatchLabel}
              >
                {b.cardBatchLabel}
              </span>
            )}
          </div>
        ))}
        {seat.operatorBadges.length === 0 && !seat.isDown && !seat.isUnstaffedAbsent && (
          <div className="lp-uline-spare-lbl">Standby W/P</div>
        )}
      </button>
    );
  };

  return (
    <div className="lp-card" style={{ marginBottom: '16px' }}>
      <div className="lp-section-title">
        <div>
          <span>
            U-Shaped Floor Machine Layout (GSD) — {activeLine.style.name}
            <InfoTip term="uLine" />
          </span>
          <span className="lp-kpi-sub" style={{ marginLeft: '10px' }}>
            {viewMode === 'before'
              ? `Before: ${baseline.sim.outputPerHour.toFixed(1)} pcs/h`
              : viewMode === 'naive'
                ? `Naive Swap: ${naiveSim.outputPerHour.toFixed(1)} pcs/h`
                : viewMode === 'supervisor'
                  ? `Supervisor Rule of Thumb: ${supervisorPlan.sim.outputPerHour.toFixed(1)} pcs/h`
                  : `After LinePulse Rebalance: ${plan.after.sim.outputPerHour.toFixed(1)} pcs/h`}
          </span>
        </div>

        <div className="lp-segmented" role="group" aria-label="U-line simulation state">
          <button
            type="button"
            className={`lp-seg-btn ${mode === 'before' ? 'active' : ''}`}
            onClick={() => setMode('before')}
          >
            Baseline ({baseline.sim.outputPerHour.toFixed(1)})
          </button>
          <button
            type="button"
            className={`lp-seg-btn ${mode === 'naive' ? 'active naive' : ''}`}
            onClick={() => setMode('naive')}
          >
            Naive Swap ({naiveSim.outputPerHour.toFixed(1)})
          </button>
          {supervisorPlan && (
            <button
              type="button"
              className={`lp-seg-btn ${viewMode === 'supervisor' ? 'active naive' : ''}`}
              onClick={() => setMode('supervisor')}
              title="Whole-operator moves a floor supervisor would make by hand (no Couple O:P splitting)"
            >
              Supervisor Rule ({supervisorPlan.sim.outputPerHour.toFixed(1)})
            </button>
          )}
          <button
            type="button"
            className={`lp-seg-btn ${viewMode === 'after' ? 'active after' : ''}`}
            onClick={() => setMode('after')}
          >
            Rebalanced ({plan.after.sim.outputPerHour.toFixed(1)} pcs/h)
          </button>
        </div>
      </div>

      <div className="lp-dag-legend">
        <span><i className="lp-dot lp-dot-green" /> Active Station</span>
        <span><i className="lp-dot lp-dot-amber" /> Bottleneck Station</span>
        <span><i className="lp-dot lp-dot-red" /> Machine Down / 0-Cap</span>
        <span className="lp-uline-couple">
          ↔ SQ # = Coupled Operator Walking Path (Couple O:P)
          <InfoTip term="couple" />
        </span>
      </div>

      <div className="lp-uline-board">
        <div className="lp-uline-flow-label">INCOMING CUT BUNDLES → TOP LEG (LEFT → RIGHT)</div>
        <div className="lp-uline-row lp-uline-row-top">{topRow.map(renderSeat)}</div>

        {turnSeat && (
          <div className="lp-uline-turn-wrap">
            <div className="lp-uline-turn-hint">↓ U-TURN FLOW ↓</div>
            {renderSeat(turnSeat)}
          </div>
        )}

        {bottomRow.length > 0 && (
          <>
            <div className="lp-uline-row lp-uline-row-bottom">{bottomRow.map(renderSeat)}</div>
            <div className="lp-uline-flow-label" style={{ textAlign: 'right' }}>
              ← PACKING / HANGERS EXIT &nbsp;·&nbsp; BOTTOM LEG (RIGHT → LEFT) ←
            </div>
          </>
        )}

        <div className="lp-uline-spare-pool">
          <div className="lp-uline-flow-label">
            STANDBY / SPARE MACHINE POOL ({spareSeats.length})
          </div>
          {spareSeats.length === 0 ? (
            <div className="lp-kpi-sub">
              No standby spare machines left on this line (add one under STEP 2 if needed).
            </div>
          ) : (
            <div className="lp-uline-spare-grid">
              {spareSeats.map((seat) => (
                <div key={seat.machineId} className="lp-uline-seat-wrap">
                  {renderSeat(seat)}
                  {onRemoveSpareMachine && (
                    <button
                      type="button"
                      className="lp-uline-remove-btn"
                      disabled={busy}
                      title={`Remove standby spare machine ${seat.machineId}`}
                      aria-label={`Remove spare machine ${seat.machineId}`}
                      onClick={() => onRemoveSpareMachine(seat.machineId)}
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {inspectedSeat && (
        <div className="lp-dag-inspector">
          <strong>Selected Workplace:</strong> {inspectedSeat.machineId} ({inspectedSeat.code}){' '}
          {inspectedSeat.isDown ? (
            <>
              <span className="lp-badge lp-badge-red">MACHINE DOWN</span>
              {inspectedSeat.isUnstaffedAbsent && <span> · {inspectedSeat.unstaffedLabel}</span>}
            </>
          ) : inspectedSeat.ops.length > 0 ? (
            <>
              {inspectedSeat.stopMin > 0 && (
                <span className="lp-badge lp-badge-amber" style={{ marginRight: '6px' }}>
                  {Math.round(inspectedSeat.stopMin)}m STOPPAGE
                </span>
              )}
              · Operation(s):{' '}
              <strong>
                {inspectedSeat.ops.map((o) => `SQ ${o.displaySeq} ${o.name} (SMV ${o.smvMin}m)`).join(' + ')}
              </strong>{' '}
              · Operator(s):{' '}
              <strong>
                {inspectedSeat.isUnstaffedAbsent
                  ? inspectedSeat.absentNames.length > 0
                    ? `Absent (${inspectedSeat.absentNames.join(', ')}) — Unstaffed 0 pcs/h`
                    : 'Unstaffed — 0 pcs/h'
                  : inspectedSeat.operatorBadges
                      .map(
                        (b) =>
                          `${b.operatorName} (${b.inspectorShareText}${
                            b.isCoupled ? `, coupled with ${b.walkTargetLabel}` : ''
                          })`
                      )
                      .join(', ')}
              </strong>
              {inspectedSeat.operatorBadges.some((b) => b.rotationSummary) && (
                <div className="lp-kpi-sub" style={{ marginTop: '4px', color: '#403294' }}>
                  <strong>Couple O:P Bundle Switch Rule (10-min cycle):</strong>{' '}
                  {inspectedSeat.operatorBadges
                    .filter((b) => b.rotationSummary)
                    .map((b) => b.rotationSummary)
                    .join(' | ')}
                </div>
              )}
            </>
          ) : (
            <span>· Spare standby machine available for breakdown swap or Couple O:P</span>
          )}
        </div>
      )}

      <div className="lp-gsd-machines-strip">
        <strong>MACHINE DETAILS:</strong>
        {machineSummary.map((item) => (
          <span key={item.code} className="lp-gsd-mchip">
            <strong>{item.code}:</strong> {item.active}/{item.total} active
            {item.down > 0 ? ` (${item.down} down)` : ''}
          </span>
        ))}
        <span className="lp-gsd-mchip">
          <strong>TOTAL W/P:</strong> {lineView.machines.length}
        </span>
      </div>
    </div>
  );
}
