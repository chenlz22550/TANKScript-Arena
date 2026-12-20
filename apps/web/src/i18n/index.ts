import type { MapHudCopy } from '../MapHud'
import { enCopy } from './en'
import { zhCopy } from './zh'

export type Language = 'zh' | 'en'

export const COPY = {
  zh: zhCopy,
  en: enCopy,
} as const

export type AppCopy = (typeof COPY)[Language]
export type ReportCopy = AppCopy['report']
export type HeadlessCopy = AppCopy['headless']
export type AdminCopy = AppCopy['admin']

export function getMapHudCopy(language: Language): MapHudCopy {
  const text = COPY[language]
  return language === 'zh'
    ? {
        red: '红方',
        blue: '蓝方',
        resource: '资源储备',
        income: '产出',
        nodes: '据点',
        army: '军力',
        strategic: text.strategic,
        idle: text.strategicIdle,
        perSec: '/秒',
        unitLabels: { light: '轻', medium: '中', heavy: '重' },
        collapse: '▴ 收起对比',
        expand: '▾ 资源 / 军力对比',
      }
    : {
        red: 'RED',
        blue: 'BLUE',
        resource: 'BANK',
        income: 'INCOME',
        nodes: 'NODES',
        army: 'ARMY',
        strategic: text.strategic,
        idle: text.strategicIdle,
        perSec: '/s',
        unitLabels: { light: 'L', medium: 'M', heavy: 'H' },
        collapse: '▴ Hide',
        expand: '▾ Resource / Army',
      }
}

export { zhCopy, enCopy }
