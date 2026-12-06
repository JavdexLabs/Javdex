import type { KeyboardEventHandler } from 'react'
import { Check, Droplets, Moon, PanelsTopLeft, Sun } from 'lucide-react'
import { desktopPalette, type DesktopAppearance, type DesktopPalette } from '@shared/desktop/appearance'
import { GLASS_OPTIONS, THEME_OPTIONS, type PaletteOption } from '../../theme'
import { UI_ICON_SM } from '../iconDefaults'
import { SegmentedControl, SegmentedOption } from '../SegmentedControl'
import { SettingsCard } from './SettingsPrimitives'
import styles from './ThemePreview.module.css'

/** Preview a palette without changing the active application theme. */
export function ThemeSwatch({
  theme,
  className = ''
}: {
  theme: DesktopPalette
  className?: string
}): JSX.Element {
  return (
    <span
      data-theme={theme}
      className={`${styles.palette} ${styles.swatch}${className ? ` ${className}` : ''}`}
      aria-hidden
    />
  )
}

export function ThemeChoice({
  option,
  selected,
  onClick,
  onKeyDown
}: {
  option: PaletteOption
  selected: boolean
  onClick: () => void
  onKeyDown: KeyboardEventHandler<HTMLButtonElement>
}): JSX.Element {
  const Icon = option.id === 'glass-day' ? Sun : option.id === 'glass-night' ? Moon : null
  return (
    <button
      type="button"
      data-theme={option.id}
      className={`${styles.palette} ${styles.choice}`}
      role="radio"
      aria-checked={selected}
      tabIndex={selected ? 0 : -1}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      <ThemeSwatch theme={option.id} />
      <span className={styles.label}>
        {Icon && <Icon {...UI_ICON_SM} aria-hidden />}
        {option.label}
      </span>
      <span className={styles.hint}>{option.hint}</span>
      {selected && <Check className={styles.check} {...UI_ICON_SM} aria-hidden />}
    </button>
  )
}

export function AppearancePicker({ appearance, onChange }: {
  appearance: DesktopAppearance
  onChange: (next: DesktopAppearance) => void
}): JSX.Element {
  const glass = appearance.appearanceMode === 'glass'
  const options = glass ? GLASS_OPTIONS : THEME_OPTIONS
  const current = desktopPalette(appearance)
  const select = (id: DesktopPalette): void => {
    if (id === current) return
    if (id === 'glass-day' || id === 'glass-night') {
      onChange({ ...appearance, glassTone: id === 'glass-day' ? 'day' : 'night' })
    } else {
      onChange({ ...appearance, theme: id })
    }
  }

  return (
    <SettingsCard
      title="界面模式"
      hint="切换立即生效，两种模式分别记住配色。"
      headerClassName={styles.header}
      actions={
        <SegmentedControl aria-label="界面模式" variant="subtle">
          <SegmentedOption selected={!glass} onClick={() => glass && onChange({ ...appearance, appearanceMode: 'classic' })}>
            <PanelsTopLeft {...UI_ICON_SM} aria-hidden />经典模式
          </SegmentedOption>
          <SegmentedOption selected={glass} onClick={() => !glass && onChange({ ...appearance, appearanceMode: 'glass' })}>
            <Droplets {...UI_ICON_SM} aria-hidden />液态玻璃
          </SegmentedOption>
        </SegmentedControl>
      }
    >
      <div className={styles.grid} data-mode={appearance.appearanceMode} role="radiogroup" aria-label="界面主题">
        {options.map((option, index) => (
          <ThemeChoice
            key={option.id}
            option={option}
            selected={current === option.id}
            onClick={() => select(option.id)}
            onKeyDown={(event) => {
              const direction = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1
                : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0
              if (!direction) return
              event.preventDefault()
              const next = (index + direction + options.length) % options.length
              select(options[next].id)
              event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
            }}
          />
        ))}
      </div>
    </SettingsCard>
  )
}
