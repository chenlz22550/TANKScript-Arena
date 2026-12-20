import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, apiClient } from '../api/client'
import type { AppCopy } from '../i18n'

export interface UseAdminSessionOptions {
  text: AppCopy
  showToast: (message: string, duration?: number) => void
  onAdminVerified?: () => void
  onAdminLoggedOut?: () => void
}

export function useAdminSession({
  text,
  showToast,
  onAdminVerified,
  onAdminLoggedOut,
}: UseAdminSessionOptions) {
  const [isAdmin, setIsAdmin] = useState(false)
  const [adminCheckDone, setAdminCheckDone] = useState(false)
  const [pendingReviewCount, setPendingReviewCount] = useState(0)
  const [adminModalOpen, setAdminModalOpen] = useState(false)
  const [adminInput, setAdminInput] = useState('')

  const isAdminRef = useRef(isAdmin)
  isAdminRef.current = isAdmin

  // Clean up any legacy plaintext admin token that earlier versions persisted in sessionStorage.
  useEffect(() => {
    try {
      window.sessionStorage.removeItem('tankscript-admin-token')
    } catch {
      /* ignore */
    }
  }, [])

  // Hidden admin entry: open the login dialog via the #admin URL hash or Cmd/Ctrl+Shift+A.
  useEffect(() => {
    const openFromHash = () => {
      if (window.location.hash.toLowerCase() !== '#admin') return
      setAdminModalOpen(true)
      history.replaceState(null, '', window.location.pathname + window.location.search)
    }
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        setAdminModalOpen(true)
      }
    }
    openFromHash()
    window.addEventListener('hashchange', openFromHash)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('hashchange', openFromHash)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    apiClient
      .getAdminStatus()
      .then(data => {
        if (cancelled) return
        if (data?.isAdmin) {
          setIsAdmin(true)
          setPendingReviewCount(Number(data.pendingCount ?? 0))
        } else {
          setIsAdmin(false)
          setPendingReviewCount(0)
        }
        setAdminCheckDone(true)
      })
      .catch(() => {
        if (cancelled) return
        setIsAdmin(false)
        setPendingReviewCount(0)
        setAdminCheckDone(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const verifyAdminLogin = useCallback(async () => {
    const token = adminInput.trim()
    if (!token) return
    try {
      const data = await apiClient.verifyAdmin(token)
      setIsAdmin(true)
      setAdminCheckDone(true)
      setPendingReviewCount(Number(data?.pendingCount ?? 0))
      setAdminModalOpen(false)
      setAdminInput('')
      onAdminVerified?.()
      showToast(text.admin.loginOk, 2400)
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.status === 429) {
          const detail =
            error.body && typeof error.body === 'object' && 'error' in error.body
              ? String((error.body as { error?: unknown }).error ?? '')
              : ''
          showToast(detail || text.admin.loginFailed, 3200)
        } else {
          showToast(text.admin.loginFailed, 2400)
        }
      } else {
        showToast(text.submitOffline, 2400)
      }
    }
  }, [adminInput, onAdminVerified, showToast, text.admin.loginFailed, text.admin.loginOk, text.submitOffline])

  const logoutAdmin = useCallback(() => {
    setIsAdmin(false)
    setPendingReviewCount(0)
    onAdminLoggedOut?.()
    void apiClient.logoutAdmin().catch(() => undefined)
    showToast(text.admin.logoutOk, 2000)
  }, [onAdminLoggedOut, showToast, text.admin.logoutOk])

  return {
    isAdmin,
    setIsAdmin,
    isAdminRef,
    adminCheckDone,
    pendingReviewCount,
    setPendingReviewCount,
    adminModalOpen,
    setAdminModalOpen,
    adminInput,
    setAdminInput,
    verifyAdminLogin,
    logoutAdmin,
  }
}
