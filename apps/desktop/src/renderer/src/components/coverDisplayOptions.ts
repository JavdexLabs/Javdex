import { RectangleHorizontal, RectangleVertical, type LucideIcon } from 'lucide-react'
import type { CoverDisplayMode, CoverSizePreset } from '@shared/settingsTypes'

export const COVER_MODE_OPTIONS = [
  { value: 'portrait', label: '竖版', icon: RectangleVertical },
  { value: 'landscape', label: '横版', icon: RectangleHorizontal }
] as const satisfies ReadonlyArray<{ value: CoverDisplayMode; label: string; icon: LucideIcon }>

export const COVER_SIZE_OPTIONS = [
  { value: 'sm', label: '小', title: '小封面' },
  { value: 'md', label: '标准', title: '标准封面' },
  { value: 'lg', label: '大', title: '大封面' },
  { value: 'xl', label: '特大', title: '特大封面' }
] as const satisfies ReadonlyArray<{ value: CoverSizePreset; label: string; title: string }>
