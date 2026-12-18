// @ts-expect-error -- the project compiles without Node typings (lib ES2022 only); vitest runs on Node
import { existsSync } from 'node:fs';
// @ts-expect-error -- the project compiles without Node typings (lib ES2022 only); vitest runs on Node
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

declare const URL: new (url: string, base?: string) => object;

// The Custom UI is plain React 16 (JSX) from static/hello-world, rendered to static HTML here. Its own
// node_modules are installed with `npm --prefix static/hello-world install` (needed for the UI build);
// without them these UI tests are skipped rather than failing `npm test`.
const UI_MODULES = fileURLToPath(new URL('../../static/hello-world/node_modules/', import.meta.url));
const uiInstalled = ['react/index.js', 'react-dom/server.node.js', '@forge/bridge/package.json'].every((f) =>
  existsSync(UI_MODULES + f)
);

vi.mock('../../static/hello-world/node_modules/@forge/bridge', () => ({
  invoke: vi.fn(async () => {
    throw new Error('not used in these tests');
  }),
  view: { getContext: vi.fn(async () => ({})) },
}));
// The issue panel's print dialog needs a full dashboard payload; these tests only look at the panel.
vi.mock('../../static/hello-world/src/FloorSheetDialog.jsx', async () => {
  // @ts-expect-error -- the Custom UI's own React copy has no type declarations in this project
  const { default: ReactCopy } = await import('../../static/hello-world/node_modules/react/index.js');
  return { default: ReactCopy.forwardRef(() => null) };
});

// Plain JS modules without type declarations, imported only when the UI's node_modules are there.
const ui: Record<string, any> = uiInstalled
  ? {
      // @ts-expect-error -- the Custom UI's own React copy has no type declarations in this project
      React: (await import('../../static/hello-world/node_modules/react/index.js')).default,
      // @ts-expect-error -- the Custom UI's own React DOM copy has no type declarations in this project
      renderToStaticMarkup: (await import('../../static/hello-world/node_modules/react-dom/server.node.js'))
        .renderToStaticMarkup,
      // @ts-expect-error -- plain JSX module
      ...(await import('../../static/hello-world/src/App.jsx')),
      // @ts-expect-error -- plain JSX module
      IssuePanelView: (await import('../../static/hello-world/src/IssuePanelView.jsx')).default,
    }
  : {};
const {
  React,
  renderToStaticMarkup,
  DashboardHandoverTab,
  EngineWarningBanner,
  LoadErrorCard,
  floorShockChips,
  skippedShocksOf,
  IssuePanelView,
} = ui;

const h = (...args: unknown[]) => React.createElement(...args);
const html = (element: unknown): string => renderToStaticMarkup(element) as string;
/** The opening tag of the button whose text is `label`. */
const buttonTag = (markup: string, label: string): string => {
  const match = new RegExp(`<button[^>]*>${label}</button>`).exec(markup);
  if (!match) throw new Error(`no "${label}" button in ${markup.slice(0, 200)}…`);
  return match[0];
};

const WARNING =
  'Warning: LinePulse could not rebalance Line A — Crew-neck Tee with Machine Down: M-FL-03 (engine error), so the figures leave it out. Clear it on the LinePulse dashboard or click Reset.';

describe.skipIf(!uiInstalled)('the dashboard load-error card offers the two-click Reset', () => {
  it('shows the error and a Reset button on the dashboard', () => {
    const onReset = vi.fn();
    const markup = html(h(LoadErrorCard, { error: 'Machine "M-FL-04" is assigned more than once.', onReset }));

    expect(markup).toContain('Machine &quot;M-FL-04&quot; is assigned more than once.');
    expect(buttonTag(markup, 'Reset')).not.toContain('disabled');
  });

  it('asks for the second click once armed, and is off while busy', () => {
    const armed = html(h(LoadErrorCard, { error: 'boom', resetArmed: true, onReset: () => undefined }));
    expect(buttonTag(armed, 'Click again to reset')).toContain('lp-btn-danger');

    const busy = html(h(LoadErrorCard, { error: 'boom', busy: true, onReset: () => undefined }));
    expect(buttonTag(busy, 'Reset')).toContain('disabled');
  });

  it('has no Reset button without onReset (the issue panel)', () => {
    const markup = html(h(LoadErrorCard, { error: 'boom' }));

    expect(markup).toContain('boom');
    expect(markup).not.toContain('<button');
  });
});

describe.skipIf(!uiInstalled)('the engine warning is shown and blocks actions that would fail', () => {
  it('the dashboard banner shows the engine warning, and nothing without one', () => {
    expect(html(h(EngineWarningBanner, { text: WARNING }))).toContain('role="alert"');
    expect(html(h(EngineWarningBanner, { text: WARNING }))).toContain('Machine Down: M-FL-03');
    expect(html(h(EngineWarningBanner, { text: undefined }))).toBe('');
    expect(skippedShocksOf({ skippedShocks: [{ type: 'MACHINE_DOWN', machineId: 'M-FL-03' }] })).toHaveLength(1);
    expect(skippedShocksOf({})).toEqual([]);
    expect(skippedShocksOf(null)).toEqual([]);
  });

  const panelData = (overrides: Record<string, unknown> = {}) => ({
    currency: 'USD',
    payroll: { fxLkrPerUsd: 300 },
    activeLine: { id: 'line-a', dataSource: 'representative', style: { operations: [] }, operators: [], machines: [], assignments: [] },
    po: { id: 'PO-2041', quantity: 1500, completedQty: 0, cutoffDate: '2030-01-01' },
    shocks: [],
    skippedShocks: [],
    issueContext: {
      issueKey: 'GP-11',
      lineId: 'line-a',
      lineName: 'Line A — Crew-neck Tee',
      isDone: false,
      isPoIssue: false,
      isDisruption: true,
      beforeOutputPerHour: 80,
      afterOutputPerHour: 90,
      naiveOutputPerHour: 85,
      beforeWaitPct: 10,
      afterWaitPct: 5,
      beforePoRisk: 'AT_RISK',
      afterPoRisk: 'ON_TRACK',
      extraRevenueUsd: 10,
      extraPieces: 20,
      gainVsNaivePct: 5,
      moves: [{ kind: 'MOVE', operatorId: 'op-01', reason: 'Move op-01 to Side seam' }],
    },
    ...overrides,
  });
  const renderPanel = (data: unknown) =>
    html(
      h(IssuePanelView, {
        data,
        busy: false,
        error: '',
        actionNotice: '',
        onSetCurrency: () => undefined,
        onPostPlan: () => undefined,
        onApplyRebalance: () => undefined,
        onPostHandover: () => undefined,
        onRefresh: () => undefined,
      })
    );

  it('the issue panel shows the warning and turns Analyze / Apply off while shocks are left out', () => {
    const markup = renderPanel(
      panelData({ engineWarning: WARNING, skippedShocks: [{ type: 'MACHINE_DOWN', machineId: 'M-FL-03' }] })
    );

    expect(markup).toContain('Machine Down: M-FL-03 (engine error)');
    expect(buttonTag(markup, 'Analyze &amp; Post Plan')).toContain('disabled');
    expect(buttonTag(markup, 'Apply Rebalance')).toContain('disabled');
    // The sheet would be built without the left-out shocks (and the server refuses it): off as well.
    expect(buttonTag(markup, 'Post Handover Sheet')).toContain('disabled');
    expect(buttonTag(markup, 'Post Handover Sheet')).toContain('see the warning above');
  });

  it('without an engine warning the issue panel keeps Analyze / Apply on', () => {
    const markup = renderPanel(panelData());

    expect(markup).not.toContain('Warning:');
    expect(buttonTag(markup, 'Analyze &amp; Post Plan')).not.toContain('disabled');
    expect(buttonTag(markup, 'Apply Rebalance')).not.toContain('disabled');
    expect(buttonTag(markup, 'Post Handover Sheet')).not.toContain('disabled');
  });

  const handoverData = (overrides: Record<string, unknown> = {}) => ({
    currency: 'USD',
    payroll: { fxLkrPerUsd: 300 },
    activeLine: { id: 'line-a', name: 'Line A — Crew-neck Tee', dataSource: 'representative' },
    po: { id: 'PO-2041', cutoffDate: '2030-01-01' },
    seeded: { poIssueKey: 'GP-1', shockIssueKey: 'GP-2' },
    skippedShocks: [],
    ...overrides,
  });
  const renderHandover = (data: unknown) =>
    html(h(DashboardHandoverTab, { data, busy: false, onPostHandover: () => undefined, onOpenFloorSheet: () => undefined }));

  it("the dashboard's Post Shift Handover is off while shocks are left out, and on otherwise", () => {
    const blocked = renderHandover(handoverData({ skippedShocks: [{ type: 'MACHINE_DOWN', machineId: 'M-FL-03' }] }));
    expect(buttonTag(blocked, 'Post Shift Handover to Jira PO')).toContain('disabled');

    expect(buttonTag(renderHandover(handoverData()), 'Post Shift Handover to Jira PO')).not.toContain('disabled');
  });
});

describe.skipIf(!uiInstalled)('the Step 2 chips include the shocks the engine left out', () => {
  const FL03_DOWN = { type: 'MACHINE_DOWN', machineId: 'M-FL-03' };
  const data = {
    activeLine: { shiftMinutes: 480 },
    shocks: [
      { type: 'ABSENT', operatorId: 'op-09' },
      { type: 'MACHINE_DOWN', machineId: 'M-OL-02' },
    ],
    skippedShocks: [FL03_DOWN],
  };

  it("lights the left-out shock's chip and counts it", () => {
    const chips = floorShockChips(data);

    expect(chips.fullDownSet.has('M-FL-03')).toBe(true);
    expect(chips.fullDownSet.has('M-OL-02')).toBe(true);
    expect(chips.absentSet.has('op-09')).toBe(true);
    expect(chips.allShocks).toHaveLength(3);
  });

  it("clicking the left-out shock's chip clears it", () => {
    expect(floorShockChips(data).withMachineDownToggled('M-FL-03')).toEqual(data.shocks);
  });

  it('toggling another chip keeps the left-out shock in the list sent to the server', () => {
    const chips = floorShockChips(data);

    expect(chips.withAbsentToggled('op-01')).toEqual([...data.shocks, FL03_DOWN, { type: 'ABSENT', operatorId: 'op-01' }]);
    expect(chips.withAbsentToggled('op-09')).toEqual([{ type: 'MACHINE_DOWN', machineId: 'M-OL-02' }, FL03_DOWN]);
    expect(chips.withMachineDownToggled('M-SN-01')).toContainEqual(FL03_DOWN);
  });

  it('without left-out shocks the chips follow the shocks as before', () => {
    const chips = floorShockChips({ ...data, skippedShocks: undefined });

    expect(chips.allShocks).toEqual(data.shocks);
    expect(chips.fullDownSet.has('M-FL-03')).toBe(false);
    expect(chips.withMachineDownToggled('M-FL-03')).toEqual([...data.shocks, FL03_DOWN]);
  });
});
