import React, { useEffect, useState } from 'react';

const MACHINE_COLUMNS = [
  { type: 'SNLS', label: 'SNLS (1-Needle)' },
  { type: 'OVERLOCK', label: 'OVERLOCK' },
  { type: 'FLATLOCK', label: 'FLATLOCK' },
  { type: 'ZIGZAG', label: 'ZIGZAG' },
  { type: 'BARTACK', label: 'BARTACK' },
  { type: 'DNLS', label: 'DNLS (2-Needle)' },
  { type: 'QC', label: 'QC Check' },
  { type: 'MANUAL', label: 'MANUAL / Table' },
];

export default function OperatorMatrixTab({
  activeLine,
  shocks,
  busy,
  onUpdateOperator,
}) {
  const [nameDrafts, setNameDrafts] = useState({});

  useEffect(() => {
    const next = {};
    for (const op of activeLine.operators) {
      next[op.id] = op.name;
    }
    setNameDrafts(next);
  }, [activeLine]);

  const absentSet = new Set(
    (shocks || []).filter((s) => s.type === 'ABSENT').map((s) => s.operatorId)
  );
  const opInfoById = new Map(
    activeLine.style.operations.map((op, idx) => [op.id, { ...op, seq: op.seqNo ?? idx + 1 }])
  );

  // Track baseline machine types and assigned SQs per operator
  const seatedTypesByOp = new Map();
  const assignedLabelsByOp = new Map();
  for (const a of activeLine.assignments) {
    const opInfo = opInfoById.get(a.operationId);
    if (!opInfo) continue;
    const tSet = seatedTypesByOp.get(a.operatorId) || new Set();
    tSet.add(opInfo.machineType);
    seatedTypesByOp.set(a.operatorId, tSet);

    const list = assignedLabelsByOp.get(a.operatorId) || [];
    const pct = Math.round((a.share ?? 1) * 100);
    list.push(`SQ ${opInfo.seq}${pct < 100 ? ` (${pct}%)` : ''}`);
    assignedLabelsByOp.set(a.operatorId, list);
  }

  const commitName = (op) => {
    const trimmed = (nameDrafts[op.id] || '').trim();
    if (!trimmed || trimmed === op.name) {
      setNameDrafts((prev) => ({ ...prev, [op.id]: op.name }));
      return;
    }
    onUpdateOperator({
      lineId: activeLine.id,
      operatorId: op.id,
      name: trimmed,
    });
  };

  const cycleSkill = (op, machineType) => {
    const current = op.skills?.[machineType] ?? 0;
    const isSeatedType = seatedTypesByOp.get(op.id)?.has(machineType) ?? false;

    let nextVal = 0;
    if (isSeatedType) {
      // Keep >= 0.85 on operator's currently seated baseline machine type
      nextVal = current >= 0.99 ? 0.85 : 1.0;
    } else if (current < 0.6) {
      nextVal = 0.85;
    } else if (current < 0.98) {
      nextVal = 1.0;
    } else {
      nextVal = 0;
    }

    const nextSkills = { ...(op.skills || {}) };
    if (nextVal < 0.6) {
      delete nextSkills[machineType];
    } else {
      nextSkills[machineType] = nextVal;
    }

    onUpdateOperator({
      lineId: activeLine.id,
      operatorId: op.id,
      skills: nextSkills,
    });
  };

  return (
    <div className="lp-card">
      <div className="lp-section-title">
        <div>
          <span>Operator Roster &amp; Multi-Skill Matrix — {activeLine.name}</span>
          <div className="lp-kpi-sub" style={{ fontWeight: 400, marginTop: '2px' }}>
            Each sewing line has its own dedicated operator team. Edit any name (press Enter or click out)
            or click any machine skill pill to cycle <strong>Off (—) → 85% → 100%</strong> — changes sync
            instantly to Forge storage and update rebalancing (minimum 60% required to assign).
          </div>
        </div>
        <span className="lp-badge lp-badge-blue">
          {activeLine.operators.length - absentSet.size} / {activeLine.operators.length} Present
        </span>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table className="lp-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Operator Name</th>
              <th>Assigned Station(s)</th>
              {MACHINE_COLUMNS.map((col) => (
                <th key={col.type} style={{ textAlign: 'center' }}>
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {activeLine.operators.map((op) => {
              const isAbsent = absentSet.has(op.id);
              const seatedTypes = seatedTypesByOp.get(op.id) || new Set();
              const stations = assignedLabelsByOp.get(op.id) || [];

              return (
                <tr key={op.id} style={isAbsent ? { background: '#fff8f6' } : undefined}>
                  <td>
                    <code>{op.id}</code>
                  </td>
                  <td>
                    <input
                      className="lp-input"
                      style={{ minWidth: '165px' }}
                      disabled={busy}
                      value={nameDrafts[op.id] ?? op.name}
                      onChange={(e) =>
                        setNameDrafts((prev) => ({ ...prev, [op.id]: e.target.value }))
                      }
                      onBlur={() => commitName(op)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                    />
                  </td>
                  <td>
                    {isAbsent ? (
                      <span className="lp-badge lp-badge-red">ABSENT</span>
                    ) : stations.length > 0 ? (
                      <span>{stations.join(' + ')}</span>
                    ) : (
                      <span className="lp-kpi-sub">Floater / Unassigned</span>
                    )}
                  </td>
                  {MACHINE_COLUMNS.map((col) => {
                    const eff = op.skills?.[col.type] ?? 0;
                    const pct = Math.round(eff * 100);
                    const isSeated = seatedTypes.has(col.type);
                    const tier =
                      eff >= 0.98 ? 'primary' : eff >= 0.6 ? 'secondary' : 'none';

                    return (
                      <td key={col.type} style={{ textAlign: 'center' }}>
                        <button
                          type="button"
                          disabled={busy}
                          className={`lp-skill-pill lp-skill-${tier}`}
                          title={
                            isSeated
                              ? `Currently seated on ${col.type} (${pct}%) — click to toggle 85% / 100%`
                              : `Click to cycle ${col.type} skill for ${op.name}`
                          }
                          onClick={() => cycleSkill(op, col.type)}
                        >
                          {eff >= 0.6 ? `${pct}%${isSeated ? ' ●' : ''}` : '—'}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
