import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, CSRF_HEADER_NAME, CSRF_HEADER_VALUE, apiClient } from '../api/client'

function makeResponse(body: unknown, status = 200, raw = false): Response {
  const text = raw ? String(body ?? '') : body === undefined ? '' : JSON.stringify(body)
  return {
    ok: status >= 200 && status < 300,
    status,
    text: vi.fn().mockResolvedValue(text),
  } as unknown as Response
}

describe('apiClient', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe('GET requests & query encoding', () => {
    it('fetches /api/config with same-origin credentials and parses JSON', async () => {
      const payload = { turnstileSiteKey: 'site-key-123', turnstileEnabled: true, anonIdShort: 'abcd1234' }
      fetchMock.mockResolvedValueOnce(makeResponse(payload))

      const ac = new AbortController()
      const result = await apiClient.getConfig(ac.signal)

      expect(result).toEqual(payload)
      expect(fetchMock).toHaveBeenCalledWith('/api/config', {
        method: 'GET',
        credentials: 'same-origin',
        signal: ac.signal,
      })
    })

    it('fetches /api/admin/status and /api/leaderboard', async () => {
      fetchMock.mockResolvedValueOnce(makeResponse({ isAdmin: true, pendingCount: 3 }))
      fetchMock.mockResolvedValueOnce(makeResponse([{ rank: 1, id: 'e1', playerName: 'Alpha' }]))

      const status = await apiClient.getAdminStatus()
      const board = await apiClient.getLeaderboard()

      expect(status).toEqual({ isAdmin: true, pendingCount: 3 })
      expect(board).toHaveLength(1)
      expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/admin/status', {
        method: 'GET',
        credentials: 'same-origin',
        signal: undefined,
      })
      expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/leaderboard', {
        method: 'GET',
        credentials: 'same-origin',
        signal: undefined,
      })
    })

    it('fetches challenge script, league scripts, and public slot history', async () => {
      fetchMock.mockResolvedValueOnce(makeResponse({ rank: 2, scriptCode: 'return []', challengeToken: 'tok-1' }))
      fetchMock.mockResolvedValueOnce(makeResponse([{ rank: 1, id: 'e1', scriptCode: 'code' }]))
      fetchMock.mockResolvedValueOnce(makeResponse({ current: { rank: 3 }, history: [] }))

      const challenge = await apiClient.getChallengeScript(2)
      const league = await apiClient.getLeagueScripts(50)
      const slotHistory = await apiClient.getSlotHistory(3)

      expect(challenge.challengeToken).toBe('tok-1')
      expect(league).toHaveLength(1)
      expect(slotHistory.history).toEqual([])
      expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/leaderboard/2/challenge-script', {
        method: 'GET',
        credentials: 'same-origin',
        signal: undefined,
      })
      expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/leaderboard/league-scripts?limit=50', {
        method: 'GET',
        credentials: 'same-origin',
        signal: undefined,
      })
      expect(fetchMock).toHaveBeenNthCalledWith(3, '/api/leaderboard/3/history', {
        method: 'GET',
        credentials: 'same-origin',
        signal: undefined,
      })
    })

    it('encodes query parameters for pending submissions and admin history', async () => {
      fetchMock.mockResolvedValueOnce(makeResponse([]))
      fetchMock.mockResolvedValueOnce(makeResponse([]))

      await apiClient.getPendingSubmissions('approved')
      await apiClient.getAdminHistory('Claude Opus 4.5', 'xhigh / max')

      expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/admin/submissions?status=approved', {
        method: 'GET',
        credentials: 'same-origin',
        signal: undefined,
      })
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        '/api/admin/history?modelName=Claude+Opus+4.5&thinkingEffort=xhigh+%2F+max',
        {
          method: 'GET',
          credentials: 'same-origin',
          signal: undefined,
        },
      )
    })

    it('sends x-admin-token header and signal for getAdminStats when provided', async () => {
      fetchMock.mockResolvedValueOnce(makeResponse({ range: '7d', granularity: 'day' }))
      const ac = new AbortController()

      await apiClient.getAdminStats({
        range: '7d',
        tzOffset: -480,
        adminToken: 'secret-token',
        signal: ac.signal,
      })

      expect(fetchMock).toHaveBeenCalledWith('/api/admin/stats?range=7d&tzOffset=-480', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { 'x-admin-token': 'secret-token' },
        signal: ac.signal,
      })
    })
  })

  describe('POST & DELETE requests, headers, and path encoding', () => {
    it('sends CSRF header and JSON body for verifyAdmin and logoutAdmin', async () => {
      fetchMock.mockResolvedValueOnce(makeResponse({ isAdmin: true, pendingCount: 2 }))
      fetchMock.mockResolvedValueOnce(makeResponse('', 200, true))

      const verified = await apiClient.verifyAdmin('pass-123')
      const loggedOut = await apiClient.logoutAdmin()

      expect(verified.pendingCount).toBe(2)
      expect(loggedOut).toBeNull()
      expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/admin/verify', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ token: 'pass-123' }),
        signal: undefined,
      })
      expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/admin/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
        },
        signal: undefined,
      })
    })

    it('handles leaderboard mutations (submit, reorder, delete with/without id, league apply)', async () => {
      fetchMock.mockResolvedValueOnce(makeResponse([{ rank: 1 }]))
      fetchMock.mockResolvedValueOnce(makeResponse([{ rank: 1 }]))
      fetchMock.mockResolvedValueOnce(makeResponse([]))
      fetchMock.mockResolvedValueOnce(makeResponse([]))
      fetchMock.mockResolvedValueOnce(makeResponse([{ rank: 1 }]))

      await apiClient.submitLeaderboardDirect({
        targetRank: 1,
        playerName: 'Model X',
        scriptName: 'Blitz',
        scriptCode: 'function tick() {}',
      })
      await apiClient.reorderLeaderboard(4, 2)
      await apiClient.deleteLeaderboardRank(5, 'entry/with spaces')
      await apiClient.deleteLeaderboardRank(6)
      await apiClient.applyLeagueResults({
        orderedIds: ['a', 'b'],
        leaguePoints: { a: 6, b: 0 },
      })

      expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/leaderboard/submit', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          targetRank: 1,
          playerName: 'Model X',
          scriptName: 'Blitz',
          scriptCode: 'function tick() {}',
        }),
        signal: undefined,
      })
      expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/leaderboard/reorder', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ fromRank: 4, toRank: 2 }),
        signal: undefined,
      })
      expect(fetchMock).toHaveBeenNthCalledWith(3, '/api/leaderboard/5?id=entry%2Fwith%20spaces', {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE },
        signal: undefined,
      })
      expect(fetchMock).toHaveBeenNthCalledWith(4, '/api/leaderboard/6', {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE },
        signal: undefined,
      })
      expect(fetchMock).toHaveBeenNthCalledWith(5, '/api/leaderboard/league-apply', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ orderedIds: ['a', 'b'], leaguePoints: { a: 6, b: 0 } }),
        signal: undefined,
      })
    })

    it('handles submission creation, approval, rejection, and history restore with encoded IDs', async () => {
      fetchMock.mockResolvedValueOnce(makeResponse({ ok: true, id: 'sub-1', updated: false, slotExists: false, existingRank: null }))
      fetchMock.mockResolvedValueOnce(makeResponse({ ok: true, leaderboard: [], archivedEntryId: 'arch-1' }))
      fetchMock.mockResolvedValueOnce(makeResponse({ ok: true }))
      fetchMock.mockResolvedValueOnce(makeResponse({ ok: true, leaderboard: [] }))

      await apiClient.createSubmission({
        targetRank: 3,
        contributorName: 'Alice',
        modelName: 'GPT-X',
        scriptName: 'Scout',
        scriptCode: 'code',
      })
      await apiClient.approveSubmission('sub/1', { targetRank: 2, reviewNote: 'LGTM' })
      await apiClient.rejectSubmission('sub/2', { reviewNote: 'Invalid', blockSource: true })
      await apiClient.restoreHistory('hist/9')

      expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/submissions', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          targetRank: 3,
          contributorName: 'Alice',
          modelName: 'GPT-X',
          scriptName: 'Scout',
          scriptCode: 'code',
        }),
        signal: undefined,
      })
      expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/admin/submissions/sub%2F1/approve', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ targetRank: 2, reviewNote: 'LGTM' }),
        signal: undefined,
      })
      expect(fetchMock).toHaveBeenNthCalledWith(3, '/api/admin/submissions/sub%2F2/reject', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ reviewNote: 'Invalid', blockSource: true }),
        signal: undefined,
      })
      expect(fetchMock).toHaveBeenNthCalledWith(4, '/api/admin/history/hist%2F9/restore', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE },
        signal: undefined,
      })
    })
  })

  describe('error handling', () => {
    it('throws ApiError with server { error } message and status on non-2xx JSON response', async () => {
      fetchMock.mockResolvedValueOnce(makeResponse({ error: 'Too many attempts, retry later' }, 429))

      const caught = await apiClient.verifyAdmin('wrong').catch((err: unknown) => err)

      expect(caught).toBeInstanceOf(ApiError)
      const apiErr = caught as ApiError
      expect(apiErr.status).toBe(429)
      expect(apiErr.message).toBe('Too many attempts, retry later')
      expect(apiErr.body).toEqual({ error: 'Too many attempts, retry later' })
    })

    it('falls back to HTTP status text when error response is non-JSON or lacks error field', async () => {
      fetchMock.mockResolvedValueOnce(makeResponse('Bad Gateway HTML', 502, true))
      fetchMock.mockResolvedValueOnce(makeResponse({ detail: 'missing error key' }, 403))

      const first = (await apiClient.getLeaderboard().catch((err: unknown) => err)) as ApiError
      const second = (await apiClient.reorderLeaderboard(1, 2).catch((err: unknown) => err)) as ApiError

      expect(first).toBeInstanceOf(ApiError)
      expect(first.status).toBe(502)
      expect(first.message).toBe('HTTP 502')
      expect(first.body).toBeNull()

      expect(second).toBeInstanceOf(ApiError)
      expect(second.status).toBe(403)
      expect(second.message).toBe('HTTP 403')
      expect(second.body).toEqual({ detail: 'missing error key' })
    })

    it('propagates network errors when fetch rejects', async () => {
      fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))

      await expect(apiClient.getLeaderboard()).rejects.toThrow('Failed to fetch')
    })
  })
})
