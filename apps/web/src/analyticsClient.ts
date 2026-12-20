export type AnalyticsFeature =
  | 'battle_3d'
  | 'battle_headless'
  | 'duel'
  | 'challenge'
  | 'workbench'
  | 'gauntlet'

export type AnalyticsDeviceType = 'desktop' | 'mobile' | 'tablet'

const VISITOR_ID_STORAGE_KEY = 'tankscript-visitor-id'
const ADMIN_TOKEN_STORAGE_KEY = 'tankscript-admin-token'
const VISITOR_ID_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/

let memoryVisitorId: string | null = null

function generateFallbackVisitorId(): string {
  const timePart = Date.now().toString(36)
  const randA = Math.random().toString(36).slice(2, 12)
  const randB = Math.random().toString(36).slice(2, 12)
  return `v_${timePart}_${randA}${randB}`.slice(0, 40)
}

export function getOrCreateVisitorId(): string {
  if (memoryVisitorId && VISITOR_ID_PATTERN.test(memoryVisitorId)) {
    return memoryVisitorId
  }

  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const existing = window.localStorage.getItem(VISITOR_ID_STORAGE_KEY)
      if (existing && VISITOR_ID_PATTERN.test(existing)) {
        memoryVisitorId = existing
        return existing
      }
    }
  } catch {
    // Ignore storage read errors (e.g. private browsing / sandboxed iframes).
  }

  let created = ''
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      created = crypto.randomUUID()
    }
  } catch {
    // Fall back to random string generator below.
  }

  if (!VISITOR_ID_PATTERN.test(created)) {
    created = generateFallbackVisitorId()
  }

  memoryVisitorId = created

  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(VISITOR_ID_STORAGE_KEY, created)
    }
  } catch {
    // Ignore storage write errors.
  }

  return created
}

function shouldSkipTracking(isAdmin: boolean): boolean {
  if (isAdmin) return true
  try {
    if (typeof window === 'undefined') return true
    const token = window.sessionStorage?.getItem(ADMIN_TOKEN_STORAGE_KEY)
    if (token && token.trim().length > 0) return true
  } catch {
    // Ignore sessionStorage errors and proceed with explicit isAdmin flag.
  }
  return false
}

function detectDeviceType(): AnalyticsDeviceType {
  try {
    if (typeof navigator === 'undefined') return 'desktop'
    const ua = navigator.userAgent || ''
    const lower = ua.toLowerCase()
    const maxTouch = typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0

    // iPadOS 13+ reports Macintosh UA with touch points
    if (/ipad|tablet|playbook|silk/i.test(ua) || (lower.includes('macintosh') && maxTouch > 1)) {
      return 'tablet'
    }
    if (lower.includes('android') && !lower.includes('mobile')) {
      return 'tablet'
    }
    if (/mobi|iphone|ipod|android.*mobile|windows phone|blackberry|opera mini|iemobile/i.test(ua)) {
      return 'mobile'
    }

    if (typeof window !== 'undefined' && maxTouch > 0) {
      const width = Math.min(window.innerWidth || 1280, window.screen?.width || 1280)
      if (width < 768) return 'mobile'
      if (width < 1024) return 'tablet'
    }
  } catch {
    // Default to desktop on detection error.
  }
  return 'desktop'
}

function detectReferrerHost(): string {
  try {
    if (typeof document === 'undefined' || !document.referrer) return 'direct'
    const refUrl = new URL(document.referrer)
    const refHost = refUrl.hostname.trim().toLowerCase()
    if (!refHost) return 'direct'

    const currentHost =
      typeof window !== 'undefined' ? window.location.hostname.trim().toLowerCase() : ''
    if (currentHost && refHost === currentHost) return 'direct'

    return refHost.slice(0, 120)
  } catch {
    return 'direct'
  }
}

function normalizeLanguage(language: 'zh' | 'en'): 'zh' | 'en' | 'other' {
  if (language === 'zh' || language === 'en') return language
  return 'other'
}

function sendAnalyticsEvent(payload: Record<string, unknown>): void {
  try {
    if (typeof fetch !== 'function') return
    void fetch('/api/analytics/event', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {
      // Silently ignore network failures to never impact UX.
    })
  } catch {
    // Silently ignore synchronous errors.
  }
}

export function trackPageView(options: { language: 'zh' | 'en'; isAdmin: boolean }): void {
  if (shouldSkipTracking(options.isAdmin)) return
  try {
    sendAnalyticsEvent({
      eventType: 'page_view',
      visitorId: getOrCreateVisitorId(),
      deviceType: detectDeviceType(),
      language: normalizeLanguage(options.language),
      referrerHost: detectReferrerHost(),
    })
  } catch {
    // Silent fallback
  }
}

export function trackFeatureUse(
  feature: AnalyticsFeature,
  options: { language: 'zh' | 'en'; isAdmin: boolean },
): void {
  if (shouldSkipTracking(options.isAdmin)) return
  try {
    sendAnalyticsEvent({
      eventType: 'feature_use',
      visitorId: getOrCreateVisitorId(),
      feature,
      deviceType: detectDeviceType(),
      language: normalizeLanguage(options.language),
      referrerHost: detectReferrerHost(),
    })
  } catch {
    // Silent fallback
  }
}

export function trackTargetEngage(params: {
  engageKind: 'challenge' | 'duel'
  targetId: string
  targetLabel: string
  modelName: string
  language: 'zh' | 'en'
  isAdmin: boolean
}): void {
  if (shouldSkipTracking(params.isAdmin)) return
  try {
    const targetId = params.targetId.trim().slice(0, 80)
    const targetLabel = params.targetLabel.trim().slice(0, 120)
    const modelName = params.modelName.trim().slice(0, 64)

    if (!targetId && !targetLabel) return

    sendAnalyticsEvent({
      eventType: 'target_engage',
      visitorId: getOrCreateVisitorId(),
      engageKind: params.engageKind,
      targetId,
      targetLabel,
      modelName,
      deviceType: detectDeviceType(),
      language: normalizeLanguage(params.language),
      referrerHost: detectReferrerHost(),
    })
  } catch {
    // Silent fallback
  }
}
