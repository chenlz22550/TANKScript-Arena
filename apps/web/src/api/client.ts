import type {
  AdminStatsResponse,
  AdminStatusResponse,
  AnalyticsRange,
  AppConfigResponse,
  ChallengeScript,
  ChallengeScriptResponse,
  LeaderboardEntry,
  LeagueApplyPayload,
  PendingSubmissionItem,
  PendingSubmissionStatus,
  ScriptHistoryEntry,
  SlotHistoryResponse,
  SubmissionCreateResponse,
  SubmitPayload,
} from '@tankscript/shared'

export const CSRF_HEADER_NAME = 'x-requested-with'
export const CSRF_HEADER_VALUE = 'tankscript-arena'

export class ApiError extends Error {
  readonly status: number
  readonly body: unknown

  constructor(message: string, status: number, body?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

export interface ApproveSubmissionResponse {
  ok?: boolean
  leaderboard?: LeaderboardEntry[]
  archivedEntryId?: string | null
}

export interface RestoreHistoryResponse {
  ok?: boolean
  leaderboard?: LeaderboardEntry[]
}

export interface AdminStatsParams {
  range: AnalyticsRange
  tzOffset: number
  adminToken?: string
  signal?: AbortSignal
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'DELETE' | 'PUT' | 'PATCH'
  body?: unknown
  headers?: Record<string, string>
  csrf?: boolean
  signal?: AbortSignal
}

function parseJsonSafe(rawText: string): unknown {
  if (!rawText) return null
  try {
    return JSON.parse(rawText) as unknown
  } catch {
    return null
  }
}

function extractErrorMessage(body: unknown, status: number): string {
  if (body && typeof body === 'object' && 'error' in body) {
    const errVal = (body as { error?: unknown }).error
    if (typeof errVal === 'string' && errVal.trim()) {
      return errVal
    }
  }
  return `HTTP ${status}`
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, headers: extraHeaders, csrf = false, signal } = options
  const headers: Record<string, string> = { ...extraHeaders }
  const init: RequestInit = {
    method,
    credentials: 'same-origin',
    signal,
  }

  if (csrf) {
    headers[CSRF_HEADER_NAME] = CSRF_HEADER_VALUE
  }

  if (body !== undefined) {
    headers['content-type'] = 'application/json'
    init.body = JSON.stringify(body)
  }

  if (Object.keys(headers).length > 0) {
    init.headers = headers
  }

  const response = await fetch(path, init)
  const rawText = await response.text()
  const parsed = parseJsonSafe(rawText)

  if (!response.ok) {
    throw new ApiError(extractErrorMessage(parsed, response.status), response.status, parsed)
  }

  return parsed as T
}

export function getConfig(signal?: AbortSignal): Promise<AppConfigResponse> {
  return request<AppConfigResponse>('/api/config', { signal })
}

export function getAdminStatus(signal?: AbortSignal): Promise<AdminStatusResponse> {
  return request<AdminStatusResponse>('/api/admin/status', { signal })
}

export function verifyAdmin(token: string): Promise<AdminStatusResponse> {
  return request<AdminStatusResponse>('/api/admin/verify', {
    method: 'POST',
    csrf: true,
    body: { token },
  })
}

export function logoutAdmin(): Promise<{ ok?: boolean }> {
  return request<{ ok?: boolean }>('/api/admin/logout', {
    method: 'POST',
    csrf: true,
  })
}

export function getLeaderboard(signal?: AbortSignal): Promise<LeaderboardEntry[]> {
  return request<LeaderboardEntry[]>('/api/leaderboard', { signal })
}

export function getChallengeScript(rank: number, signal?: AbortSignal): Promise<ChallengeScriptResponse> {
  return request<ChallengeScriptResponse>(`/api/leaderboard/${rank}/challenge-script`, { signal })
}

export function submitLeaderboardDirect(payload: SubmitPayload): Promise<LeaderboardEntry[]> {
  return request<LeaderboardEntry[]>('/api/leaderboard/submit', {
    method: 'POST',
    csrf: true,
    body: payload,
  })
}

export function reorderLeaderboard(fromRank: number, toRank: number): Promise<LeaderboardEntry[]> {
  return request<LeaderboardEntry[]>('/api/leaderboard/reorder', {
    method: 'POST',
    csrf: true,
    body: { fromRank, toRank },
  })
}

export function deleteLeaderboardRank(rank: number, id?: string): Promise<LeaderboardEntry[]> {
  const qs = id ? `?id=${encodeURIComponent(id)}` : ''
  return request<LeaderboardEntry[]>(`/api/leaderboard/${rank}${qs}`, {
    method: 'DELETE',
    csrf: true,
  })
}

export function getLeagueScripts(limit = 100, signal?: AbortSignal): Promise<ChallengeScript[]> {
  return request<ChallengeScript[]>(`/api/leaderboard/league-scripts?limit=${encodeURIComponent(String(limit))}`, {
    signal,
  })
}

export function applyLeagueResults(payload: LeagueApplyPayload): Promise<LeaderboardEntry[]> {
  return request<LeaderboardEntry[]>('/api/leaderboard/league-apply', {
    method: 'POST',
    csrf: true,
    body: payload,
  })
}

export function getSlotHistory(rank: number, signal?: AbortSignal): Promise<SlotHistoryResponse> {
  return request<SlotHistoryResponse>(`/api/leaderboard/${rank}/history`, { signal })
}

export function createSubmission(payload: SubmitPayload): Promise<SubmissionCreateResponse> {
  return request<SubmissionCreateResponse>('/api/submissions', {
    method: 'POST',
    body: payload,
  })
}

export function getPendingSubmissions(
  status: PendingSubmissionStatus | 'all' = 'pending',
  signal?: AbortSignal,
): Promise<PendingSubmissionItem[]> {
  return request<PendingSubmissionItem[]>(`/api/admin/submissions?status=${encodeURIComponent(status)}`, {
    signal,
  })
}

export function approveSubmission(
  id: string,
  payload: { targetRank: number; reviewNote?: string },
): Promise<ApproveSubmissionResponse> {
  return request<ApproveSubmissionResponse>(`/api/admin/submissions/${encodeURIComponent(id)}/approve`, {
    method: 'POST',
    csrf: true,
    body: payload,
  })
}

export function rejectSubmission(
  id: string,
  payload: { reviewNote?: string; blockSource: boolean },
): Promise<{ ok?: boolean }> {
  return request<{ ok?: boolean }>(`/api/admin/submissions/${encodeURIComponent(id)}/reject`, {
    method: 'POST',
    csrf: true,
    body: payload,
  })
}

export function getAdminHistory(
  modelName: string,
  thinkingEffort: string,
  signal?: AbortSignal,
): Promise<ScriptHistoryEntry[]> {
  const qs = new URLSearchParams({ modelName, thinkingEffort })
  return request<ScriptHistoryEntry[]>(`/api/admin/history?${qs.toString()}`, { signal })
}

export function restoreHistory(id: string): Promise<RestoreHistoryResponse> {
  return request<RestoreHistoryResponse>(`/api/admin/history/${encodeURIComponent(id)}/restore`, {
    method: 'POST',
    csrf: true,
  })
}

export function getAdminStats(params: AdminStatsParams): Promise<AdminStatsResponse> {
  const qs = new URLSearchParams({
    range: params.range,
    tzOffset: String(params.tzOffset),
  })
  const headers: Record<string, string> = {}
  if (params.adminToken) {
    headers['x-admin-token'] = params.adminToken
  }
  return request<AdminStatsResponse>(`/api/admin/stats?${qs.toString()}`, {
    headers,
    signal: params.signal,
  })
}

export const apiClient = {
  getConfig,
  getAdminStatus,
  verifyAdmin,
  logoutAdmin,
  getLeaderboard,
  getChallengeScript,
  submitLeaderboardDirect,
  reorderLeaderboard,
  deleteLeaderboardRank,
  getLeagueScripts,
  applyLeagueResults,
  getSlotHistory,
  createSubmission,
  getPendingSubmissions,
  approveSubmission,
  rejectSubmission,
  getAdminHistory,
  restoreHistory,
  getAdminStats,
} as const
