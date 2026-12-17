import React, { useEffect, useMemo, useRef, useState } from 'react';
import InfoTip from './InfoTip';

function buildLayout(operations) {
  const byId = new Map(operations.map((op) => [op.id, op]));
  const memo = new Map();

  const levelOf = (id, trail = new Set()) => {
    if (memo.has(id)) return memo.get(id);
    if (trail.has(id)) return 0;
    const op = byId.get(id);
    if (!op || op.predecessors.length === 0) {
      memo.set(id, 0);
      return 0;
    }
    const nextTrail = new Set(trail);
    nextTrail.add(id);
    const maxPred = Math.max(...op.predecessors.map((p) => levelOf(p, nextTrail)));
    const lvl = maxPred + 1;
    memo.set(id, lvl);
    return lvl;
  };

  const columns = new Map();
  for (const op of operations) {
    const col = levelOf(op.id);
    if (!columns.has(col)) columns.set(col, []);
    columns.get(col).push(op);
  }

  const nodeW = 152;
  const nodeH = 66;
  const gapX = 44;
  const gapY = 20;
  const padX = 16;
  const padY = 18;

  const maxRows = Math.max(1, ...Array.from(columns.values()).map((c) => c.length));
  const totalCols = Math.max(1, columns.size);
  const svgW = padX * 2 + totalCols * nodeW + Math.max(0, totalCols - 1) * gapX;
  const svgH = padY * 2 + maxRows * nodeH + Math.max(0, maxRows - 1) * gapY;

  const coords = new Map();
  for (const [col, list] of columns.entries()) {
    const colHeight = list.length * nodeH + Math.max(0, list.length - 1) * gapY;
    const startY = (svgH - colHeight) / 2;
    list.forEach((op, idx) => {
      coords.set(op.id, {
        x: padX + col * (nodeW + gapX),
        y: startY + idx * (nodeH + gapY),
        w: nodeW,
        h: nodeH,
      });
    });
  }

  return { coords, svgW, svgH };
}

export default function DagFlowGraph({
  activeLine,
  baseline,
  naiveFix,
  plan,
  shocks,
}) {
  const [mode, setMode] = useState('after');
  const [selectedOpId, setSelectedOpId] = useState(null);
  const prevLineRef = useRef(activeLine.id);

  // Same as ULineLayout: a new line starts on the Rebalanced tier with no stale selection.
  useEffect(() => {
    if (prevLineRef.current !== activeLine.id) {
      setMode('after');
      setSelectedOpId(null);
      prevLineRef.current = activeLine.id;
    }
  }, [activeLine.id]);

  const operations = activeLine.style.operations;
  const layout = useMemo(() => buildLayout(operations), [operations]);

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
  const bottleneckId = simData.bottleneckOperationId;
  // The Baseline tier is the raw line, which still lists absent operators: show them as absent, never as staff.
  const absentSet = useMemo(
    () => new Set(shocks.filter((s) => s.type === 'ABSENT').map((s) => s.operatorId)),
    [shocks]
  );

  const capMap = useMemo(() => {
    const targetRate = simData.outputPerHour;
    const byOp = {};
    for (const op of operations) {
      const opAssignments = lineView.assignments.filter((a) => a.operationId === op.id);
      const stations = opAssignments.filter((a) => !absentSet.has(a.operatorId));
      const absentAssignments = opAssignments.filter((a) => absentSet.has(a.operatorId));
      const simStations = simData.stations.filter((s) => s.operationId === op.id);
      const waitMin =
        simStations.reduce((acc, s) => acc + s.starvedSec + s.blockedSec, 0) / 60;
      const piecesPerHour =
        simStations.length > 0
          ? simStations.reduce((acc, s) => acc + s.pieces, 0) / (lineView.shiftMinutes / 60)
          : 0;
      const capObj = capObjMap ? capObjMap[op.id] : null;
      const theoreticalRate = capObj ? capObj.piecesPerHour : piecesPerHour;
      const opSim = simData.operations.find((o) => o.operationId === op.id);
      const effStations =
        Math.round(stations.reduce((sum, a) => sum + (a.share ?? 1), 0) * 100) / 100;
      byOp[op.id] = {
        stationsCount: effStations,
        assignments: stations,
        absentAssignments,
        rate: theoreticalRate,
        waitMin,
        maxQueue: opSim ? opSim.maxQueue : 0,
        isZero:
          stations.length === 0 ||
          (capObj ? capObj.piecesPerHour === 0 : piecesPerHour === 0),
        isBottleneck: op.id === bottleneckId,
        isTight: targetRate > 0 && theoreticalRate > 0 && theoreticalRate <= targetRate * 1.12,
      };
    }
    return byOp;
  }, [operations, lineView, simData, capObjMap, bottleneckId, absentSet]);

  const activeNodeId =
    selectedOpId && operations.some((o) => o.id === selectedOpId) ? selectedOpId : bottleneckId;
  const selectedOp = operations.find((o) => o.id === activeNodeId) || operations[0];
  const selectedStats = selectedOp ? capMap[selectedOp.id] : null;
  const opNamesById = new Map(activeLine.operators.map((op) => [op.id, op.name]));

  const hasMoves = plan.moves.length > 0;
  const effectiveAfterRate = plan.after.sim.outputPerHour;
  const effectiveNaiveRate = naiveSim.outputPerHour;
  const effectiveBeforeRate = baseline.sim.outputPerHour;

  return (
    <div className="lp-card" style={{ marginBottom: '16px' }}>
      <div className="lp-section-title">
        <div>
          <span>Interactive Operation Flow DAG — </span>
          <code>{activeLine.style.name}</code>
          <InfoTip term="dag" />
          <span className="lp-kpi-sub" style={{ marginLeft: '10px' }}>
            {viewMode === 'before'
              ? `Before: ${effectiveBeforeRate.toFixed(1)} pcs/h · Bottleneck: ${bottleneckId}`
              : viewMode === 'naive'
                ? `Naive Swap: ${effectiveNaiveRate.toFixed(1)} pcs/h · Bottleneck: ${bottleneckId}`
                : viewMode === 'supervisor'
                  ? `Supervisor Rule: ${supervisorPlan.sim.outputPerHour.toFixed(1)} pcs/h · Bottleneck: ${bottleneckId}`
                  : `After Rebalance: ${effectiveAfterRate.toFixed(1)} pcs/h · Bottleneck: ${bottleneckId}`}
          </span>
        </div>

        <div className="lp-controls">
          <div className="lp-segmented">
            <button
              type="button"
              className={`lp-seg-btn ${viewMode === 'before' ? 'active' : ''}`}
              onClick={() => setMode('before')}
            >
              Baseline ({effectiveBeforeRate.toFixed(1)})
            </button>
            <button
              type="button"
              className={`lp-seg-btn ${viewMode === 'naive' ? 'active naive' : ''}`}
              onClick={() => setMode('naive')}
            >
              Naive Swap ({effectiveNaiveRate.toFixed(1)})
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
              Rebalanced ({effectiveAfterRate.toFixed(1)} pcs/h)
            </button>
          </div>
        </div>
      </div>

      <div className="lp-dag-legend">
        <span><i className="lp-dot lp-dot-red" /> Zero / Bottleneck</span>
        <span><i className="lp-dot lp-dot-amber" /> Tight / Starving</span>
        <span><i className="lp-dot lp-dot-green" /> Flowing / Balanced</span>
        <span>
          WIP = Node Queue
          <InfoTip term="wip" />
        </span>
        <span className="lp-kpi-sub">
          {shocks.length > 0 ? `${shocks.length} active floor shock(s)` : 'Nominal line conditions'}
          {hasMoves && viewMode !== 'after' ? ' — switch to Rebalanced to watch bottleneck recover' : ''}
        </span>
      </div>

      <div className="lp-dag-scroll">
        <svg
          width={layout.svgW}
          height={layout.svgH}
          viewBox={`0 0 ${layout.svgW} ${layout.svgH}`}
          className="lp-dag-svg"
          role="img"
          aria-label="Sewing line operation dependency graph"
        >
          <defs>
            <marker
              id="lp-arrow"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#7a869a" />
            </marker>
          </defs>

          {operations.flatMap((op) => {
            const toBox = layout.coords.get(op.id);
            if (!toBox) return [];
            return op.predecessors.map((predId) => {
              const fromBox = layout.coords.get(predId);
              if (!fromBox) return null;
              const x1 = fromBox.x + fromBox.w;
              const y1 = fromBox.y + fromBox.h / 2;
              const x2 = toBox.x - 2;
              const y2 = toBox.y + toBox.h / 2;
              const midX = (x1 + x2) / 2;
              const d = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
              const isEdgeHot =
                capMap[predId]?.isZero || capMap[op.id]?.isBottleneck;
              const edgeStroke =
                isEdgeHot && viewMode === 'before'
                  ? '#de350b'
                  : isEdgeHot && (viewMode === 'naive' || viewMode === 'supervisor')
                    ? '#ff8b00'
                    : '#97a0af';
              return (
                <path
                  key={`${predId}->${op.id}`}
                  d={d}
                  fill="none"
                  stroke={edgeStroke}
                  strokeWidth={isEdgeHot && viewMode !== 'after' ? 2.2 : 1.6}
                  strokeDasharray={viewMode === 'after' ? '5 3' : undefined}
                  markerEnd="url(#lp-arrow)"
                />
              );
            });
          })}

          {operations.map((op) => {
            const box = layout.coords.get(op.id);
            if (!box) return null;
            const st = capMap[op.id];
            const isSelected = op.id === activeNodeId;

            let fill = '#e3fcef';
            let stroke = '#00875a';
            let textCol = '#006644';
            if (st.isZero || st.isBottleneck) {
              if ((viewMode === 'after' || viewMode === 'supervisor') && !st.isZero) {
                fill = '#fffae6';
                stroke = '#ff991f';
                textCol = '#974f0c';
              } else {
                fill = '#ffebe6';
                stroke = '#de350b';
                textCol = '#bf2600';
              }
            } else if (st.isTight) {
              fill = '#fffae6';
              stroke = '#ff991f';
              textCol = '#974f0c';
            }

            const shortName = op.name.length > 21 ? `${op.name.slice(0, 19)}…` : op.name;

            return (
              <g
                key={op.id}
                transform={`translate(${box.x}, ${box.y})`}
                style={{ cursor: 'pointer' }}
                onClick={() => setSelectedOpId(op.id)}
              >
                <rect
                  width={box.w}
                  height={box.h}
                  rx="8"
                  fill={fill}
                  stroke={isSelected ? '#0052cc' : stroke}
                  strokeWidth={isSelected ? 2.6 : 1.5}
                />
                <text x="10" y="19" fontSize="11" fontWeight="700" fill="#172b4d">
                  {shortName}
                </text>
                <text x="10" y="36" fontSize="10" fill="#5e6c84">
                  {op.machineCode || op.machineType} · {op.smvMin.toFixed(2)}m · {st.stationsCount} eff
                </text>
                <text x="10" y="53" fontSize="10.5" fontWeight="700" fill={textCol}>
                  {st.rate.toFixed(1)} pcs/h · WIP {st.maxQueue}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {selectedOp && selectedStats && (
        <div className="lp-dag-inspector">
          <div>
            <strong>Selected Station: {selectedOp.name}</strong> ({selectedOp.id}) · Machine{' '}
            <code>{selectedOp.machineType}</code> · SMV {selectedOp.smvMin} min
          </div>
          <div className="lp-kpi-sub" style={{ marginTop: '4px' }}>
            Assigned ({viewMode}):{' '}
            {selectedStats.assignments.length === 0
              ? 'None (starving downstream operations)'
              : selectedStats.assignments
                  .map((a) => {
                    const name = opNamesById.get(a.operatorId) || a.operatorId;
                    const sharePct = Math.round((a.share ?? 1) * 100);
                    return sharePct < 100
                      ? `${name} (${sharePct}%) @ ${a.machineId}`
                      : `${name} @ ${a.machineId}`;
                  })
                  .join(', ')}{' '}
            {selectedStats.absentAssignments.length > 0 && (
              <>
                · Absent:{' '}
                {Array.from(
                  new Set(
                    selectedStats.absentAssignments.map((a) => opNamesById.get(a.operatorId) || a.operatorId)
                  )
                ).join(', ')}{' '}
              </>
            )}
            · Wait: {selectedStats.waitMin.toFixed(1)} min · Max WIP Queue: {selectedStats.maxQueue}
          </div>
        </div>
      )}
    </div>
  );
}
