// @ts-expect-error -- the project compiles without Node typings (lib ES2022 only); vitest runs on Node
import { existsSync } from 'node:fs';
// @ts-expect-error -- the project compiles without Node typings (lib ES2022 only); vitest runs on Node
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

declare const URL: new (url: string, base?: string) => object;

// Rendered to static HTML with the Custom UI's own React copy, as in uiEngineFallback.test.ts; skipped
// when static/hello-world's node_modules are not installed.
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
vi.mock('../../static/hello-world/src/FloorSheetDialog.jsx', async () => {
  // @ts-expect-error -- the Custom UI's own React copy has no type declarations in this project
  const { default: ReactCopy } = await import('../../static/hello-world/node_modules/react/index.js');
  return { default: ReactCopy.forwardRef(() => null) };
});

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
      HandoverTab: (await import('../../static/hello-world/src/HandoverTab.jsx')).default,
      // @ts-expect-error -- plain JSX module
      IssuePanelView: (await import('../../static/hello-world/src/IssuePanelView.jsx')).default,
    }
  : {};
const { React, renderToStaticMarkup, DashboardHandoverTab, HandoverTab, IssuePanelView, LoadErrorCard } = ui;

const h = (...args: unknown[]) => React.createElement(...args);
const html = (element: unknown): string => renderToStaticMarkup(element) as string;
/** The opening tag of the button whose text is `label`. */
const buttonTag = (markup: string, label: string): string => {
  const match = new RegExp(`<button[^>]*>${label}</button>`).exec(markup);
  if (!match) throw new Error(`no "${label}" button in ${markup.slice(0, 200)}…`);
  return match[0];
};

type Element = { type: unknown; props: Record<string, any> };
/** The <button> element whose text is `label` in the element tree a hook-free component returns. */
function findButton(node: unknown, label: string): Element | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findButton(child, label);
      if (hit) return hit;
    }
    return undefined;
  }
  if (!node || typeof node !== 'object' || !('props' in node)) return undefined;
  const el = node as Element;
  if (el.type === 'button' && [].concat(el.props.children).join('').trim() === label) return el;
  return findButton(el.props.children, label);
}

const POST = 'Post Shift Handover to Jira PO';

describe.skipIf(!uiInstalled)("the dashboard's handover targets only the Export PO issue seeded for its line", () => {
  const handoverData = (seeded: unknown, activeLineId = 'line-a') => ({
    currency: 'USD',
    payroll: { fxLkrPerUsd: 300 },
    activeLine: { id: activeLineId, name: `${activeLineId} name`, dataSource: 'representative' },
    po: { id: 'PO-2041', cutoffDate: '2030-01-01' },
    seeded,
    skippedShocks: [],
  });
  const renderTab = (data: unknown) =>
    html(h(DashboardHandoverTab, { data, busy: false, onPostHandover: () => undefined, onOpenFloorSheet: () => undefined }));

  it('turns Post off and names no target on a line the seed does not cover', () => {
    const markup = renderTab(handoverData({ lineId: 'line-b', poIssueKey: 'GP-1', shockIssueKey: 'GP-2' }));

    expect(buttonTag(markup, POST)).toContain('disabled');
    expect(markup).toContain('No Export PO issue seeded for this line: click Seed Jira Demo on this line');
    expect(markup).not.toContain('GP-1');
  });

  it("keeps Post on for the seeded line and for a seed stored without its line", () => {
    const own = renderTab(handoverData({ lineId: 'line-a', poIssueKey: 'GP-1', shockIssueKey: 'GP-2' }));
    expect(buttonTag(own, POST)).not.toContain('disabled');
    expect(own).toContain('<strong>GP-1</strong>');

    const legacy = renderTab(handoverData({ poIssueKey: 'GP-1', shockIssueKey: 'GP-2' }, 'line-gsd-bra'));
    expect(buttonTag(legacy, POST)).not.toContain('disabled');
    expect(legacy).toContain('<strong>GP-1</strong>');
  });

  it('on a custom line, points to its issue panel instead of Seed Jira Demo (which seeds only preset lines)', () => {
    for (const seeded of [{ lineId: 'line-a', poIssueKey: 'GP-1', shockIssueKey: 'GP-2' }, null]) {
      const markup = renderTab(handoverData(seeded, 'line-custom-polo-9'));

      expect(buttonTag(markup, POST)).toContain('disabled');
      expect(markup).toContain('Seed Jira Demo covers only the preset lines');
      expect(markup).toContain('LinePulse Floor Twin panel');
      expect(markup).not.toContain('click Seed Jira Demo on this line');
      expect(markup).not.toContain('Seed Jira Demo first');
    }
  });

  it('asks for a seed when there is none', () => {
    const markup = renderTab(handoverData(null));

    expect(buttonTag(markup, POST)).toContain('disabled');
    expect(markup).toContain('Seed Jira Demo first');
  });

  it('sends no issue key, so the server picks the PO issue of the line', () => {
    const onPostHandover = vi.fn();
    const tree = HandoverTab({
      data: handoverData({ lineId: 'line-a', poIssueKey: 'GP-1', shockIssueKey: 'GP-2' }),
      busy: false,
      onPostHandover,
    });

    findButton(tree, POST)!.props.onClick();

    expect(onPostHandover).toHaveBeenCalledTimes(1);
    expect(onPostHandover.mock.calls[0]).toEqual([]);
  });
});

describe.skipIf(!uiInstalled)('the issue panel turns Analyze & Post Plan off for any Done issue', () => {
  const panelData = (issueContext: Record<string, unknown>) => ({
    currency: 'USD',
    payroll: { fxLkrPerUsd: 300 },
    activeLine: { id: 'line-a', dataSource: 'representative', style: { operations: [] }, operators: [], machines: [], assignments: [] },
    po: { id: 'PO-2041', quantity: 1500, completedQty: 0, cutoffDate: '2030-01-01' },
    shocks: [],
    skippedShocks: [],
    issueContext: {
      issueKey: 'GP-1',
      lineId: 'line-a',
      lineName: 'Line A — Crew-neck Tee',
      statusName: 'Done',
      isDone: false,
      statusDone: false,
      isPoIssue: true,
      isDisruption: false,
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
      ...issueContext,
    },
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

  it('a Done Export PO issue: Analyze off with a reopen hint, no Resolved banner, Apply still on', () => {
    const markup = renderPanel(panelData({ statusDone: true }));

    const analyze = buttonTag(markup, 'Analyze &amp; Post Plan');
    expect(analyze).toContain('disabled');
    expect(analyze).toContain('title="GP-1 is Done: reopen it to analyze it"');
    expect(markup).not.toContain('Resolved');
    expect(buttonTag(markup, 'Apply Rebalance')).not.toContain('disabled');
  });

  it('an unrelated Done issue: Analyze off', () => {
    const markup = renderPanel(panelData({ issueKey: 'GP-7', isPoIssue: false, statusDone: true, moves: [] }));

    expect(buttonTag(markup, 'Analyze &amp; Post Plan')).toContain('disabled');
    expect(buttonTag(markup, 'Analyze &amp; Post Plan')).toContain('GP-7 is Done: reopen it to analyze it');
  });

  it('an open issue keeps Analyze on', () => {
    const markup = renderPanel(panelData({ statusName: 'To Do' }));

    expect(buttonTag(markup, 'Analyze &amp; Post Plan')).not.toContain('disabled');
    expect(buttonTag(markup, 'Analyze &amp; Post Plan')).not.toContain('title=');
  });
});

describe.skipIf(!uiInstalled)('the load-error card offers Try again before the last-resort Reset', () => {
  it('shows Try again as the primary button, before Reset', () => {
    const markup = html(h(LoadErrorCard, { error: 'Failed to list Jira projects (503)', onRetry: () => undefined, onReset: () => undefined }));

    const retry = buttonTag(markup, 'Try again');
    expect(retry).toContain('lp-btn-primary');
    expect(retry).not.toContain('disabled');
    expect(markup.indexOf('>Try again<')).toBeLessThan(markup.indexOf('>Reset<'));
    expect(markup).toContain('Only if the error keeps coming back');
  });

  it('Try again calls onRetry, not Reset, and is off while busy', () => {
    const onRetry = vi.fn();
    const onReset = vi.fn();

    findButton(LoadErrorCard({ error: 'boom', onRetry, onReset }), 'Try again')!.props.onClick();

    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onReset).not.toHaveBeenCalled();
    expect(buttonTag(html(h(LoadErrorCard, { error: 'boom', busy: true, onRetry })), 'Try again')).toContain('disabled');
  });

  it('the issue panel gets Try again without Reset', () => {
    const markup = html(h(LoadErrorCard, { error: 'boom', onRetry: () => undefined }));

    expect(buttonTag(markup, 'Try again')).not.toContain('disabled');
    expect(markup).not.toContain('Reset');
  });
});
