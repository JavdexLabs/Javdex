import { useDesktopSession } from '../desktop/DesktopSessionContext'
import Button from '../components/Button'
import { useActressVideoPage } from '../hooks/useActressVideoPage'
import { useRelatedVideoOffset } from '../hooks/useRelatedVideoOffset'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Outlet, useLocation, useMatch, useNavigate, useParams } from 'react-router-dom'
import { Bot, Inbox, Pencil, SearchCheck, SearchX } from 'lucide-react'
import { navigateBackFromActressDetail, navigateToActressWork } from '../listView/listNavigation'
import { LIST_PARAM } from '../listView/listQueryParams'
import { invalidateActressLibraryQueries } from '../query/invalidateLibraryQueries'
import { useListSurfaceRefetch } from '../hooks/useListSurfaceRefetch'
import { useScrollContainerMemory } from '../hooks/useScrollContainerMemory'
import { ROUTE_MATCH } from '../listView/routePaths'
import { buildActressScrapeMatchNameOptions } from '@shared/actressProfileOptions'
import type { ActressProfile } from '@shared/actressTypes'
import { expectedActressVersion } from '@shared/protocol/versions'
import type { ActressDeleteResult } from '@shared/actressIpcContract'
import { api, assetUrl } from '../api'
import { useToast } from '../components/Toast'
import Modal from '../components/Modal'
import ContinuousPosterGrid from '../components/ContinuousPosterGrid'
import EditActressModal from '../components/EditActressModal'
import MergeActressModal from '../components/MergeActressModal'
import ScrapeFieldsModal from '../components/ScrapeFieldsModal'
import ActressName from '../components/ActressName'
import ActressAvatar from '../components/ActressAvatar'
import ActressDeleteModal from '../components/ActressDeleteModal'
import { WorkbenchTabs } from '../components/workbench/Workbench'
import ActressGalleryPanel from '../components/ActressGalleryPanel'
import ActressProfileMeta, {
  buildActressProfileStats,
  buildActressProfileSubtitle,
  canMarkActressScrapeSuccess
} from '../components/ActressProfileMeta'
import DetailScrollBody from '../components/DetailScrollBody'
import DetailPane, { DetailPaneOverlay, DetailTitleInfo } from '../components/DetailPane'
import ImagePreviewLightbox from '../components/ImagePreviewLightbox'
import { useHistoryBackedImagePreviewState } from '../components/ImagePreviewOverlayContext'
import DetailActionBar from '../components/DetailActionBar'
import EmptyState from '../components/EmptyState'
import { UI_ICON } from '../components/iconDefaults'
import { useAppBackground } from '../components/AppBackgroundContext'
import { useDismissOverlaysOnNavigate } from '../hooks/useDismissOverlaysOnNavigate'
import { useScraperPluginCatalog } from '../hooks/useScraperPluginCatalog'
import { onAvatarAutoCropSaved } from '../avatarAutoCrop/events'
import type { ActressEditInput } from '@shared/actressTypes'
import type { ActressScrapeField, ActressScrapeUpdateMode } from '@shared/actressScrapeTypes'
import { resolveActressDetailDisplayBackgroundPath } from '@shared/detailDisplayBackground'
import { ACTRESS_SCRAPE_FIELD_OPTIONS, ACTRESS_SCRAPE_UPDATE_MODE_OPTIONS, ALL_ACTRESS_SCRAPE_FIELDS } from '@shared/actressScrapeTypes'
import { useAgentMetadataCollector } from '../components/agentMetadata/AgentMetadataCollectorContext'
import DetailInfoChip from '../components/DetailInfoChip'
import titleStyles from '../components/DetailTitle.module.css'
import styles from './ActressDetailPage.module.css'

export default function ActressDetailPage({ fromVideo = false }: { fromVideo?: boolean }): JSX.Element {
  const { id, actressId: actressIdParam } = useParams()
  const navigate = useNavigate()
  const { session } = useDesktopSession()
  const location = useLocation()
  const actressVideoStack = useMatch({ path: ROUTE_MATCH.actressVideoStack, end: false })
  const videoStackOpen = !fromVideo && Boolean(actressVideoStack)
  // Nested route params include descendant IDs; the route owns this instance's role.
  const actressId = Number(fromVideo ? actressIdParam : id ?? actressIdParam)
  const { offset: relatedOffset, move: moveRelated, align: alignRelated } = useRelatedVideoOffset(
    null,
    60,
    fromVideo ? LIST_PARAM.actressVideoOffset : LIST_PARAM.relatedVideoOffset
  )
  const works = useActressVideoPage(actressId, false, relatedOffset)
  const knownTotal = useRef<{ id: number; total: number } | null>(null)
  if (works.data) knownTotal.current = { id: actressId, total: works.data.total }
  const videoTotal = knownTotal.current?.id === actressId ? knownTotal.current.total : null
  const reloadWorks = useRef(works.reload)
  reloadWorks.current = works.reload
  const activeActressId = useRef(actressId)
  activeActressId.current = actressId
  const metadataSequence = useRef(0)

  const toast = useToast()
  const queryClient = useQueryClient()
  const [loadError, setLoadError] = useState<string | null>(null)
  const { setBackground, clearBackground } = useAppBackground()
  const [actress, setActress] = useState<ActressProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [showEdit, setShowEdit] = useState(false)
  const [editVersion, setEditVersion] = useState<{ generation?: number; revision?: number } | null>(null)
  const [showMerge, setShowMerge] = useState(false)
  const [scraping, setScraping] = useState(false)
  const { scrapers, pluginDetails, defaultScraper } = useScraperPluginCatalog('actress')
  const [scraperName, setScraperName] = useState('')
  const [actressDetailUseFirstGalleryBackground, setActressDetailUseFirstGalleryBackground] =
    useState(true)
  const [showScrapeFields, setShowScrapeFields] = useState(false)
  const [profileExpanded, setProfileExpanded] = useState(true)
  const tabId = useId()
  const [activeTab, setActiveTab] = useState<'gallery' | 'videos'>('videos')
  const {
    isOpen: avatarPreviewOpen,
    isEnabled: avatarPreviewEnabled,
    open: openAvatarPreview,
    close: closeAvatarPreview
  } = useHistoryBackedImagePreviewState()

  const dismissOverlays = useCallback(() => {
    setConfirmDelete(false)
    setConfirmClear(false)
    setShowEdit(false)
    setShowMerge(false)
    setShowScrapeFields(false)
    closeAvatarPreview()
  }, [closeAvatarPreview])

  useDismissOverlaysOnNavigate(dismissOverlays, location.pathname)

  const load = useCallback(
    (options?: { silent?: boolean }) => {
      if (activeActressId.current !== actressId) return Promise.resolve()
      const silent = options?.silent ?? false
      const sequence = ++metadataSequence.current
      const isCurrent = () => sequence === metadataSequence.current && activeActressId.current === actressId
      if (!silent) setLoading(true)
      else reloadWorks.current()
      return api.actresses
        .profile(actressId)
        .then(value => {
          if (!isCurrent()) return
          setLoadError(null)
          setActress(value)
        })
        .catch((error: unknown) => {
          if (!isCurrent()) return
          setActress(null)
          setLoadError((error instanceof Error ? error.message : '') || '请稍后重试。')
        })
        .finally(() => {
          if (isCurrent()) setLoading(false)
        })
    },
    [actressId]
  )
  const agentMetadata = useAgentMetadataCollector()

  useEffect(() => {
    setProfileExpanded(true)
    void load()
    return () => { metadataSequence.current += 1 }
  }, [actressId, load])

  useEffect(() => { alignRelated(works.known, works.total) }, [alignRelated, works.known, works.total])

  useEffect(
    () =>
      onAvatarAutoCropSaved((updatedActressId) => {
        if (updatedActressId === actressId) void load({ silent: true })
      }),
    [actressId, load]
  )

  const scrollMemoryKey = `actress-detail:${actressId}`
  const { ref: scrollRef } = useScrollContainerMemory(scrollMemoryKey)

  useListSurfaceRefetch(videoStackOpen, () => {
    void load({ silent: true })
  })

  useLayoutEffect(() => {
    const scope = `actress:${actressId}`
    return () => clearBackground(scope)
  }, [actressId, clearBackground])

  useEffect(() => {
    const scope = `actress:${actressId}`
    if (!actress || actress.id !== actressId) return
    const path = resolveActressDetailDisplayBackgroundPath(
      actress,
      actressDetailUseFirstGalleryBackground
    )
    if (path) setBackground(scope, { path, label: actress.main_name })
    else clearBackground(scope)
  }, [actress, actressId, actressDetailUseFirstGalleryBackground, clearBackground, setBackground])

  useEffect(() => {
    if (defaultScraper) {
      setScraperName((prev) => prev || defaultScraper)
    }
  }, [defaultScraper])

  useEffect(() => {
    api.settings
      .get()
      .then((settings) => {
        setActressDetailUseFirstGalleryBackground(settings.actressDetailUseFirstGalleryBackground)
      })
      .catch(() => {})
  }, [])

  const handleScrape = async (
    fields: ActressScrapeField[],
    site: string,
    mode?: ActressScrapeUpdateMode,
    queryName?: string,
    _missingFields?: ActressScrapeField[],
    useAliases?: boolean,
    autoCropAvatar = false
  ): Promise<void> => {
    setShowScrapeFields(false)
    setScraperName(site)
    setScraping(true)
    try {
      const outcome = await api.actressScrape.one(
        actressId,
        site || undefined,
        fields,
        mode,
        queryName,
        useAliases,
        autoCropAvatar
      )
      if (outcome.status === 'pending') {
        toast.show('发现名称冲突，结果已保存到待确认', 'info')
      } else if (outcome.status === 'failure') {
        toast.show(`匹配失败：${outcome.error}`, 'error')
      } else if (outcome.skipped) {
        toast.show('没有可补齐的字段', 'info')
      } else {
        toast.show('匹配完成', 'success')
      }
    } catch (e) {
      toast.show(`匹配失败：${(e as Error).message}`, 'error')
    } finally {
      void invalidateActressLibraryQueries(queryClient)
      await load({ silent: true })
      setScraping(false)
    }
  }

  const handleDeleted = (result: ActressDeleteResult): void => {
    toast.show('已删除该演员', 'success')
    if (result.cleanupFailures.length > 0) {
      const first = result.cleanupFailures[0]
      toast.show(
        `${result.cleanupFailures.length} 个演员资源清理失败：${first.path}（${first.error}）`,
        'info'
      )
    }
    void invalidateActressLibraryQueries(queryClient)
    navigateBackFromActressDetail(navigate, location)
  }

  const handleEditSave = async (input: ActressEditInput): Promise<void> => {
    await api.actresses.edit(actressId, input, expectedActressVersion(editVersion ?? {}))
    toast.show('演员资料已保存', 'success')
    setShowEdit(false)
    void load({ silent: true })
  }

  const handleMarkScrapeSuccess = async (): Promise<void> => {
    try {
      await api.actresses.markScrapeSuccess(actressId, expectedActressVersion(actress ?? {}))
      toast.show('已标记为刮削成功', 'success')
      void invalidateActressLibraryQueries(queryClient)
      await load({ silent: true })
    } catch (e) {
      toast.show(String((e as Error).message), 'error')
    }
  }

  const doClearMeta = async (): Promise<void> => {
    try {
      await api.actresses.clearMeta(actressId, expectedActressVersion(actress ?? {}))
      setConfirmClear(false)
      toast.show('已清除元数据', 'success')
      void invalidateActressLibraryQueries(queryClient)
      void load({ silent: true })
    } catch (e) {
      toast.show(String((e as Error).message), 'error')
    }
  }

  const scrapeMatchNameOptions = useMemo(
    () => (actress ? buildActressScrapeMatchNameOptions(actress) : []),
    [actress]
  )

  const videoOverlay = videoStackOpen ? (
    <DetailPaneOverlay>
      <Outlet />
    </DetailPaneOverlay>
  ) : null

  if (loading || (actress !== null && actress.id !== actressId)) {
    return (
      <DetailPane stacked={videoStackOpen}>
        <DetailScrollBody scrollRef={scrollRef}>
          <EmptyState loading />
        </DetailScrollBody>
        {videoOverlay}
      </DetailPane>
    )
  }
  if (!actress) {
    return (
      <DetailPane stacked={videoStackOpen}>
        <DetailScrollBody scrollRef={scrollRef}>
          <EmptyState
            icon={<SearchX {...UI_ICON} aria-hidden />}
            title={loadError ? '演员资料读取失败' : '未找到该演员'}
            description={loadError ?? '该演员可能已被删除或合并。'}
          >
            {loadError && <Button size="sm" onClick={() => void load()}>重试</Button>}
          </EmptyState>
        </DetailScrollBody>
        {videoOverlay}
      </DetailPane>
    )
  }

  const avatar = assetUrl(actress.avatar_path, 640)
  const avatarPreview = assetUrl(actress.avatar_source_path) ?? assetUrl(actress.avatar_path)
  const profileSubtitle = buildActressProfileSubtitle(actress)
  const profileStats = buildActressProfileStats(actress)
  const aliases = actress.aliases.filter(alias => alias.trim() &&
    ![actress.main_name, actress.name_en, actress.name_zh].includes(alias))
  const names = [profileSubtitle, ...aliases].filter(Boolean).join(' · ')

  const onAvatarKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (!avatarPreview || !avatarPreviewEnabled || e.defaultPrevented) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      openAvatarPreview()
    }
  }

  const profileActions = (
    <DetailActionBar
      ariaLabel="演员操作"
      variant="inline"
      actions={[
        {
          key: 'edit',
          icon: <Pencil {...UI_ICON} />,
          label: '编辑',
          onClick: () => {
            setEditVersion({ generation: actress.generation, revision: actress.revision })
            setShowEdit(true)
          }
        },
        {
          key: 'agent-scrape',
          icon: <Bot {...UI_ICON} />,
          label: 'Agent 刮削',
          onClick: () => agentMetadata.open(
            { kind: 'actress', id: actressId, label: actress.main_name },
            () => { void load({ silent: true }) }
          )
        },
        {
          key: 'scrape',
          icon: <SearchCheck {...UI_ICON} />,
          label: '修正匹配',
          title: scraping ? '匹配中…' : '修正匹配',
          busy: scraping,
          disabled: scraping,
          onClick: () => setShowScrapeFields(true)
        }
      ]}
      menuItems={[
        {
          key: 'merge',
          label: '合并演员',
          disabled: !works.data,
          onClick: () => setShowMerge(true)
        },
        {
          key: 'mark-success',
          label: '标记为刮削成功',
          hidden: !canMarkActressScrapeSuccess(actress.scraped_status),
          onClick: () => {
            void handleMarkScrapeSuccess()
          }
        },
        { key: 'danger-separator', type: 'separator' },
        {
          key: 'clear-meta',
          label: '清除元数据',
          danger: true,
          onClick: () => setConfirmClear(true)
        },
        {
          key: 'delete',
          label: '删除演员',
          danger: true,
          onClick: () => setConfirmDelete(true)
        }
      ]}
    />
  )

  return (
    <DetailPane
      stacked={videoStackOpen}
      titleAccessory={
        <DetailTitleInfo name={actress.main_name} total={videoTotal} photoCount={actress.display_gallery_count} />
      }
    >
      <DetailScrollBody scrollRef={scrollRef}>
      <div className={styles.layout}>
        <div className={styles.header}>
          <div
            className={styles.avatarFrame}
            data-preview={avatarPreview && avatarPreviewEnabled || undefined}
            role={avatarPreview && avatarPreviewEnabled ? 'button' : undefined}
            aria-label={
              avatarPreview && avatarPreviewEnabled
                ? `查看原图：${actress.main_name}`
                : undefined
            }
            tabIndex={avatarPreview && avatarPreviewEnabled ? 0 : undefined}
            title={avatarPreview && avatarPreviewEnabled ? '查看原图' : undefined}
            onClick={() => {
              if (avatarPreview && avatarPreviewEnabled) openAvatarPreview()
            }}
            onKeyDown={onAvatarKeyDown}
          >
            <ActressAvatar
              src={avatar}
              name={actress.main_name}
              gender={actress.gender}
              size="detail"
              className={styles.avatar}
            />
          </div>
          <div className={styles.head}>
            <div className={titleStyles.heading}>
              <h1 className={`${titleStyles.title} ${titleStyles.identity}`}>
                <ActressName name={actress.main_name} gender={actress.gender} />
              </h1>
              {profileActions}
            </div>
            {!profileExpanded && names && <p className={styles.subtitle} title={names}>{names}</p>}
            {!profileExpanded && profileStats.length > 0 && (
              <div className={styles.stats} aria-label="概要">
                {profileStats.map((stat) => (
                  <DetailInfoChip key={stat} variant="stat">
                    {stat}
                  </DetailInfoChip>
                ))}
              </div>
            )}
            {!profileExpanded && actress.profile_summary?.trim() && (
              <p className={styles.summary}>{actress.profile_summary}</p>
            )}
            <ActressProfileMeta actress={actress} expanded={profileExpanded}
              onToggle={() => setProfileExpanded(value => !value)} />
          </div>
        </div>
      </div>

      <WorkbenchTabs
        id={tabId}
        className={styles.tabs}
        label="演员详情内容"
        value={activeTab}
        items={[
          { id: 'videos', label: '出演作品', panelId: `${tabId}-content` },
          { id: 'gallery', label: '写真', panelId: `${tabId}-content` }
        ]}
        onChange={setActiveTab}
      />
      <div role="tabpanel" id={`${tabId}-content`} aria-labelledby={`${tabId}-${activeTab}`}>
        {activeTab === 'videos' ? (
          works.loading ? <EmptyState loading /> : works.error && works.total === 0 ? (
            <EmptyState variant="compact" title="关联影片加载失败" description={works.error}>
              <Button onClick={works.reload}>重试</Button>
            </EmptyState>
          ) : !works.data || works.data.videos.length === 0 ? (
            <EmptyState
              variant="compact"
              icon={<Inbox {...UI_ICON} aria-hidden />}
              title="暂无关联影片"
              description="影片刮削后会自动建立关联。"
            />
          ) : (
            <ContinuousPosterGrid
              window={works.window} source={{ kind: 'actress', actressId }}
              initialIndex={relatedOffset}
              onAnchor={moveRelated}
              onOpen={video => navigateToActressWork(navigate, location, actressId, video.id, relatedOffset, session.catalogId)}
              scope={`actress-works:${actressId}`}
            />
          )
        ) : (
          <ActressGalleryPanel
            key={actress.id}
            actressId={actress.id}
            revision={actress}
            posterPath={actress.poster_path}
            onChanged={() => {
              void load({ silent: true })
            }}
          />
        )}
      </div>
      </DetailScrollBody>

      {avatarPreviewOpen && avatarPreview && (
        <ImagePreviewLightbox
          items={[{ id: actress.id, src: avatarPreview }]}
          index={0}
          onClose={closeAvatarPreview}
          onIndexChange={() => {}}
          labels={{
            dialog: '查看演员原图',
            filmstrip: '演员原图',
            thumb: () => `原图：${actress.main_name}`
          }}
        />
      )}

      {videoOverlay}

      {showScrapeFields && (
        <ScrapeFieldsModal
          title="修正匹配"
          hint="先确定站点与更新方式，再勾选要写入的字段。"
          options={ACTRESS_SCRAPE_FIELD_OPTIONS}
          scrapers={scrapers}
          pluginDetails={pluginDetails}
          initialScraperName={scraperName}
          initialSelected={ALL_ACTRESS_SCRAPE_FIELDS}
          scraperTitle="演员刮削站点"
          updateModeOptions={ACTRESS_SCRAPE_UPDATE_MODE_OPTIONS}
          initialUpdateMode="fillEmpty"
          matchNameOptions={
            scrapeMatchNameOptions.length > 1 ? scrapeMatchNameOptions : undefined
          }
          initialMatchName={actress.main_name}
          matchNameHint="默认使用主名在站点搜索资料，也可改用别名尝试匹配。"
          showUseAliasesToggle
          useAliasesHint="开启后，主名未匹配时会依次尝试中文名、英文名及已存别名。"
          showAutoCropAvatarToggle
          autoCropAvatarHint="头像保存后立即按“外观”中的智能构图设置完成裁切。"
          onCancel={() => setShowScrapeFields(false)}
          onConfirm={(
            fields,
            site,
            _scope,
            mode,
            _missing,
            queryName,
            useAliases,
            _auxScope,
            autoCropAvatar
          ) => {
            void handleScrape(
              fields,
              site,
              mode as ActressScrapeUpdateMode | undefined,
              queryName,
              undefined,
              useAliases,
              autoCropAvatar
            )
          }}
        />
      )}

      {showEdit && (
        <EditActressModal
          actress={actress}
          onCancel={() => setShowEdit(false)}
          onSave={handleEditSave}
        />
      )}

      {showMerge && videoTotal !== null && (
        <MergeActressModal
          keepActress={actress}
          keepVideoCount={videoTotal}
          onCancel={() => setShowMerge(false)}
          onMerged={() => {
            setShowMerge(false)
            toast.show('演员已合并', 'success')
            void invalidateActressLibraryQueries(queryClient)
            void load({ silent: true })
          }}
        />
      )}

      {confirmClear && (
        <Modal
          title="清除元数据"
          size="sm"
          danger
          confirmText="清除元数据"
          onConfirm={doClearMeta}
          onCancel={() => setConfirmClear(false)}
        >
          <p>将清除「{actress.main_name}」的刮削资料，包括头像、写真、简介、三围和别名。</p>
          <p>保留主名、性别、影片关联和相关链接。</p>
        </Modal>
      )}

      {confirmDelete && (
        <ActressDeleteModal
          ids={[actress.id]}
          subjectLabel={`演员「${actress.main_name}」`}
          onCancel={() => setConfirmDelete(false)}
          onDeleted={(result) => {
            setConfirmDelete(false)
            handleDeleted(result)
          }}
        />
      )}
    </DetailPane>
  )
}
