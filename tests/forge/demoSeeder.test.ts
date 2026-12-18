import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LINE_A, LINE_B, PLANT_PRESET, createLineDemoPo } from '../../src/domain';
import { buildCustomGsdLine } from '../../src/domain/customStyle';
import { parseJiraIssueToShocks } from '../../src/forge/shockParser';
import {
  createInitialPlantState,
  ensureShockBuckets,
  getBaselineAssignments,
  hasBaselineAssignments,
  recomputeLineShocks,
  type PlantState,
} from '../../src/forge/storage';
// @ts-expect-error -- the Custom UI helper is plain JS without type declarations
import { splitMachineDowntime } from '../../static/hello-world/src/formatUtils.js';

const mocks = vi.hoisted(() => {
  let state: PlantState | undefined;
  let nextIssue = 100;
  return {
    getState: () => state,
    setState: (next: PlantState) => {
      state = next;
    },
    nextKey: () => `GP-${nextIssue++}`,
    deleted: [] as string[],
    created: [] as Array<{ summary: string; descriptionParagraphs: string[]; labels: string[] }>,
    createdKeys: [] as string[],
  };
});

vi.mock('../../src/forge/storage', async () => {
  const actual = await vi.importActual<typeof import('../../src/forge/storage')>('../../src/forge/storage');
  return {
    ...actual,
    loadPlantState: vi.fn(async () => JSON.parse(JSON.stringify(mocks.getState())) as PlantState),
    savePlantState: vi.fn(async (next: PlantState) => {
      mocks.setState(JSON.parse(JSON.stringify(next)) as PlantState);
    }),
  };
});

vi.mock('../../src/forge/jiraContext', async () => {
  const actual = await vi.importActual<typeof import('../../src/forge/jiraContext')>('../../src/forge/jiraContext');
  return {
    ...actual,
    createJiraIssue: vi.fn(async (params: { summary: string; descriptionParagraphs: string[]; labels: string[] }) => {
      mocks.created.push(params);
      const key = mocks.nextKey();
      mocks.createdKeys.push(key);
      return { id: key, key };
    }),
    deleteIssueIfExists: vi.fn(async (key: string) => {
      mocks.deleted.push(key);
      return { ok: true, status: 204 };
    }),
    // An issue exists once created and until deleted (a fresh state has no seeded issues to check).
    issueExists: vi.fn(async (key: string) => mocks.createdKeys.includes(key) && !mocks.deleted.includes(key)),
    postIssueComment: vi.fn(async () => undefined),
  };
});

const { seedEnterpriseDemo } = await import('../../src/forge/demoSeeder');
const { commitLineRebalance } = await import('../../src/forge/agentActions');

function stateWithCustomLine(): PlantState {
  const state = createInitialPlantState('GP', '2026-12-17');
  const custom = buildCustomGsdLine({
    styleName: 'Export Polo Shirt',
    styleCode: 'GSD-POLO-01',
    manpower: 3,
    operations: [
      { name: 'Join shoulder seams', machineCode: 'OL2N', smvMin: 0.31 },
      { name: 'Attach collar', machineCode: 'SNLS', smvMin: 0.64 },
      { name: 'Hem bottom', machineCode: 'FLFB', smvMin: 0.41 },
    ],
  });
  state.lines.push(custom);
  ensureShockBuckets(state);
  state.activeLineId = custom.id;
  state.currency = 'LKR';
  return state;
}

describe('seedEnterpriseDemo keeps user work', () => {
  beforeEach(() => {
    mocks.deleted.length = 0;
    mocks.created.length = 0;
    mocks.createdKeys.length = 0;
  });

  it('keeps custom GSD styles, their typed POs and the chosen currency when (re-)seeding the demo', async () => {
    const before = stateWithCustomLine();
    const customId = before.lines.find((l) => l.id.startsWith('line-custom-'))!.id;
    const customPo = { ...before.po, id: 'PO-GSD-POLO-01', styleId: before.lines.at(-1)!.style.styleId, lineId: customId, quantity: 900, completedQty: 0 };
    before.po = customPo;
    mocks.setState(before);

    const seeded = await seedEnterpriseDemo('GP', '2026-12-17', LINE_A.id);

    expect(seeded.poByLine?.[customId]).toEqual(customPo);
    expect(seeded.po.lineId).toBe(LINE_A.id);
    expect(seeded.lines.some((l) => l.id === customId)).toBe(true);
    expect(seeded.currency).toBe('LKR');
    expect(seeded.activeLineId).toBe(LINE_A.id);
    expect(seeded.seeded?.projectKey).toBe('GP');
    expect(seeded.issueShocksByLine?.[customId]).toEqual({});
    expect(seeded.manualShocksByLine?.[customId]).toEqual([]);
    expect(seeded.shocksByLine[customId]).toEqual([]);
    expect((seeded.shocksByLine[LINE_A.id] ?? []).length).toBeGreaterThan(0);
  });

  it('still seeds a preset line when the active line is a custom style', async () => {
    const before = stateWithCustomLine();
    const customId = before.lines.find((l) => l.id.startsWith('line-custom-'))!.id;
    mocks.setState(before);

    const seeded = await seedEnterpriseDemo('GP', '2026-12-17', customId);

    expect(seeded.activeLineId).toBe(LINE_A.id);
    expect(seeded.shocksByLine[customId]).toEqual([]);
  });

  it("seeds Line B with its own operator / machine ids and an issue that routes back to Line B", async () => {
    mocks.setState(createInitialPlantState('GP', '2026-12-17'));

    const seeded = await seedEnterpriseDemo('GP', '2026-12-17', LINE_B.id);

    const expected = [
      { type: 'ABSENT', operatorId: 'b-op-09' },
      { type: 'MACHINE_DOWN', machineId: 'b-M-OL-02' },
    ];
    expect(seeded.activeLineId).toBe(LINE_B.id);
    expect(seeded.po).toMatchObject({ id: 'PO-2041', lineId: LINE_B.id });
    expect(seeded.seeded?.lineId).toBe(LINE_B.id);
    expect(seeded.shocksByLine[LINE_B.id]).toEqual(expected);
    expect(seeded.shocksByLine[LINE_A.id]).toEqual([]);
    expect(seeded.recentEvents[0]?.shocksApplied).toEqual(expected);

    const shockIssue = mocks.created.find((c) => c.labels.includes('linepulse-breakdown'))!;
    expect(shockIssue.summary).toContain(`(${LINE_B.id})`);
    expect(shockIssue.summary).toContain('b-M-OL-02');
    const parsed = parseJiraIssueToShocks(
      { summary: shockIssue.summary, description: shockIssue.descriptionParagraphs.join(' '), labels: shockIssue.labels },
      PLANT_PRESET.lines,
      LINE_A.id
    );
    expect(parsed.lineId).toBe(LINE_B.id);
  });

  it('seeds new issues for BRA after Line A, and is a no-op for the line already seeded', async () => {
    const BRA = 'line-gsd-bra';
    mocks.setState(createInitialPlantState('GP', '2026-12-17'));
    const first = await seedEnterpriseDemo('GP', '2026-12-17', LINE_A.id);
    expect(first.seeded).toMatchObject({ projectKey: 'GP', lineId: LINE_A.id });
    const firstKeys = [first.seeded!.poIssueKey, first.seeded!.shockIssueKey];

    const again = await seedEnterpriseDemo('GP', '2026-12-17', LINE_A.id);
    expect(again.seeded).toEqual(first.seeded);
    expect(mocks.created).toHaveLength(2);

    // The dashboard selects BRA first (it becomes the active line), then Seed Jira Demo sends it.
    const onBra = mocks.getState()!;
    onBra.activeLineId = BRA;
    onBra.po = createLineDemoPo(BRA, onBra.po.cutoffDate)!;
    mocks.setState(onBra);

    const bra = await seedEnterpriseDemo('GP', '2026-12-17', BRA);

    expect(mocks.deleted).toEqual(expect.arrayContaining(firstKeys));
    expect(mocks.created).toHaveLength(4);
    expect(mocks.created[2]!.summary).toContain('[PO-BRA-01]');
    expect(mocks.created[3]!.summary).toContain(`(${BRA})`);
    expect(bra.seeded).toMatchObject({ projectKey: 'GP', lineId: BRA });
    expect(firstKeys).not.toContain(bra.seeded!.poIssueKey);
    expect(bra.activeLineId).toBe(BRA);
    expect(bra.po.id).toBe('PO-BRA-01');
    expect((bra.shocksByLine[BRA] ?? []).length).toBeGreaterThan(0);
    expect(bra.shocksByLine[LINE_A.id]).toEqual([]);

    // A custom active line seeds Line A: with BRA seeded that re-seeds, then it is a no-op.
    const custom = stateWithCustomLine();
    const withCustom = mocks.getState()!;
    withCustom.lines.push(custom.lines.at(-1)!);
    ensureShockBuckets(withCustom);
    withCustom.activeLineId = custom.activeLineId;
    mocks.setState(withCustom);
    const lineA = await seedEnterpriseDemo('GP', '2026-12-17', custom.activeLineId);
    expect(lineA.seeded?.lineId).toBe(LINE_A.id);
    expect(mocks.created).toHaveLength(6);
    const onCustom = mocks.getState()!;
    onCustom.activeLineId = custom.activeLineId;
    mocks.setState(onCustom);
    const unchanged = await seedEnterpriseDemo('GP', '2026-12-17', custom.activeLineId);
    expect(mocks.created).toHaveLength(6);
    expect(unchanged.seeded).toEqual(lineA.seeded);
  });

  it('keeps the cached Jira issue type ids when re-seeding', async () => {
    const before = createInitialPlantState('GP', '2026-12-17');
    before.issueTypeIdByProject = { GP: '10002' };
    mocks.setState(before);

    const seeded = await seedEnterpriseDemo('GP', '2026-12-17', LINE_A.id);

    expect(seeded.issueTypeIdByProject).toEqual({ GP: '10002' });
  });

  it('gives a custom line rebalanced under shocks its nominal stations back when re-seeding clears them', async () => {
    const before = stateWithCustomLine();
    const custom = before.lines.find((l) => l.id.startsWith('line-custom-'))!;
    const nominal = custom.assignments.map((a) => ({ ...a }));
    before.manualShocksByLine![custom.id] = [{ type: 'ABSENT', operatorId: custom.operators[0]!.id }];
    recomputeLineShocks(before, custom.id);
    await commitLineRebalance(before, { lineId: custom.id, todayDate: '2026-12-17' });
    const applied = before.lines.find((l) => l.id === custom.id)!;
    expect(getBaselineAssignments(applied)).toEqual(nominal);
    expect(applied.assignments).not.toEqual(nominal);
    mocks.setState(before);

    const seeded = await seedEnterpriseDemo('GP', '2026-12-17', LINE_A.id);

    const kept = seeded.lines.find((l) => l.id === custom.id)!;
    expect(seeded.shocksByLine[custom.id]).toEqual([]);
    expect(kept.assignments).toEqual(nominal);
    expect(hasBaselineAssignments(kept)).toBe(false);
  });
});

describe('splitMachineDowntime', () => {
  it('treats only full-shift MACHINE_DOWN shocks as breakdowns and sums short stoppages', () => {
    const { fullDown, stopMin } = splitMachineDowntime(
      [
        { type: 'MACHINE_DOWN', machineId: 'A' },
        { type: 'MACHINE_DOWN', machineId: 'B', durationMin: 10 },
        { type: 'MACHINE_DOWN', machineId: 'C', fromMinute: 100, durationMin: 500 },
        { type: 'MACHINE_DOWN', machineId: 'D', durationMin: 480 },
        { type: 'ABSENT', operatorId: 'op-01' },
      ],
      480
    );
    expect([...fullDown].sort()).toEqual(['A', 'D']);
    expect(stopMin.get('B')).toBe(10);
    expect(stopMin.get('C')).toBe(380);
    expect(stopMin.has('A')).toBe(false);
  });

  it('merges windows per machine and clips them to the shift like the domain', () => {
    const { fullDown, stopMin } = splitMachineDowntime(
      [
        { type: 'MACHINE_DOWN', machineId: 'E', durationMin: 240 },
        { type: 'MACHINE_DOWN', machineId: 'E', fromMinute: 240, durationMin: 240 },
        { type: 'MACHINE_DOWN', machineId: 'F', durationMin: 60 },
        { type: 'MACHINE_DOWN', machineId: 'F', fromMinute: 30, durationMin: 60 },
        { type: 'MACHINE_DOWN', machineId: 'G', fromMinute: -30, durationMin: 480 },
        { type: 'MACHINE_DOWN', machineId: 'H', fromMinute: 500 },
      ],
      480
    );
    expect([...fullDown]).toEqual(['E']);
    expect(stopMin.get('F')).toBe(90);
    expect(stopMin.get('G')).toBe(450);
    expect(fullDown.has('H') || stopMin.has('H')).toBe(false);
  });
});
