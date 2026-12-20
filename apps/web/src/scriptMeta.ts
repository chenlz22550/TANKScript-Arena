export interface ParsedScriptMeta {
  model: string | null
  effort: string | null
  generatedDate: string | null
  scriptName: string | null
}

function cleanValue(raw: string | undefined, maxLen = 40): string | null {
  if (!raw) return null
  const trimmed = raw
    .trim()
    .replace(/^['"`「『《\[(<]+/, '')
    .replace(/['"`」』》\]>),\s;]+$/, '')
    .trim()
  if (!trimmed) return null
  // Ignore unedited template placeholders such as "<你当前使用的真实模型名称...>".
  if (/^(?:你当前|填写|当前思考强度|脚本生成日期|本战术脚本名称|your\s+model|model\s+name|thinking\s+effort|script\s+name|placeholder|yyyy-mm-dd)/i.test(trimmed)) return null
  if (trimmed.includes('例如') || trimmed.includes('e.g.')) return null
  return trimmed.slice(0, maxLen)
}

/**
 * Extracts the AI model name, thinking effort, generated date and script name embedded in a pasted JS script.
 * Supports comment headers (`// @model`, `// @effort`, `// @date`, `// @script` and Chinese/English aliases)
 * as well as JS constants (`MODEL_NAME`, `THINKING_EFFORT`, `GENERATED_DATE`, `SCRIPT_META`, `CFG.label`).
 */
export function parseScriptMeta(code: string): ParsedScriptMeta {
  const head = code.slice(0, 4000)

  const matchFirst = (patterns: RegExp[], maxLen = 40): string | null => {
    for (const pattern of patterns) {
      const match = head.match(pattern)
      if (!match) continue
      const candidate = cleanValue(match[2] ?? match[1], maxLen)
      if (candidate) return candidate
    }
    return null
  }

  const model = matchFirst([
    /(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*@model\b\s*[:：=]?\s*([^\n*]+)/i,
    /(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*(?:model(?:\s*name)?|ai\s*model|模型(?:名称)?)\s*[:：=]\s*([^\n*]+)/i,
    /\b(?:const|let|var)\s+MODEL(?:_NAME)?\s*=\s*(['"`])([^'"`\n]+)\1/,
    /\bself\.MODEL(?:_NAME)?\s*=\s*(['"`])([^'"`\n]+)\1/,
    /\b(?:SCRIPT_META|META)\s*=\s*\{[^}]{0,320}\bmodel\s*:\s*(['"`])([^'"`\n]+)\1/i,
  ])

  const effort = matchFirst([
    /(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*@(?:effort|thinking(?:[-_]?effort)?|reasoning(?:[-_]?effort)?)\b\s*[:：=]?\s*([^\n*]+)/i,
    /(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*(?:thinking\s*effort|reasoning\s*effort|effort|思考强度|推理强度)\s*[:：=]\s*([^\n*]+)/i,
    /\b(?:const|let|var)\s+(?:THINKING_)?EFFORT\s*=\s*(['"`])([^'"`\n]+)\1/,
    /\b(?:SCRIPT_META|META)\s*=\s*\{[^}]{0,320}\b(?:effort|thinkingEffort|reasoning)\s*:\s*(['"`])([^'"`\n]+)\1/i,
  ], 24)

  const generatedDate = matchFirst([
    /(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*@(?:date|generated(?:[-_]?at)?|created(?:[-_]?at)?)\b\s*[:：=]?\s*([^\n*]+)/i,
    /(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*(?:generated\s*date|created\s*date|date|生成日期|创建日期|日期)\s*[:：=]\s*([^\n*]+)/i,
    /\b(?:const|let|var)\s+(?:GENERATED_)?DATE\s*=\s*(['"`])([^'"`\n]+)\1/,
    /\b(?:SCRIPT_META|META)\s*=\s*\{[^}]{0,320}\b(?:date|generatedDate|createdAt)\s*:\s*(['"`])([^'"`\n]+)\1/i,
  ], 24)

  const scriptName = matchFirst([
    /(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*@(?:script|name|title)\b\s*[:：=]?\s*([^\n*]+)/i,
    /(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*(?:script(?:\s*name)?|脚本(?:名称)?)\s*[:：=]\s*([^\n*]+)/i,
    /\b(?:const|let|var)\s+SCRIPT_NAME\s*=\s*(['"`])([^'"`\n]+)\1/,
    /\b(?:SCRIPT_META|META)\s*=\s*\{[^}]{0,320}\b(?:name|script|title)\s*:\s*(['"`])([^'"`\n]+)\1/i,
    /\bconst\s+CFG\s*=\s*\{[^}]{0,200}"label"\s*:\s*"([^"\n]+)"/,
  ])

  return { model, effort, generatedDate, scriptName }
}

export type ModelFamily = 'claude' | 'gpt' | 'grok' | 'deepseek' | 'gemini' | 'official' | 'other'

export function classifyModelFamily(name: string | null | undefined): ModelFamily {
  const s = (name ?? '').toLowerCase()
  if (!s) return 'other'
  if (s.includes('claude') || s.includes('opus') || s.includes('sonnet') || s.includes('haiku')) return 'claude'
  if (s.includes('gpt') || s.includes('openai') || /\bo[134](?:-|\b)/.test(s)) return 'gpt'
  if (s.includes('grok')) return 'grok'
  if (s.includes('deepseek')) return 'deepseek'
  if (s.includes('gemini')) return 'gemini'
  if (s.includes('官方') || s.includes('official')) return 'official'
  return 'other'
}

export function resolveLeaderboardModel(entry: { modelName?: string; playerName: string; scriptName: string }): { label: string; family: ModelFamily } | null {
  const explicit = entry.modelName?.trim()
  if (explicit) return { label: explicit, family: classifyModelFamily(explicit) }
  const text = `${entry.playerName} ${entry.scriptName}`
  const family = classifyModelFamily(text)
  if (family === 'official') return { label: 'OFFICIAL', family }
  if (family !== 'other') {
    const known = text.match(/(claude[\w.\- ]{0,16}|gpt[\w.\- ]{0,12}|o[134][\w.\-]{0,10}|grok[\w.\- ]{0,10}|deepseek[\w.\- ]{0,12}|gemini[\w.\- ]{0,14})/i)
    return { label: (known?.[1] ?? family.toUpperCase()).trim(), family }
  }
  return null
}
