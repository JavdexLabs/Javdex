import { useState } from 'react'
import type { VideoDetail, VideoResourceDetail } from '@shared/videoTypes'
import {
  groupPlayback,
  missingParts,
  playbackDraft,
  playbackSnapshot,
  playbackTitle,
  type PlaybackPlan
} from '@shared/playbackVersions'
import { api } from '../api'
import Button from './Button'
import TextInput from './TextInput'
import SelectControl from './SelectControl'
import { useToast } from './Toast'
import { Check, Disc3, ListVideo, Play, SkipForward } from 'lucide-react'
import { DetailSection, DetailSectionHead, DetailSectionCount } from './DetailSection'
import DetailSectionTitle from './DetailSectionTitle'
import { UI_ICON, UI_ICON_MD, UI_ICON_SM } from './iconDefaults'
import styles from './PlaybackVersions.module.css'

function fileName(r: VideoResourceDetail) {
  return r.display_name || r.display_locator.split(/[\\/]/).pop() || '资源 #' + r.id
}

export default function PlaybackVersions({
  video,
  libraryId,
  onChange,
  onPlay,
  onDefault
}: {
  video: VideoDetail
  libraryId: number
  onChange: () => void
  onPlay: (id: number) => void
  onDefault: (id: number) => void
}) {
  const [editing, setEditing] = useState<{ snapshot: string; resources: VideoDetail['resources'] } | null>(
    null
  )
  const [busy, setBusy] = useState(false)
  const [current, setCurrent] = useState<number>()
  const [draft, setDraft] = useState(() => playbackDraft(video.resources))
  const [original, setOriginal] = useState<PlaybackPlan['original']>(video.original_censorship ?? null)
  const toast = useToast()
  const groups = groupPlayback(video.resources)
  const snapshot = playbackSnapshot(video.resources, video.original_censorship)
  const stale = !!editing && editing.snapshot !== snapshot
  const byId = new Map((editing?.resources ?? video.resources).map((row) => [row.id, row]))
  if (!groups.length && !editing) return null

  function move(index: number, id: number, to: number) {
    const next = structuredClone(draft)
    const group = next[index]
    const [part] = group.parts.splice(
      group.parts.findIndex((p) => p.id === id),
      1
    )
    if (to === -1) next.push({ ...group, label: '', parts: [{ ...part, number: null }] })
    else {
      const target = next[to]
      target.parts[0].number ??= 1
      part.number = Math.max(...target.parts.map((p) => p.number ?? 0)) + 1
      target.parts.push(part)
    }
    setDraft(next.filter((v) => v.parts.length))
  }

  async function save() {
    if (!editing || stale || busy) return
    setBusy(true)
    try {
      await api.videos.organize({
        videoId: video.id,
        libraryId,
        original,
        snapshot: editing.snapshot,
        versions: draft
      })
      setEditing(null)
      onChange()
    } catch (error) {
      toast.show((error as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const play = (id: number) => {
    setCurrent(id)
    onPlay(id)
  }
  return (
    <DetailSection className={styles.panel} aria-label="播放版本">
      <DetailSectionHead className={styles.header}>
        <DetailSectionTitle grow>播放版本</DetailSectionTitle>
        <DetailSectionCount>{editing ? draft.length : groups.length} 个版本</DetailSectionCount>
        {editing ? (
          <>
            <div className={styles.original}>
              <SelectControl
                value={original ?? ''}
                aria-label="原始发行状态"
                disabled={busy}
                onChange={(e) => setOriginal((e.target.value as PlaybackPlan['original']) || null)}
              >
                <option value="">未标注原始状态</option>
                <option value="censored">原始有码</option>
                <option value="uncensored">原始无码</option>
              </SelectControl>
            </div>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(null)}>取消</Button>
            <Button size="sm" variant="primary" disabled={stale} busy={busy} onClick={() => void save()}>
              保存整理
            </Button>
          </>
        ) : (
          <>
            {video.original_censorship && (
              <span className={styles.note}>
                {video.original_censorship === 'censored' ? '原始有码' : '原始无码'}
              </span>
            )}
            <Button
              className={styles.action}
              size="sm"
              onClick={() => {
                setDraft(playbackDraft(video.resources))
                setOriginal(video.original_censorship ?? null)
                setEditing({ snapshot, resources: video.resources })
              }}
            >
              <ListVideo {...UI_ICON_MD} />整理版本
            </Button>
          </>
        )}
      </DetailSectionHead>
      {stale && <p className={styles.warning} role="alert">播放资源已变化，已保留本次编辑。请取消后重新整理。</p>}
      {editing && (
        <p className={styles.note}>
          同一版本的分盘按盘号播放，独立文件可留空盘号。保存后重新扫描会保留整理结果。
        </p>
      )}
      {editing
        ? draft.map((version, index) => {
            function update(mutator: (copy: typeof version) => void) {
              const next = structuredClone(draft)
              mutator(next[index])
              setDraft(next)
            }
            return (
              <fieldset key={version.parts[0].id} className={styles.version} disabled={busy} aria-label={`版本 ${index + 1}`}>
                <div className={styles.versionFields}>
                  <strong>版本 {index + 1}</strong>
                  <TextInput
                    className={styles.input}
                    aria-label="版本名称"
                    placeholder="版本名称"
                    maxLength={120}
                    value={version.label}
                    onChange={(e) =>
                      update((v) => {
                        v.label = e.target.value
                      })
                    }
                  />
                  <SelectControl
                    value={version.edition ?? ''}
                    aria-label="版本内容"
                    onChange={(e) =>
                      update((v) => {
                        v.edition = (e.target.value as typeof v.edition) || null
                      })
                    }
                  >
                    <option value="">未标注内容</option>
                    <option value="original">原版</option>
                    <option value="decensored">破解无码</option>
                  </SelectControl>
                  <SelectControl
                    value={version.projection ?? ''}
                    aria-label="画面格式"
                    onChange={(e) =>
                      update((v) => {
                        v.projection = (e.target.value as typeof v.projection) || null
                      })
                    }
                  >
                    <option value="">未标注格式</option>
                    <option value="flat">平面</option>
                    <option value="vr">VR</option>
                  </SelectControl>
                  {version.parts.length > 1 ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        setDraft(
                          draft.flatMap((v) =>
                            v !== version
                              ? [v]
                              : v.parts.map((p) => ({ ...v, label: '', parts: [{ ...p, number: null }] }))
                          )
                        )
                      }
                    >
                      解散为独立版本
                    </Button>
                  ) : <span className={styles.single}>单文件</span>}
                </div>
                <div className={styles.columns} aria-hidden="true">
                  <span>资源文件</span><span>盘号</span><span>清晰度</span><span>所属版本</span>
                </div>
                {version.parts.map((part, i) => (
                  <div className={styles.part} key={part.id}>
                    <span className={styles.filename} title={fileName(byId.get(part.id)!)}>
                      {fileName(byId.get(part.id)!)}
                    </span>
                    <TextInput
                      className={styles.input}
                      type="number"
                      min={1}
                      max={999}
                      aria-label="盘号"
                      placeholder="盘号"
                      value={part.number ?? ''}
                      onChange={(e) =>
                        update((v) => {
                          v.parts[i].number = e.target.value ? Number(e.target.value) : null
                        })
                      }
                    />
                    <TextInput
                      className={styles.input}
                      maxLength={30}
                      aria-label="清晰度"
                      placeholder="清晰度"
                      value={part.quality}
                      onChange={(e) =>
                        update((v) => {
                          v.parts[i].quality = e.target.value
                        })
                      }
                    />
                    <SelectControl
                      aria-label="所属版本"
                      value={index}
                      onChange={(e) => move(index, part.id, Number(e.target.value))}
                    >
                      {draft.map((v, j) => (
                        <option key={j} value={j}>
                          版本 {j + 1} {v.label}
                        </option>
                      ))}
                      {version.parts.length > 1 && <option value={-1}>独立版本</option>}
                    </SelectControl>
                  </div>
                ))}
              </fieldset>
            )
          })
        : groups.map((group, index) => {
            const first = group[0]
            const gaps = missingParts(group)
            const active = group.find((r) =>
              current ? r.id === current : r.is_primary && (r.part_number ?? 1) === 1 && !r.is_missing
            )
            const next = active && group.find((r) => r.part_number === (active.part_number ?? 1) + 1)
            const isDefault = group.some((r) => r.is_primary)
            const mixed = new Set(group.map((r) => r.quality)).size > 1
            const title = playbackTitle(group, index)
            return (
              <div className={styles.row} key={first.id} role="group" aria-label={title}>
                <span className={styles.icon} data-default={isDefault}><Disc3 {...UI_ICON} /></span>
                <div className={styles.identity}>
                  <strong className={styles.title} title={title}>{title}</strong>
                  {gaps.length > 0 ? (
                    <span className={styles.warning}>
                      缺少 CD{gaps.slice(0, 5).join('、CD')}{gaps.length > 5 ? ' 等' : ''}
                    </span>
                  ) : group.length > 1 ? (
                    <span className={styles.note}>共 {group.length} 盘</span>
                  ) : (
                    <span className={styles.filename} title={fileName(first)}>{fileName(first)}</span>
                  )}
                </div>
                <div className={styles.discs}>
                  {group.map((r) => r.is_missing ? (
                    <span key={r.id} className={styles.missing} title={fileName(r)}>
                      {r.part_number && `CD${r.part_number} · `}文件缺失
                    </span>
                  ) : (
                    <Button
                      key={r.id}
                      size="sm"
                      className={styles.action}
                      title={fileName(r)}
                      onClick={() => play(r.id)}
                    >
                      <Play {...UI_ICON_SM} />
                      {r.part_number ? 'CD' + r.part_number : '打开'}
                      {mixed && r.quality && <span className={styles.quality}>{r.quality}</span>}
                    </Button>
                  ))}
                  {next && !next.is_missing && (
                    <Button size="sm" className={styles.action} variant="ghost" onClick={() => play(next.id)}>
                      <SkipForward {...UI_ICON_SM} />下一盘
                    </Button>
                  )}
                </div>
                <div className={styles.defaultAction}>
                  {isDefault ? (
                    <span className={styles.badge}><Check {...UI_ICON_SM} />默认版本</span>
                  ) : (
                    <Button size="sm" variant="ghost"
                      disabled={!!first.is_missing || (first.part_number ?? 1) !== 1}
                      onClick={() => onDefault(first.id)}>
                      设为默认
                    </Button>
                  )}
                </div>
              </div>
            )
          })}
    </DetailSection>
  )
}
