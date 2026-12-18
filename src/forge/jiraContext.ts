import { asApp, asUser, route } from '@forge/api';
import type { AdfDocument } from './richAdf';

export interface JiraProjectSummary {
  id: string;
  key: string;
  name: string;
  projectTypeKey: string;
}

export interface JiraIssueRecord {
  id: string;
  key: string;
  fields: {
    summary: string;
    description?: unknown;
    labels?: string[];
    status?: { name: string; statusCategory?: { key?: string } };
    project?: { key?: string };
  };
}

/** A failed Jira REST call; `status` is the HTTP status (404 = deleted or not visible, 403 = no permission). */
export class JiraHttpError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'JiraHttpError';
    this.status = status;
  }
}

/** HTTP status of a failed Jira call: a JiraHttpError's status, or the "(<status>)" in its message. */
export function jiraErrorStatus(err: unknown): number | undefined {
  if (err instanceof JiraHttpError) {
    return err.status;
  }
  const match = /\((\d{3})\)/.exec(err instanceof Error ? err.message : String(err));
  return match ? Number(match[1]) : undefined;
}

// The project compiles against lib ES2022 only (no DOM / Node typings); Forge's Node runtime has console.
declare const console: { warn(...data: unknown[]): void; error(...data: unknown[]): void };

/** Writes a warning to the Forge function log (`forge logs`). */
export function logWarning(message: string): void {
  console.warn(`[LinePulse] ${message}`);
}

/** Writes an error to the Forge function log (`forge logs`). */
export function logError(message: string): void {
  console.error(`[LinePulse] ${message}`);
}

/**
 * Writes a failed Jira call to the Forge function log (`forge logs`): a 404 (deleted / not visible) or
 * 403 (no permission) as a warning, any other failure (5xx, network) as an error, with its detail.
 */
export function logJiraFailure(message: string, err: unknown): void {
  const status = jiraErrorStatus(err);
  const detail = err instanceof Error ? err.message : String(err);
  if (status === 404 || status === 403) {
    console.warn(`[LinePulse] ${message}: ${detail}`);
  } else {
    console.error(`[LinePulse] ${message}: ${detail}`);
  }
}

/** True when a Jira issue status is in the Done category (or literally named "Done"). */
export function isIssueStatusDone(status?: { name?: string; statusCategory?: { key?: string } } | null): boolean {
  return status?.statusCategory?.key === 'done' || status?.name?.toLowerCase() === 'done';
}

/**
 * Posts a comment without failing the caller: a deleted issue (404) or a missing comment permission
 * (403) adds a short warning to `warnings` and returns false, so the action can still save its state.
 * Any other failure (5xx, network) is also written to the Forge log as an error, with its detail.
 */
export async function tryPostComment(
  poster: (issueKey: string, paragraphs: string[], richAdf?: AdfDocument) => Promise<void>,
  issueKey: string,
  paragraphs: string[],
  richAdf: AdfDocument | undefined,
  warnings: string[]
): Promise<boolean> {
  try {
    await poster(issueKey, paragraphs, richAdf);
    return true;
  } catch (err) {
    const status = jiraErrorStatus(err);
    if (status !== 404 && status !== 403) {
      logJiraFailure(`could not comment on ${issueKey}`, err);
    }
    const reason =
      status === 404
        ? 'issue deleted or not visible'
        : status === 403
          ? 'no permission to comment'
          : status
            ? `Jira returned ${status}`
            : 'request failed';
    warnings.push(`could not comment on ${issueKey} (${reason})`);
    return false;
  }
}

/** Builds a minimal Atlassian Document Format (ADF) comment from plain text paragraphs. */
export function buildAdfDocument(paragraphs: string[]) {
  return {
    type: 'doc',
    version: 1,
    content: paragraphs.map((text) => ({
      type: 'paragraph',
      content: [{ type: 'text', text }],
    })),
  };
}

/** Lists accessible Jira projects for the judge/supervisor project selector dropdown (enforces caller permissions via asUser). */
export async function listJiraProjects(): Promise<JiraProjectSummary[]> {
  const res = await asUser().requestJira(route`/rest/api/3/project/search?maxResults=50&orderBy=name`);
  if (!res.ok) {
    throw new Error(`Failed to list Jira projects (${res.status})`);
  }
  const data = (await res.json()) as { values?: JiraProjectSummary[] };
  return (data.values ?? []).map((p) => ({
    id: p.id,
    key: p.key,
    name: p.name,
    projectTypeKey: p.projectTypeKey,
  }));
}

/** Picks a valid non-subtask issue type id for any Jira project (classic or team-managed). */
export async function resolveStandardIssueTypeId(projectKey: string): Promise<string> {
  const res = await asUser().requestJira(route`/rest/api/3/project/${projectKey}`);
  if (!res.ok) {
    throw new Error(`Failed to load project "${projectKey}" metadata (${res.status})`);
  }
  const data = (await res.json()) as {
    issueTypes?: Array<{ id: string; name: string; subtask: boolean }>;
  };
  const nonSubtasks = (data.issueTypes ?? []).filter((t) => !t.subtask);
  const preferred =
    nonSubtasks.find((t) => t.name.toLowerCase() === 'task') ??
    nonSubtasks.find((t) => t.name.toLowerCase() === 'story') ??
    nonSubtasks[0];
  if (!preferred) {
    throw new Error(`No standard issue type available in project "${projectKey}"`);
  }
  return preferred.id;
}

/** Creates a Jira issue inside an existing project on behalf of the authenticated user. */
export async function createJiraIssue(params: {
  projectKey: string;
  summary: string;
  descriptionParagraphs: string[];
  labels: string[];
}): Promise<{ id: string; key: string }> {
  const issueTypeId = await resolveStandardIssueTypeId(params.projectKey);
  const res = await asUser().requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      fields: {
        project: { key: params.projectKey },
        summary: params.summary,
        issuetype: { id: issueTypeId },
        description: buildAdfDocument(params.descriptionParagraphs),
        labels: params.labels,
      },
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Failed to create Jira issue in ${params.projectKey} (${res.status}): ${errText}`);
  }
  return (await res.json()) as { id: string; key: string };
}

/** Fetches full issue metadata + description + labels + assignee on behalf of the authenticated user. */
export async function getJiraIssue(issueKey: string): Promise<JiraIssueRecord> {
  const res = await asUser().requestJira(
    route`/rest/api/3/issue/${issueKey}?fields=summary,description,labels,status,project,assignee`
  );
  if (!res.ok) {
    const errText = await res.text();
    throw new JiraHttpError(`Failed to fetch Jira issue ${issueKey} (${res.status}): ${errText}`, res.status);
  }
  return (await res.json()) as JiraIssueRecord;
}

/** Background product-event trigger helper (avi:jira:*) where no interactive user token exists. */
export async function getJiraIssueAsApp(issueKey: string): Promise<JiraIssueRecord> {
  const res = await asApp().requestJira(
    route`/rest/api/3/issue/${issueKey}?fields=summary,description,labels,status,project,assignee`
  );
  if (!res.ok) {
    const errText = await res.text();
    throw new JiraHttpError(`Failed to fetch Jira issue ${issueKey} (${res.status}): ${errText}`, res.status);
  }
  return (await res.json()) as JiraIssueRecord;
}

/** Checks whether a Jira issue key still exists and is accessible to the current user. */
export async function issueExists(issueKey: string): Promise<boolean> {
  const res = await asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary`);
  return res.ok;
}

/** Posts a structured ADF comment onto a Jira issue on behalf of the authenticated user. */
export async function postIssueComment(
  issueKey: string,
  paragraphs: string[],
  richAdf?: AdfDocument
): Promise<void> {
  const res = await asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      body: richAdf ?? buildAdfDocument(paragraphs),
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new JiraHttpError(`Failed to post comment on ${issueKey} (${res.status}): ${errText}`, res.status);
  }
}

/** Background product-event trigger helper (avi:jira:*) for autonomous disruption & recovery alerts. */
export async function postIssueCommentAsApp(
  issueKey: string,
  paragraphs: string[],
  richAdf?: AdfDocument
): Promise<void> {
  const res = await asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      body: richAdf ?? buildAdfDocument(paragraphs),
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new JiraHttpError(`Failed to post comment on ${issueKey} (${res.status}): ${errText}`, res.status);
  }
}

/** Searches recent open issues in a Jira project on behalf of the authenticated user. */
export async function searchOpenProjectIssues(projectKey: string): Promise<JiraIssueRecord[]> {
  const res = await asUser().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      jql: `project = "${projectKey}" AND statusCategory != Done ORDER BY updated DESC`,
      maxResults: 25,
      fields: ['summary', 'description', 'labels', 'status'],
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Failed to search issues in ${projectKey} (${res.status}): ${errText}`);
  }
  const data = (await res.json()) as { issues?: JiraIssueRecord[] };
  return data.issues ?? [];
}

/** The result of deleteIssueIfExists: `status` is Jira's HTTP status (absent when the request failed). */
export interface DeleteIssueResult {
  ok: boolean;
  status?: number;
}

/**
 * Deletes a seeded issue during Reset / re-seed on behalf of the authenticated user. A 2xx (Jira
 * answers 204) or a 404 (already deleted or not visible) is success. Any other status (e.g. 403: no
 * delete permission) or a failed request is written to the Forge log and returned as `ok: false`, so
 * the caller can tell the user which issues are still open. Never throws.
 */
export async function deleteIssueIfExists(issueKey: string): Promise<DeleteIssueResult> {
  try {
    const res = await asUser().requestJira(route`/rest/api/3/issue/${issueKey}`, {
      method: 'DELETE',
    });
    if (res.ok || res.status === 404) {
      return { ok: true, status: res.status };
    }
    const errText = await res.text().catch(() => '');
    logJiraFailure(
      `could not delete ${issueKey}`,
      new JiraHttpError(`Failed to delete Jira issue ${issueKey} (${res.status}): ${errText}`, res.status)
    );
    return { ok: false, status: res.status };
  } catch (err) {
    logJiraFailure(`could not delete ${issueKey}`, err);
    return { ok: false };
  }
}

/** Why Jira did not delete an issue, for a notice: "no permission", "Jira returned 500" or "request failed". */
export function deleteFailureReason(status?: number): string {
  if (status === 401 || status === 403) {
    return 'no permission';
  }
  return status ? `Jira returned ${status}` : 'request failed';
}
