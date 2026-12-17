import React, { forwardRef, useEffect, useMemo, useState } from 'react';

const CALL_TYPES = [
  {
    code: 'MECHANIC',
    title: 'Mechanic / Engineering',
    sla: '15m SLA · dept-mechanic',
    desc: 'Machine breakdown, looper timing, trimmer or motor fault',
    presets: [
      'Looper / Needle Timing Fault',
      'Thread Trimmer / Knife Jam',
      'Servo Motor / Foot Pedal Fault',
      'Feed Dog / Tension Failure',
    ],
  },
  {
    code: 'STORES_TRIM',
    title: 'Trim Stores & Needle Room',
    sla: '10m SLA · dept-stores',
    desc: 'Thread cones, broken needle exchange, elastic, labels or folder',
    presets: [
      'Broken Needle Exchange (Needle Control Room)',
      'Sewing Thread Cone Replenishment',
      'Elastic / Piping Tape Roll Shortage',
      'Care & Size Labels Bundle Needed',
      'Folder / Presser Foot Attachment Request',
    ],
  },
  {
    code: 'QUALITY_QC',
    title: 'Inline Quality / AQL',
    sla: '15m SLA · dept-qc',
    desc: 'Stitch defect spike, seam pucker or measurement rework hold',
    presets: ['20', '25', '35'],
  },
];

const FloorCallDialog = forwardRef(function FloorCallDialog(
  { activeLine, selectedProjectKey, busy, onDispatch },
  ref
) {
  const [callType, setCallType] = useState('STORES_TRIM');
  const [machineId, setMachineId] = useState('');
  const [operationId, setOperationId] = useState('');
  const [supplyItem, setSupplyItem] = useState(CALL_TYPES[1].presets[0]);
  const [reworkPct, setReworkPct] = useState('20');
  const [note, setNote] = useState('');
  const [localError, setLocalError] = useState('');

  const stationOptions = useMemo(() => {
    if (!activeLine) return [];
    const opById = new Map(
      activeLine.style.operations.map((o, idx) => [o.id, { ...o, sq: o.seqNo ?? idx + 1 }])
    );
    return activeLine.machines.map((m) => {
      const assign = activeLine.assignments.find((a) => a.machineId === m.id);
      const op = assign ? opById.get(assign.operationId) : null;
      return {
        machineId: m.id,
        operationId: op ? op.id : activeLine.style.operations[0]?.id || '',
        label: op
          ? `${m.id} (${m.machineCode || m.type}) — SQ ${op.sq}: ${op.name}`
          : `${m.id} (${m.machineCode || m.type}) — Standby / Support W/P`,
      };
    });
  }, [activeLine]);

  useEffect(() => {
    if (!activeLine) return;
    const firstActive =
      stationOptions.find((s) => !s.label.includes('Standby')) || stationOptions[0];
    if (firstActive) {
      setMachineId(firstActive.machineId);
      setOperationId(firstActive.operationId);
    }
  }, [activeLine?.id]);

  const handleSelectType = (nextCode) => {
    setCallType(nextCode);
    const cfg = CALL_TYPES.find((c) => c.code === nextCode);
    if (cfg && nextCode !== 'QUALITY_QC') {
      setSupplyItem(cfg.presets[0]);
    }
    setLocalError('');
  };

  const closeDialog = () => {
    const dlg = ref && 'current' in ref ? ref.current : null;
    if (!dlg) return;
    if (typeof dlg.close === 'function' && dlg.open) {
      dlg.close();
    } else {
      dlg.removeAttribute('open');
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLocalError('');
    if (!selectedProjectKey) {
      setLocalError('Select a Jira project in the top bar first.');
      return;
    }
    const res = await onDispatch({
      projectKey: selectedProjectKey,
      lineId: activeLine?.id,
      callType,
      machineId,
      operationId,
      supplyItem,
      reworkPct: Number(reworkPct) || 20,
      note: note.trim(),
    });
    if (res && res.ok) {
      setNote('');
      closeDialog();
    } else if (res && res.error) {
      setLocalError(res.error);
    }
  };

  const activeTypeCfg = CALL_TYPES.find((c) => c.code === callType) || CALL_TYPES[0];

  return (
    <dialog
      ref={ref}
      className="lp-modal"
      style={{ maxWidth: '660px' }}
      aria-labelledby="lp-floorcall-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeDialog();
      }}
    >
      <div className="lp-glossary-head">
        <div>
          <h2 id="lp-floorcall-title" className="lp-glossary-title">
            Shop-Floor Andon Call &amp; Department Dispatch
          </h2>
          <p className="lp-glossary-sub">
            Route a live Jira ticket to <strong>Mechanic</strong>, <strong>Trim Stores &amp; Needle Room</strong>, or{' '}
            <strong>Quality</strong> with off-standard delay attribution + instant U-line rebalance.
          </p>
        </div>
        <button type="button" className="lp-btn" onClick={closeDialog}>
          Close ×
        </button>
      </div>

      <form className="lp-glossary-body" onSubmit={handleSubmit}>
        {localError && <div className="lp-error">{localError}</div>}

        <div className="lp-kpi-label" style={{ marginBottom: '6px' }}>
          1. Target Support Department &amp; Response SLA
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
            gap: '8px',
            marginBottom: '12px',
          }}
        >
          {CALL_TYPES.map((ct) => {
            const active = ct.code === callType;
            return (
              <button
                key={ct.code}
                type="button"
                onClick={() => handleSelectType(ct.code)}
                style={{
                  textAlign: 'left',
                  padding: '9px 10px',
                  borderRadius: '6px',
                  border: active ? '2px solid #0052cc' : '1px solid #dfe1e6',
                  background: active ? '#deebff' : '#ffffff',
                  cursor: 'pointer',
                }}
              >
                <div style={{ fontWeight: 800, fontSize: '12px', color: '#091e42' }}>{ct.title}</div>
                <div style={{ fontSize: '10.5px', fontWeight: 700, color: '#0052cc', marginTop: '2px' }}>
                  {ct.sla}
                </div>
                <div style={{ fontSize: '10.5px', color: '#42526e', marginTop: '3px', lineHeight: 1.3 }}>
                  {ct.desc}
                </div>
              </button>
            );
          })}
        </div>

        {callType !== 'QUALITY_QC' ? (
          <>
            <label className="lp-field" style={{ marginBottom: '10px' }}>
              2. Affected Workstation / Sewing Machine ({activeLine?.name})
              <select
                className="lp-select"
                style={{ width: '100%', marginTop: '4px', boxSizing: 'border-box' }}
                value={machineId}
                onChange={(e) => {
                  const nextM = e.target.value;
                  setMachineId(nextM);
                  const found = stationOptions.find((s) => s.machineId === nextM);
                  if (found) setOperationId(found.operationId);
                }}
              >
                {stationOptions.map((st) => (
                  <option key={st.machineId} value={st.machineId}>
                    {st.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="lp-field" style={{ marginBottom: '10px' }}>
              <span>
                3. {callType === 'STORES_TRIM' ? 'Required Trim / Needle / Accessory Item' : 'Fault Category'}
              </span>
              <div className="lp-chips" style={{ marginTop: '5px', marginBottom: '6px' }}>
                {activeTypeCfg.presets.map((p) => (
                  <button
                    key={p}
                    type="button"
                    className={`lp-chip ${supplyItem === p ? 'active' : ''}`}
                    onClick={() => setSupplyItem(p)}
                  >
                    {p}
                  </button>
                ))}
              </div>
              <input
                className="lp-input"
                style={{ width: '100%', boxSizing: 'border-box' }}
                value={supplyItem}
                onChange={(e) => setSupplyItem(e.target.value)}
                placeholder="Specify thread shade, needle size, folder code, or fault..."
              />
            </div>
          </>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '10px', marginBottom: '10px' }}>
            <label className="lp-field">
              2. Affected Sewing Operation
              <select
                className="lp-select"
                style={{ width: '100%', marginTop: '4px', boxSizing: 'border-box' }}
                value={operationId}
                onChange={(e) => setOperationId(e.target.value)}
              >
                {(activeLine?.style?.operations || []).map((op, idx) => (
                  <option key={op.id} value={op.id}>
                    SQ {op.seqNo ?? idx + 1}: {op.name} ({op.machineCode || op.machineType})
                  </option>
                ))}
              </select>
            </label>
            <label className="lp-field">
              3. Rework Rate (%)
              <select
                className="lp-select"
                style={{ width: '100%', marginTop: '4px', boxSizing: 'border-box' }}
                value={reworkPct}
                onChange={(e) => setReworkPct(e.target.value)}
              >
                <option value="15">15% Rework</option>
                <option value="20">20% Rework</option>
                <option value="30">30% Rework</option>
              </select>
            </label>
          </div>
        )}

        <label className="lp-field" style={{ marginBottom: '12px' }}>
          Optional Floor Note (Shade lot, Needle gauge, Mechanic bay)
          <input
            className="lp-input"
            style={{ width: '100%', marginTop: '4px', boxSizing: 'border-box' }}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. DBx1 #11 needle broken — fragments verified, awaiting Needle Room exchange"
          />
        </label>

        <div
          style={{
            padding: '8px 11px',
            borderRadius: '6px',
            background: '#e3fcef',
            border: '1px solid #abf5d1',
            fontSize: '11.5px',
            color: '#006644',
            marginBottom: '12px',
            lineHeight: 1.4,
          }}
        >
          <strong>Off-Standard Attribution &amp; Instant Rebalance:</strong> Any delay beyond SLA is attributed in Jira to{' '}
          <strong>{activeTypeCfg.title}</strong> as off-standard delay — while
          LinePulse immediately computes a spare-machine / <strong>Couple O:P</strong> rebalance to keep pieces flowing.
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
          <button type="button" className="lp-btn" onClick={closeDialog}>
            Cancel
          </button>
          <button type="submit" className="lp-btn lp-btn-primary" disabled={busy || !selectedProjectKey}>
            {busy ? 'Dispatching to Jira...' : `Dispatch Call to Jira (${selectedProjectKey || 'Project'})`}
          </button>
        </div>
      </form>
    </dialog>
  );
});

export default FloorCallDialog;
