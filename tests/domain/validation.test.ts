import { describe, expect, it } from 'vitest';
import {
  DomainError,
  LINE_A,
  LINE_B,
  LINE_C,
  topoOrder,
  validateLine,
  validateStyle,
  type ProductionLine,
  type StyleDAG,
} from '../../src/domain';

describe('validation', () => {
  it('validates representative plant presets LINE_A, LINE_B, and LINE_C', () => {
    expect(() => validateLine(LINE_A)).not.toThrow();
    expect(() => validateLine(LINE_B)).not.toThrow();
    expect(() => validateLine(LINE_C)).not.toThrow();
    expect(topoOrder(LINE_A.style)).toHaveLength(LINE_A.style.operations.length);
  });

  it('throws DomainError on a cycle', () => {
    const cyclic: StyleDAG = {
      styleId: 'cyclic',
      name: 'Cyclic',
      operations: [
        { id: 'a', name: 'A', smvMin: 1, machineType: 'SNLS', predecessors: ['b'] },
        { id: 'b', name: 'B', smvMin: 1, machineType: 'SNLS', predecessors: ['a'] },
        { id: 'c', name: 'C', smvMin: 1, machineType: 'MANUAL', predecessors: ['b'] },
      ],
    };
    expect(() => validateStyle(cyclic)).toThrow(DomainError);
  });

  it('throws DomainError on an unknown predecessor', () => {
    const badPred: StyleDAG = {
      styleId: 'bad-pred',
      name: 'Bad Pred',
      operations: [
        { id: 'a', name: 'A', smvMin: 1, machineType: 'SNLS', predecessors: ['missing'] },
      ],
    };
    expect(() => validateStyle(badPred)).toThrow(DomainError);
  });

  it('throws DomainError when an operation has out-degree of 2', () => {
    const forkOut: StyleDAG = {
      styleId: 'fork-out',
      name: 'Fork Out',
      operations: [
        { id: 'a', name: 'A', smvMin: 1, machineType: 'SNLS', predecessors: [] },
        { id: 'b', name: 'B', smvMin: 1, machineType: 'SNLS', predecessors: ['a'] },
        { id: 'c', name: 'C', smvMin: 1, machineType: 'SNLS', predecessors: ['a'] },
        { id: 'd', name: 'D', smvMin: 1, machineType: 'MANUAL', predecessors: ['b', 'c'] },
      ],
    };
    expect(() => validateStyle(forkOut)).toThrow(DomainError);
  });

  it('throws DomainError when there are two sinks', () => {
    const twoSinks: StyleDAG = {
      styleId: 'two-sinks',
      name: 'Two Sinks',
      operations: [
        { id: 'a', name: 'A', smvMin: 1, machineType: 'SNLS', predecessors: [] },
        { id: 'b', name: 'B', smvMin: 1, machineType: 'SNLS', predecessors: [] },
      ],
    };
    expect(() => validateStyle(twoSinks)).toThrow(DomainError);
  });

  it('throws DomainError on a double-booked machine', () => {
    const badLine: ProductionLine = {
      ...LINE_A,
      assignments: LINE_A.assignments.map((a) =>
        a.operatorId === 'op-02' ? { ...a, machineId: 'M-SN-01' } : a
      ),
    };
    expect(() => validateLine(badLine)).toThrow(DomainError);
  });

  it('throws DomainError on a machine-type mismatch', () => {
    const badLine: ProductionLine = {
      ...LINE_A,
      assignments: LINE_A.assignments.map((a) =>
        a.operatorId === 'op-01' ? { ...a, machineId: 'M-OL-07' } : a
      ),
    };
    expect(() => validateLine(badLine)).toThrow(DomainError);
  });
});
