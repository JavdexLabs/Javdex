import { useRef, useState } from 'react'
import ChipRemoveButton from './ChipRemoveButton'
import styles from './AliasTagEditor.module.css'

interface Props {
  id?: string
  aliases: string[]
  onChange: (aliases: string[]) => void
  itemLabel?: string
  validateAddition?: (items: string[]) => string | undefined
  /** When set, clicking an alias chip promotes it to main name. */
  onPromoteToMain?: (alias: string) => void
  disabled?: boolean
  /** Keep focus between consecutive additions while an immediate save is pending. */
  saving?: boolean
  'aria-describedby'?: string
}

function splitAliasParts(raw: string): string[] {
  return raw
    .split(/[,，、]/)
    .map((part) => part.trim())
    .filter(Boolean)
}

function aliasKey(name: string): string {
  return name.toLowerCase().replace(/\s+/g, '')
}

/** Removable tag chips for editing entity aliases. */
export default function AliasTagEditor({
  id,
  aliases,
  onChange,
  itemLabel = '别名',
  validateAddition,
  onPromoteToMain,
  disabled,
  saving = false,
  'aria-describedby': ariaDescribedBy
}: Props): JSX.Element {
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string>()
  const inputRef = useRef<HTMLInputElement>(null)

  const addAliases = (parts: string[]): boolean => {
    if (!parts.length) return true
    if (validateAddition) {
      const next = [...aliases, ...parts]
      const message = validateAddition(next)
      setError(message)
      if (message) return false
      onChange(next)
      return true
    }
    const next = [...aliases]
    const seen = new Set(next.map(aliasKey))
    for (const part of parts) {
      const key = aliasKey(part)
      if (seen.has(key)) continue
      seen.add(key)
      next.push(part)
    }
    if (next.length !== aliases.length) onChange(next)
    return true
  }

  const removeAt = (index: number): void => {
    setError(undefined)
    onChange(aliases.filter((_, i) => i !== index))
  }

  const commitDraft = (): void => {
    if (disabled || saving || !draft.trim()) return
    if (addAliases(splitAliasParts(draft))) setDraft('')
  }

  return (
    <div
      className={styles.root}
      onClick={() => {
        if (!disabled) inputRef.current?.focus()
      }}
    >
      {aliases.map((alias, index) => (
        <span
          key={`${alias}-${index}`}
          className={styles.chip}
          data-promotable={onPromoteToMain ? 'true' : undefined}
          data-chip-remove-host
        >
          {onPromoteToMain ? (
            <button
              type="button"
              className={styles.chipName}
              onClick={(e) => {
                e.stopPropagation()
                onPromoteToMain(alias)
              }}
              disabled={disabled || saving}
              title={`将「${alias}」设为主名`}
            >
              {alias}
            </button>
          ) : (
            <span className={styles.chipName}>{alias}</span>
          )}
          <ChipRemoveButton
            reveal="always"
            onClick={(e) => {
              e.stopPropagation()
              removeAt(index)
            }}
            disabled={disabled || saving}
            label={`移除${itemLabel} ${alias}`}
          />
        </span>
      ))}
      <input
        ref={inputRef}
        id={id}
        className={styles.input}
        value={draft}
        disabled={disabled}
        readOnly={saving}
        aria-busy={saving || undefined}
        onChange={(e) => {
          setError(undefined)
          setDraft(e.target.value)
        }}
        onKeyDown={(e) => {
          if (saving || e.nativeEvent?.isComposing || e.keyCode === 229) return
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault()
            commitDraft()
          } else if (e.key === 'Backspace' && !draft && aliases.length > 0) {
            removeAt(aliases.length - 1)
          }
        }}
        onBlur={commitDraft}
        onPaste={(e) => {
          if (saving) return
          const text = e.clipboardData.getData('text')
          if (!/[,，、]/.test(text)) return
          e.preventDefault()
          setDraft(addAliases(splitAliasParts(text)) ? '' : text)
        }}
        placeholder={aliases.length ? `添加${itemLabel}…` : '输入后按 Enter 添加'}
        aria-label={`添加${itemLabel}`}
        aria-invalid={error ? true : undefined}
        aria-describedby={error && id ? id + '-error' : ariaDescribedBy}
      />
      {error && <span id={id && id + '-error'} role="alert">{error}</span>}
    </div>
  )
}
