import { describe, expect, it } from 'vitest';
import {
  DEMO_SHOCKS,
  LINE_A,
  applyShocks,
  computeCapacity,
  type ProductionLine,
} from '../../src/domain';

describe('capacity', () => {
  it('identifies neck-topstitch at ~92.7 pcs/h as baseline bottleneck for LINE_A', () => {
    const effective = applyShocks(LINE_A, []);
    const cap = computeCapacity(LINE_A, effective);

    expect(cap.bottleneckOperationId).toBe('neck-topstitch');
    expect(cap.linePiecesPerHour).toBeGreaterThanOrEqual(92.6);
    expect(cap.linePiecesPerHour).toBeLessThanOrEqual(92.8);
  });

  it('returns 0 line capacity and bottleneck neck-rib-attach under DEMO_SHOCKS', () => {
    const effective = applyShocks(LINE_A, DEMO_SHOCKS);
    const cap = computeCapacity(LINE_A, effective);

    expect(cap.linePiecesPerHour).toBe(0);
    expect(cap.bottleneckOperationId).toBe('neck-rib-attach');
    expect(cap.perOperation['neck-rib-attach']?.piecesPerHour).toBe(0);
  });

  it('halves a station rate for a 50% machine-down window', () => {
    const singleOpLine: ProductionLine = {
      id: 'single',
      name: 'Single',
      style: {
        styleId: 's1',
        name: 'Single',
        operations: [{ id: 'op1', name: 'Op 1', smvMin: 1.0, machineType: 'SNLS', predecessors: [] }],
      },
      operators: [{ id: 'w1', name: 'W1', skills: { SNLS: 1.0 } }],
      machines: [{ id: 'm1', type: 'SNLS' }],
      assignments: [{ operatorId: 'w1', operationId: 'op1', machineId: 'm1' }],
      wipCap: 10,
      shiftMinutes: 60,
      dataSource: 'representative',
    };

    const fullCap = computeCapacity(singleOpLine, applyShocks(singleOpLine, []));
    const halfCap = computeCapacity(
      singleOpLine,
      applyShocks(singleOpLine, [{ type: 'MACHINE_DOWN', machineId: 'm1', fromMinute: 0, durationMin: 30 }])
    );

    expect(fullCap.linePiecesPerHour).toBeCloseTo(60, 6);
    expect(halfCap.linePiecesPerHour).toBeCloseTo(30, 6);
  });
});
