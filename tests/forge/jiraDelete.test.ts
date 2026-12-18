import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The project compiles against lib ES2022 only (no Node / DOM typings); vitest runs on Node, which has console.
declare const console: { warn(...data: unknown[]): void; error(...data: unknown[]): void };

type FakeResponse = { ok: boolean; status: number; text: () => Promise<string> };

const mocks = vi.hoisted(() => ({
  requestJira: vi.fn<(path: unknown, init?: { method?: string }) => Promise<FakeResponse>>(),
}));

vi.mock('@forge/api', () => ({
  asUser: () => ({ requestJira: mocks.requestJira }),
  asApp: () => ({ requestJira: mocks.requestJira }),
  route: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((acc, part, i) => acc + part + (i < values.length ? String(values[i]) : ''), ''),
}));

const { deleteIssueIfExists, deleteFailureReason } = await import('../../src/forge/jiraContext');

const answer = (status: number, body = ''): FakeResponse => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => body,
});

describe('deleteIssueIfExists reports whether Jira deleted the issue', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    mocks.requestJira.mockReset();
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('204 (deleted) is success, with a DELETE request', async () => {
    mocks.requestJira.mockResolvedValue(answer(204));

    await expect(deleteIssueIfExists('GP-1')).resolves.toEqual({ ok: true, status: 204 });
    expect(mocks.requestJira).toHaveBeenCalledWith('/rest/api/3/issue/GP-1', { method: 'DELETE' });
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('404 (already deleted or not visible) is success', async () => {
    mocks.requestJira.mockResolvedValue(answer(404, 'Issue does not exist'));

    await expect(deleteIssueIfExists('GP-1')).resolves.toEqual({ ok: true, status: 404 });
  });

  it('403 (no delete permission) is a failure, logged as a warning', async () => {
    mocks.requestJira.mockResolvedValue(answer(403, 'You do not have permission to delete issues'));

    await expect(deleteIssueIfExists('GP-1')).resolves.toEqual({ ok: false, status: 403 });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/^\[LinePulse\] could not delete GP-1: .*\(403\)/));
  });

  it('a 5xx is a failure, logged as an error', async () => {
    mocks.requestJira.mockResolvedValue(answer(500, 'boom'));

    await expect(deleteIssueIfExists('GP-2')).resolves.toEqual({ ok: false, status: 500 });
    expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(/^\[LinePulse\] could not delete GP-2: .*\(500\)/));
  });

  it('a failed request is a failure without a status, and never throws', async () => {
    mocks.requestJira.mockRejectedValue(new Error('socket hang up'));

    await expect(deleteIssueIfExists('GP-3')).resolves.toEqual({ ok: false });
    expect(errorSpy).toHaveBeenCalledWith('[LinePulse] could not delete GP-3: socket hang up');
  });

  it('names the reason of a failed delete for the notice', () => {
    expect(deleteFailureReason(403)).toBe('no permission');
    expect(deleteFailureReason(401)).toBe('no permission');
    expect(deleteFailureReason(500)).toBe('Jira returned 500');
    expect(deleteFailureReason(undefined)).toBe('request failed');
  });
});
