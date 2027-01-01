import { useEffect, useState } from 'react'
import { canProbeResolution, type PlaybackTarget } from '@shared/desktop/playback'
import type { VideoDetail, VideoResourceDetail } from '@shared/videoTypes'
import {
  groupPlayback,
  missingParts,
  playbackDraft,
  playbackSnapshot,
  playbackTags,
  playbackTitle,
  resolutionQuality,
  type PlaybackPlan
} from '@shared/playbackVersions'
import { api } from '../api'
import Button from './Button'
import PlaybackVersionEditor from './PlaybackVersionEditor'
import { formatVideoQuality } from './videoResourcePresentation'
import { expectedVideoVersion } from '@shared/protocol/versions'
import { useToast } from './Toast'
import { ListStart, Pin, Play, SquarePen } from 'lucide-react'
import DetailIconButton from './DetailIconButton'
import { DetailSection, DetailSectionActions, DetailSectionHead, DetailSectionCount } from './DetailSection'
import DetailSectionTitle from './DetailSectionTitle'
import { UI_ICON, UI_ICON_SM } from './iconDefaults'
import detailButton from './DetailIconButton.module.css'
import meta from './VideoDetailMeta.module.css'
import styles from './PlaybackVersions.module.css'

function fileName(r: VideoResourceDetail) {
  return r.display_name || r.display_locator.split(/[\\/]/).pop() || '资源 #' + r.id
}

function reconcileEditions(versions: PlaybackPlan['versions'], original: PlaybackPlan['original']): PlaybackPlan['versions'] {
  if (original === 'censored') return versions
  return versions.map(version => ({ ...version, edition: original === 'uncensored' ? 'original' : null }))
}

export default function PlaybackVersions({
  video,
  libraryId,
  onChange,
  onPlay,
  onNext,
  onDefault
}: {
  video: VideoDetail
  libraryId: number
  onChange: () => void
  onPlay: (id: number) => void
  onNext?: (id: number) => void
  onDefault: (id: number) => void
}) {
  const [editing, setEditing] = useState<(
    Pick<VideoDetail, 'generation' | 'revision' | 'resources'> & { snapshot: string }
  ) | null>(null)
  const [busy, setBusy] = useState(false)
  const [probe, setProbe] = useState<{ id: string; target: PlaybackTarget } | null>(null)
  const [draft, setDraft] = useState(() => playbackDraft(video.resources))
  const [original, setOriginal] = useState<PlaybackPlan['original']>(video.original_censorship ?? null)
  const toast = useToast()
  const groups = groupPlayback(video.resources)
  const snapshot = playbackSnapshot(video.resources, video.original_censorship)
  const stale = !!editing && (editing.snapshot !== snapshot ||
    editing.generation !== video.generation || editing.revision !== video.revision)
  const byId = new Map((editing?.resources ?? video.resources).map((row) => [row.id, row]))
  useEffect(() => {
    if (!probe) return
    if (!editing || stale || video.id !== probe.target.videoId || libraryId !== probe.target.libraryId) {
      setProbe(null)
      return
    }
    let pending = true
    const { id, target } = probe
    void api.playback.probeResolution({ action: 'probe', id, target }).catch(() => null).then(result => {
      if (!pending) return
      pending = false
      setProbe(null)
      if (!result) {
        const resource = editing.resources.find(row => row.id === target.resourceId)
        toast.show(resource && resource.kind !== 'local'
          ? '未能读取分辨率，已保留原值。请确认链接可直接播放，或手动填写。'
          : '未能读取视频分辨率，已保留原值。可重试或手动输入。', 'error')
        return
      }
      const { width, height } = result
      const quality = resolutionQuality(width, height)
      // A disc may have moved while the reader was opening. Update by resource ID only.
      setDraft(current => {
        const next = structuredClone(current)
        for (const version of next) {
          const part = version.parts.find(item => item.id === target.resourceId)
          if (part) part.quality = quality
        }
        return next
      })
      toast.show('已探测到 ' + width + ' × ' + height + '，已填入 ' + formatVideoQuality(quality), 'success')
    })
    return () => {
      if (!pending) return
      pending = false
      void api.playback.probeResolution({ action: 'cancel', id }).catch(() => {})
    }
  }, [probe, editing, stale, video.id, libraryId, toast])

  if (!groups.length && !editing) return null

  async function save() {
    if (!editing || stale || busy || probe) return
    setBusy(true)
    try {
      await api.videos.organize({
        videoId: video.id,
        libraryId,
        original,
        snapshot: editing.snapshot,
        versions: draft
      }, expectedVideoVersion(editing))
      setEditing(null)
      onChange()
    } catch (error) {
      toast.show((error as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <DetailSection className={styles.panel} aria-label="播放版本">
      <DetailSectionHead className={styles.header}>
        <DetailSectionTitle grow>播放版本</DetailSectionTitle>
        {editing ? (
          <>
            <DetailSectionCount>{draft.length} 个</DetailSectionCount>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(null)}>取消</Button>
            <Button size="sm" variant="primary" disabled={stale || !!probe} busy={busy} onClick={() => void save()}>
              保存整理
            </Button>
          </>
        ) : (
          <DetailSectionActions>
            <DetailSectionCount>{groups.length} 个</DetailSectionCount>
            <DetailIconButton
              compact
              icon={<SquarePen {...UI_ICON} />}
              label="整理版本"
              onClick={() => {
                const versions = playbackDraft(video.resources)
                // With an unknown release, keep existing filename hints read-only.
                setDraft(!video.personal && video.original_censorship === 'uncensored'
                  ? reconcileEditions(versions, video.original_censorship) : versions)
                setOriginal(video.original_censorship ?? null)
                setEditing({ snapshot, resources: video.resources, generation: video.generation, revision: video.revision })
              }}
            />
          </DetailSectionActions>
        )}
      </DetailSectionHead>
      {stale && <p className={styles.warning} role="alert">播放资源已变化，已保留本次编辑。请取消后重新整理。</p>}
      {editing ? (
        <PlaybackVersionEditor
          personal={!!video.personal}
          busy={busy}
          original={original}
          onOriginalChange={next => {
            if (next === original) return
            setOriginal(next)
            setDraft(current => reconcileEditions(current, next))
          }}
          draft={draft}
          onChange={setDraft}
          resourceName={id => fileName(byId.get(id)!)}
          qualityProbe={resourceId => canProbeResolution(byId.get(resourceId)!) ? {
            pending: probe?.target.resourceId === resourceId,
            disabled: !!probe || stale || busy,
            run: () => setProbe({ id: crypto.randomUUID(), target: { libraryId, videoId: video.id, resourceId } })
          } : undefined}
        />
      ) : groups.map((group, index) => {
        const first = group[0]
        const gaps = missingParts(group)
        const isDefault = group.some((r) => r.is_primary)
        const single = group.length === 1
        const qualities = new Set(group.map((r) => formatVideoQuality(r.quality)))
        const incomplete = qualities.delete(undefined)
        const title = playbackTitle(group, index)
        const quality = qualities.size > 1 ? '混合清晰度' : incomplete ? '' : formatVideoQuality(first.quality)
        const tags = playbackTags(video, first, quality)
        return (
          <div className={meta.file} key={first.id} role="group" aria-label={title}>
            <div className={meta.fileMain}>
              <div className={meta.labelRow}>
                <strong className={meta.fileLabel} title={title}>{title}</strong>
                {isDefault && <span className={meta.badge} data-tone="accent">默认版本</span>}
                {tags.map((tag, i) => <span key={i} className={meta.badge}>{tag}</span>)}
                {single && first.part_number && <span className={meta.badge}>CD{first.part_number}</span>}
                {single && !!first.is_missing && <span className={meta.badge} data-tone="warning">文件缺失</span>}
                {gaps.length > 0 && (
                  <span className={meta.badge} data-tone="warning">
                    缺少 CD{gaps.slice(0, 5).join('、CD')}{gaps.length > 5 ? ' 等' : ''}
                  </span>
                )}
              </div>
              <div className={meta.path} title={single ? fileName(first) : undefined}>
                {single ? fileName(first) : `共 ${group.length} 盘`}
              </div>
            </div>
            <div className={meta.actions}>
              {onNext && <DetailIconButton
                className={meta.resourceAction}
                icon={<ListStart {...UI_ICON} />}
                label="下一部播放"
                disabled={!!first.is_missing || (first.part_number ?? 1) !== 1}
                onClick={() => onNext(first.id)}
              />}
              {!isDefault && (
                <DetailIconButton
                  className={meta.resourceAction}
                  icon={<Pin {...UI_ICON} />}
                  label="设为默认版本"
                  disabled={!!first.is_missing || (first.part_number ?? 1) !== 1}
                  onClick={() => onDefault(first.id)}
                />
              )}
              {single ? (
                <DetailIconButton
                  className={meta.resourceAction}
                  icon={<Play {...UI_ICON} />}
                  label="播放此版本"
                  disabled={!!first.is_missing}
                  onClick={() => onPlay(first.id)}
                />
              ) : (
                <div className={styles.discs}>
                  {group.map((r) => r.is_missing ? (
                    <span key={r.id} className={meta.badge} data-tone="warning" title={fileName(r)}>
                      CD{r.part_number ?? 1} · 文件缺失
                    </span>
                  ) : (
                    <Button
                      key={r.id}
                      size="sm"
                      variant="ghost"
                      className={`${detailButton.root} ${styles.action}`}
                      title={fileName(r)}
                      aria-label={`播放 CD${r.part_number ?? 1}`}
                      onClick={() => onPlay(r.id)}
                    >
                      <Play {...UI_ICON_SM} />
                      CD{r.part_number ?? 1}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )
      })}
    </DetailSection>
  )
}
