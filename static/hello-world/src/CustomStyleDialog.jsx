import React, { useMemo, useState } from 'react';

const MACHINE_CODES = [
  'OL2N',
  'OL1N',
  'FLFB',
  'DNFC',
  'NLAT',
  'ZZAG',
  'SNLS',
  'DNLS',
  'BTMC',
  'MANU',
  'QC',
];

const SAMPLE_POLO_OPS = [
  { desNo: '50', name: 'Fuse collar & cuff interlining', machineCode: 'MANU', smvMin: 0.24, attachment: 'HEAT FUSING JIG' },
  { desNo: '70', name: 'Attach pocket to front panel', machineCode: 'SNLS', smvMin: 0.42, spcm: '6', attachment: 'EDGE GUIDE FOOT' },
  { desNo: '90 100', name: 'Join placket to front', machineCode: 'SNLS', smvMin: 0.56, spcm: '6', attachment: '12MM PLACKET BINDER' },
  { desNo: '110', name: 'Join shoulder seams', machineCode: 'OL2N', smvMin: 0.31, spcm: '6', bight: '5.0', attachment: 'TAPE FEEDER' },
  { desNo: '130', name: 'Set sleeves (armhole overlock)', machineCode: 'OL2N', smvMin: 0.52, spcm: '6', bight: '5.0', attachment: '' },
  { desNo: '150 160', name: 'Attach collar + collar topstitch', machineCode: 'SNLS', smvMin: 0.64, spcm: '6', attachment: 'C/R COMPENSATING FOOT' },
  { desNo: '180', name: 'Close side seams with care label', machineCode: 'OL2N', smvMin: 0.48, spcm: '6', bight: '5.0', stitchNote: 'INSERT CARE LABEL' },
  { desNo: '200', name: 'Hem bottom & sleeve openings', machineCode: 'FLFB', smvMin: 0.41, spcm: '6', bight: '5.6', attachment: '20MM SWING HEMMER' },
  { desNo: '220', name: 'Bar-tack placket box (x2)', machineCode: 'BTMC', smvMin: 0.28, attachment: 'WITH 3D PLATE' },
  { desNo: '240', name: 'Final trim, QC check & polybag pack', machineCode: 'QC', smvMin: 0.62, attachment: 'AQL GAUGE + POLYBAG' },
];

const SAMPLE_PASTE_TEXT = SAMPLE_POLO_OPS.map(
  (op, idx) => `${idx + 1}\t${op.name}\t${op.machineCode}\t${op.smvMin}\t${op.attachment || ''}`
).join('\n');

function parseRowsClientSide(rawText) {
  const lines = (rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const parsed = [];
  for (const line of lines) {
    const delim = line.includes('\t') ? '\t' : line.includes('|') ? '|' : ',';
    const cols = line.split(delim).map((c) => c.trim().replace(/^["']|["']$/g, ''));
    if (cols.length < 3) continue;
    if (/^(sq|total)/i.test(cols[0] || '')) continue;

    let desNo = '';
    let name = '';
    let spcm = '';
    let machineCode = '';
    let bight = '';
    let attachment = '';
    let stitchNote = '';
    let smvRaw = '';

    if (cols.length >= 8 && Number.isFinite(Number(cols[7])) && Number(cols[7]) > 0) {
      desNo = cols[1] || '';
      name = cols[2] || '';
      spcm = cols[3] || '';
      machineCode = cols[4] || 'SNLS';
      bight = cols[5] || '';
      attachment = cols[6] || '';
      smvRaw = cols[7] || '';
      const lastCol = cols[cols.length - 1] || '';
      if (cols.length >= 9 && lastCol && !Number.isFinite(Number(lastCol))) {
        stitchNote = lastCol;
      }
    } else if (cols.length >= 4 && (/^\d+$/.test(cols[0]) || (Number(cols[3]) > 0 && Number.isFinite(Number(cols[3]))))) {
      name = cols[1] || '';
      machineCode = cols[2] || 'SNLS';
      smvRaw = cols[3] || '';
      attachment = cols[4] || '';
      stitchNote = cols[5] || '';
    } else {
      name = cols[0] || '';
      machineCode = cols[1] || 'SNLS';
      smvRaw = cols[2] || '';
      attachment = cols[3] || '';
    }
    const smvMin = Number(smvRaw);
    if (!name || !Number.isFinite(smvMin) || smvMin <= 0) continue;
    parsed.push({
      desNo,
      name,
      spcm,
      machineCode: machineCode.toUpperCase(),
      bight,
      attachment,
      stitchNote,
      smvMin,
    });
  }
  return parsed;
}

/**
 * Native `<dialog closedby="any">` allowing industrial engineers & judges to create or
 * copy-paste a custom GSD operation breakdown + configure standby spare machines.
 */
const CustomStyleDialog = React.forwardRef(function CustomStyleDialog(
  { busy, onCreate, defaultCutoffDate },
  ref
) {
  const [styleName, setStyleName] = useState('Export Polo Shirt');
  const [styleCode, setStyleCode] = useState('GSD-POLO-01');
  const [manpower, setManpower] = useState('8');
  const [poQuantity, setPoQuantity] = useState('1500');
  const [ops, setOps] = useState(SAMPLE_POLO_OPS.slice(0, 6));
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState(SAMPLE_PASTE_TEXT);
  const [spares, setSpares] = useState([
    { machineCode: 'OL2N', count: 1 },
    { machineCode: 'SNLS', count: 1 },
  ]);
  const [newSpareCode, setNewSpareCode] = useState('OL2N');
  const [newSpareCount, setNewSpareCount] = useState('1');
  const [localError, setLocalError] = useState('');

  const { totalSmv, pitchMin, target100, minMo, validMo } = useMemo(() => {
    const sum = ops.reduce((acc, op) => acc + (Number(op.smvMin) > 0 ? Number(op.smvMin) : 0), 0);
    const mo = Math.round(Number(manpower) || 0);
    const min = Math.ceil(ops.length / 3);
    const pitch = mo > 0 ? sum / mo : 0;
    const t100 = pitch > 0 ? Math.round((mo * 60) / sum) : 0;
    return {
      totalSmv: sum,
      pitchMin: pitch,
      target100: t100,
      minMo: min,
      validMo: mo >= min && mo <= 40,
    };
  }, [ops, manpower]);

  const handleLoadSample = () => {
    setStyleName('Export Polo Shirt');
    setStyleCode('GSD-POLO-01');
    setManpower('8');
    setPoQuantity('1500');
    setOps(SAMPLE_POLO_OPS);
    setSpares([
      { machineCode: 'OL2N', count: 1 },
      { machineCode: 'SNLS', count: 1 },
    ]);
    setLocalError('');
  };

  const handleParsePaste = () => {
    const parsed = parseRowsClientSide(pasteText);
    if (parsed.length < 2) {
      setLocalError(
        'Paste at least 2 valid rows formatted as "SQ, Operation, M/C, SMV" or "Operation, M/C, SMV" (Excel TSV or CSV).'
      );
      return;
    }
    setOps(parsed);
    setPasteOpen(false);
    setLocalError('');
  };

  const updateOp = (idx, field, value) => {
    setOps((prev) => prev.map((row, i) => (i === idx ? { ...row, [field]: value } : row)));
  };

  const removeOp = (idx) => {
    setOps((prev) => (prev.length <= 2 ? prev : prev.filter((_, i) => i !== idx)));
  };

  const addOp = () => {
    setOps((prev) => [
      ...prev,
      { name: `Operation ${prev.length + 1}`, machineCode: 'SNLS', smvMin: 0.35, attachment: '' },
    ]);
  };

  const addSpareItem = () => {
    const cnt = Math.max(1, Math.min(5, Math.round(Number(newSpareCount) || 1)));
    setSpares((prev) => {
      const idx = prev.findIndex((s) => s.machineCode === newSpareCode);
      if (idx >= 0) {
        return prev.map((s, i) => (i === idx ? { ...s, count: Math.min(10, s.count + cnt) } : s));
      }
      return [...prev, { machineCode: newSpareCode, count: cnt }];
    });
  };

  const removeSpareItem = (code) => {
    setSpares((prev) => prev.filter((s) => s.machineCode !== code));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLocalError('');
    if (!styleName.trim()) {
      setLocalError('Style name is required.');
      return;
    }
    if (ops.length < 2) {
      setLocalError('Include at least 2 operations.');
      return;
    }
    if (!validMo) {
      setLocalError(
        `Present Operators (Mo) must be between ${minMo} and 40 for ${ops.length} operations.`
      );
      return;
    }
    const cleanOps = ops.map((op, i) => ({
      seqNo: i + 1,
      ...(op.desNo ? { desNo: String(op.desNo).trim() } : {}),
      name: String(op.name || '').trim(),
      ...(op.spcm ? { spcm: String(op.spcm).trim() } : {}),
      machineCode: String(op.machineCode || 'SNLS').trim(),
      ...(op.bight ? { bight: String(op.bight).trim() } : {}),
      ...(op.attachment ? { attachment: String(op.attachment).trim() } : {}),
      ...(op.stitchNote ? { stitchNote: String(op.stitchNote).trim() } : {}),
      smvMin: Number(op.smvMin),
    }));
    const badOp = cleanOps.find((o) => !o.name || !Number.isFinite(o.smvMin) || o.smvMin <= 0);
    if (badOp) {
      setLocalError(`Every operation needs a name and SMV > 0 (check SQ ${badOp.seqNo}).`);
      return;
    }

    const res = await onCreate({
      styleName: styleName.trim(),
      styleCode: styleCode.trim(),
      manpower: Math.round(Number(manpower)),
      operations: cleanOps,
      spareMachines: spares,
      poQuantity: Math.round(Number(poQuantity) || 1500),
      poCutoffDate: defaultCutoffDate,
    });
    if (res && res.ok) {
      ref?.current?.close?.();
    } else if (res && res.error) {
      setLocalError(res.error);
    }
  };

  return (
    <dialog
      ref={ref}
      className="lp-modal"
      aria-labelledby="lp-custom-style-title"
      closedby="any"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          e.currentTarget.close();
        }
      }}
    >
      <form method="dialog" className="lp-glossary-head">
        <div>
          <h2 id="lp-custom-style-title" className="lp-glossary-title">
            Create / Paste Custom GSD Style &amp; Floor Machines
          </h2>
          <p className="lp-glossary-sub">
            Enter or paste GSD operations from Excel/CSV, set manpower (supports Couple O:P when Mo &lt; Ops),
            and add standby spare machines.
          </p>
        </div>
        <button
          type="submit"
          className="lp-btn"
          aria-label="Close custom style modal"
          style={{ marginLeft: '12px', flexShrink: 0 }}
        >
          Close ✕
        </button>
      </form>

      <form className="lp-glossary-body" onSubmit={handleSubmit}>
        {localError && <div className="lp-error">{localError}</div>}

        <div className="lp-custom-grid">
          <label className="lp-field">
            Style Name
            <input
              className="lp-input"
              value={styleName}
              onChange={(e) => setStyleName(e.target.value)}
              placeholder="e.g. Export Polo Shirt"
            />
          </label>
          <label className="lp-field">
            Style Code
            <input
              className="lp-input"
              value={styleCode}
              onChange={(e) => setStyleCode(e.target.value)}
              placeholder="e.g. GSD-POLO-01"
            />
          </label>
          <label className="lp-field">
            Operators (Mo)
            <input
              className="lp-input"
              type="number"
              min={1}
              max={40}
              value={manpower}
              onChange={(e) => setManpower(e.target.value)}
            />
          </label>
          <label className="lp-field">
            PO Qty (pcs)
            <input
              className="lp-input"
              type="number"
              min={50}
              value={poQuantity}
              onChange={(e) => setPoQuantity(e.target.value)}
            />
          </label>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', margin: '10px 0' }}>
          <button
            type="button"
            className="lp-btn"
            onClick={() => setPasteOpen((v) => !v)}
          >
            {pasteOpen ? 'Hide Paste Box' : 'Paste GSD Table (Excel / CSV)'}
          </button>
          <button
            type="button"
            className="lp-btn"
            onClick={handleLoadSample}
          >
            Load Sample (Polo 10 Ops)
          </button>
          <span className="lp-kpi-sub" style={{ marginLeft: 'auto' }}>
            Total SMV: <strong>{totalSmv.toFixed(3)}m</strong> · Pitch: <strong>{pitchMin.toFixed(2)}m</strong> ·{' '}
            100% Target: <strong>{target100} pcs/h</strong>
            {!validMo && (
              <span style={{ color: '#bf2600', marginLeft: '6px' }}>
                (Need Mo {minMo}..40)
              </span>
            )}
          </span>
        </div>

        {pasteOpen && (
          <div className="lp-card" style={{ marginBottom: '12px', background: '#fafbfc' }}>
            <div className="lp-kpi-label">
              Paste Excel / CSV Rows: <code>SQ, Operation, M/C, SMV[, Attachment]</code> or full 8-column GSD sheet
            </div>
            <textarea
              className="lp-textarea"
              rows={5}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
            />
            <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
              <button type="button" className="lp-btn lp-btn-primary" onClick={handleParsePaste}>
                Parse Pasted Rows
              </button>
            </div>
          </div>
        )}

        <table className="lp-table" style={{ marginBottom: '10px' }}>
          <thead>
            <tr>
              <th>SQ</th>
              <th>Operation Name</th>
              <th>M/C Code</th>
              <th>SMV (min)</th>
              <th>Attachment / Folder (opt.)</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {ops.map((op, idx) => (
              <tr key={idx}>
                <td>{idx + 1}</td>
                <td>
                  <input
                    className="lp-input"
                    style={{ width: '100%' }}
                    value={op.name}
                    onChange={(e) => updateOp(idx, 'name', e.target.value)}
                  />
                </td>
                <td>
                  <select
                    className="lp-select"
                    value={MACHINE_CODES.includes(op.machineCode) ? op.machineCode : 'SNLS'}
                    onChange={(e) => updateOp(idx, 'machineCode', e.target.value)}
                  >
                    {MACHINE_CODES.map((code) => (
                      <option key={code} value={code}>
                        {code}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <input
                    className="lp-input lp-input-sm"
                    type="number"
                    step="0.01"
                    min="0.02"
                    max="60"
                    value={op.smvMin}
                    onChange={(e) => updateOp(idx, 'smvMin', e.target.value)}
                  />
                </td>
                <td>
                  <input
                    className="lp-input"
                    style={{ width: '100%' }}
                    value={op.attachment || ''}
                    placeholder="e.g. 3P INSETOR FOOT"
                    onChange={(e) => updateOp(idx, 'attachment', e.target.value)}
                  />
                </td>
                <td>
                  <button
                    type="button"
                    className="lp-btn"
                    disabled={ops.length <= 2}
                    onClick={() => removeOp(idx)}
                    aria-label={`Remove operation ${idx + 1}`}
                  >
                    ✕
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div style={{ marginBottom: '14px' }}>
          <button type="button" className="lp-btn" onClick={addOp}>
            + Add Operation Row
          </button>
        </div>

        <div className="lp-card" style={{ background: '#fafbfc', marginBottom: '14px' }}>
          <div className="lp-kpi-label" style={{ marginBottom: '6px' }}>
            Standby Spare Machines on Floor (for Breakdown Swaps)
          </div>
          <div className="lp-spare-bar">
            <select
              className="lp-select"
              value={newSpareCode}
              onChange={(e) => setNewSpareCode(e.target.value)}
            >
              {MACHINE_CODES.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
            <input
              className="lp-input lp-input-sm"
              type="number"
              min={1}
              max={5}
              value={newSpareCount}
              onChange={(e) => setNewSpareCount(e.target.value)}
              aria-label="Spare machine count"
            />
            <button type="button" className="lp-btn" onClick={addSpareItem}>
              + Queue Spare
            </button>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginLeft: '6px' }}>
              {spares.length === 0 ? (
                <span className="lp-kpi-sub">No extra spares queued</span>
              ) : (
                spares.map((s) => (
                  <span key={s.machineCode} className="lp-chip">
                    {s.count}× {s.machineCode}{' '}
                    <button
                      type="button"
                      className="lp-chip-x"
                      onClick={() => removeSpareItem(s.machineCode)}
                      aria-label={`Remove spare ${s.machineCode}`}
                    >
                      ×
                    </button>
                  </span>
                ))
              )}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
          <button
            type="button"
            className="lp-btn"
            onClick={() => ref?.current?.close?.()}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="lp-btn lp-btn-primary"
            disabled={busy}
          >
            Create &amp; Simulate Custom Style
          </button>
        </div>
      </form>
    </dialog>
  );
});

export default CustomStyleDialog;
