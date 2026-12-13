import TextInput from '../TextInput'
import SearchInput from '../SearchInput'
import { useMemo, useState, type ChangeEvent } from 'react'
import type { ScraperPluginDescriptor } from '@shared/scrapeTypes'
import { ALL_ACTRESS_SCRAPE_FIELDS, ALL_VIDEO_SCRAPE_FIELDS } from '@shared/scrapeTypes'
import PluginCard from '../PluginCard'
import SelectControl from '../SelectControl'
import { useTheme } from '../ThemeProvider'
import { SettingsCard, SettingsEmptyPanel, SettingsRow, SettingsSectionBlock } from './SettingsPrimitives'
import type { PluginKind } from './PluginConfigModals'
import Button from '../Button'
import styles from './PluginsSettingsPanel.module.css'

export interface PluginDeleteTarget {
  kind: PluginKind
  name: string
  composite: boolean
}

type PluginSortMode = 'default' | 'coverage' | 'name'

function normalizeSearch(value: string): string {
  return value.trim().toLowerCase()
}

function pluginSearchText(plugin: ScraperPluginDescriptor): string {
  return [
    plugin.name,
    plugin.description,
    plugin.homepage,
    plugin.source,
    plugin.version,
    ...plugin.supportedFields
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
}

function preparePlugins(
  plugins: ScraperPluginDescriptor[],
  allFieldCount: number,
  defaultPluginName: string,
  query: string,
  sortMode: PluginSortMode
): ScraperPluginDescriptor[] {
  return plugins
    .map((plugin, index) => ({ plugin, index }))
    .filter(({ plugin }) => !query || pluginSearchText(plugin).includes(query))
    .sort((a, b) => {
      const defaultDelta =
        Number(b.plugin.name === defaultPluginName) - Number(a.plugin.name === defaultPluginName)
      if (defaultDelta !== 0) return defaultDelta

      if (sortMode === 'coverage') {
        const coverageDelta =
          b.plugin.supportedFields.length / allFieldCount -
          a.plugin.supportedFields.length / allFieldCount
        if (coverageDelta !== 0) return coverageDelta
      }

      if (sortMode === 'name') {
        const nameDelta = a.plugin.name.localeCompare(b.plugin.name, 'zh-Hans-CN', {
          numeric: true,
          sensitivity: 'base'
        })
        if (nameDelta !== 0) return nameDelta
      }

      return a.index - b.index
    })
    .map(({ plugin }) => plugin)
}

function bestCoverageLabel(plugins: ScraperPluginDescriptor[], allFieldCount: number): string {
  const best = plugins.reduce((max, plugin) => Math.max(max, plugin.supportedFields.length), 0)
  return `字段最高 ${best}/${allFieldCount}`
}

function countLabel(filtered: number, total: number): string {
  return filtered === total ? String(total) : `${filtered}/${total}`
}

export default function PluginsSettingsPanel({
  kind,
  videoUserPlugins,
  actressUserPlugins,
  videoCompositePlugins,
  actressCompositePlugins,
  defaultVideoPluginName,
  defaultActressPluginName,
  pluginBusy,
  onImport,
  onOpenDev,
  onEdit,
  onExport,
  onAiDebug,
  onRequestDelete,
  onSetDefault,
  onCreateComposite
}: {
  kind: PluginKind
  videoUserPlugins: ScraperPluginDescriptor[]
  actressUserPlugins: ScraperPluginDescriptor[]
  videoCompositePlugins: ScraperPluginDescriptor[]
  actressCompositePlugins: ScraperPluginDescriptor[]
  defaultVideoPluginName: string
  defaultActressPluginName: string
  pluginBusy: string | null
  onImport: () => void
  onOpenDev: () => void
  onEdit: (kind: PluginKind, plugin: ScraperPluginDescriptor) => void
  onExport: (kind: PluginKind, name: string) => void
  onAiDebug: (kind: PluginKind, name: string) => void
  onRequestDelete: (target: PluginDeleteTarget) => void
  onSetDefault: (kind: PluginKind, name: string) => void
  onCreateComposite: (kind: PluginKind) => void
}): JSX.Element {
  const glass = useTheme().appearance.appearanceMode === 'glass'
  const [searchQuery, setSearchQuery] = useState('')
  const [sortMode, setSortMode] = useState<PluginSortMode>('default')
  const searchProps = {
    value: searchQuery,
    onChange: (event: ChangeEvent<HTMLInputElement>) => setSearchQuery(event.target.value),
    placeholder: '插件名、站点、字段'
  }
  const normalizedQuery = normalizeSearch(searchQuery)
  const videoPlugins = useMemo(
    () => [...videoUserPlugins, ...videoCompositePlugins],
    [videoCompositePlugins, videoUserPlugins]
  )
  const actressPlugins = useMemo(
    () => [...actressUserPlugins, ...actressCompositePlugins],
    [actressCompositePlugins, actressUserPlugins]
  )

  const filteredVideoPlugins = useMemo(
    () =>
      preparePlugins(
        videoPlugins,
        ALL_VIDEO_SCRAPE_FIELDS.length,
        defaultVideoPluginName,
        normalizedQuery,
        sortMode
      ),
    [defaultVideoPluginName, normalizedQuery, sortMode, videoPlugins]
  )
  const filteredActressPlugins = useMemo(
    () =>
      preparePlugins(
        actressPlugins,
        ALL_ACTRESS_SCRAPE_FIELDS.length,
        defaultActressPluginName,
        normalizedQuery,
        sortMode
      ),
    [actressPlugins, defaultActressPluginName, normalizedQuery, sortMode]
  )
  const hasPlugins = (kind === 'video' ? videoPlugins : actressPlugins).length > 0

  const renderPluginGrid = (
    kind: PluginKind,
    plugins: ScraperPluginDescriptor[],
    allFieldCount: number,
    options: {
      defaultPluginName: string
    }
  ): JSX.Element => {
    if (plugins.length === 0) {
      return (
        <SettingsEmptyPanel variant="dashed" className={styles.emptyState}>
          没有符合筛选的{kind === 'video' ? '影片' : '演员'}插件
        </SettingsEmptyPanel>
      )
    }

    return (
      <div>
        <div className={styles.cardGrid} role="list">
          {plugins.map((plugin) => {
            const isDefault = plugin.name === options.defaultPluginName
            return (
              <PluginCard
                key={`${plugin.source}:${plugin.name}`}
                plugin={plugin}
                allFieldCount={allFieldCount}
                isDefault={isDefault}
                actionsDisabled={pluginBusy !== null}
                onEdit={() => onEdit(kind, plugin)}
                onExport={() => onExport(kind, plugin.name)}
                onAiDebug={() => onAiDebug(kind, plugin.name)}
                onRequestDelete={() =>
                  onRequestDelete({
                    kind,
                    name: plugin.name,
                    composite: plugin.source === 'composite'
                  })
                }
                onSetDefault={() => onSetDefault(kind, plugin.name)}
              />
            )
          })}
        </div>
      </div>
    )
  }

  return (
    <SettingsCard
      className={styles.root}
      title="全局刮削来源"
      hint={kind === 'video' ? '当前媒体库可单独指定影片来源；未指定时使用全局默认。' : '演员资料使用这里指定的全局默认来源。'}
      actions={
        <>
          <Button type="button" size="sm" onClick={onOpenDev}>
            开发助手
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={pluginBusy !== null}
            onClick={onImport}
          >
            导入插件
          </Button>
        </>
      }
    >
      {!hasPlugins ? (
        <SettingsEmptyPanel variant="dashed" className={styles.emptyState}>
          暂无{kind === 'video' ? '影片' : '演员'}插件，可导入或使用开发助手创建
        </SettingsEmptyPanel>
      ) : (
        <>
          <div className={styles.toolbar} role="search">
            {glass ? (
              <SearchInput variant="toolbar" fullWidth aria-label="搜索插件" {...searchProps} />
            ) : (
              <label className={styles.toolbarSearch}>
                <span>搜索</span>
                <TextInput density="workspace" className={styles.searchInput} {...searchProps} />
              </label>
            )}
            <label className={styles.toolbarSort}>
              <span>排序</span>
              <SelectControl
                aria-label="插件排序"
                variant={glass ? 'inline' : 'default'}
                value={sortMode}
                onChange={(event) => setSortMode(event.target.value as PluginSortMode)}
              >
                <option value="default">默认优先</option>
                <option value="coverage">字段覆盖</option>
                <option value="name">名称</option>
              </SelectControl>
            </label>
            {searchQuery && (
              <Button type="button" size="sm" variant={glass ? 'ghost' : 'default'} onClick={() => setSearchQuery('')}>
                清空
              </Button>
            )}
          </div>

          <SettingsRow title="按字段组合来源" description={kind === 'video' ? '分别选择封面、标题、评分等字段的来源。' : '分别选择头像、生日、简介等字段的来源。'}>
            <Button size="sm" disabled={pluginBusy !== null} onClick={() => onCreateComposite(kind)}>创建组合插件</Button>
          </SettingsRow>

          {kind === 'video' ? <SettingsSectionBlock
            title={
              <>
                影片插件
                <em>{countLabel(filteredVideoPlugins.length, videoPlugins.length)}</em>
              </>
            }
            hint={`默认 ${defaultVideoPluginName} · ${bestCoverageLabel(videoPlugins, ALL_VIDEO_SCRAPE_FIELDS.length)}`}

          >
            {renderPluginGrid('video', filteredVideoPlugins, ALL_VIDEO_SCRAPE_FIELDS.length, {
              defaultPluginName: defaultVideoPluginName
            })}
          </SettingsSectionBlock> : null}

          {kind === 'actress' ? <SettingsSectionBlock

            title={
              <>
                演员插件
                <em>{countLabel(filteredActressPlugins.length, actressPlugins.length)}</em>
              </>
            }
            hint={`默认 ${defaultActressPluginName} · ${bestCoverageLabel(actressPlugins, ALL_ACTRESS_SCRAPE_FIELDS.length)}`}

          >
            {renderPluginGrid('actress', filteredActressPlugins, ALL_ACTRESS_SCRAPE_FIELDS.length, {
              defaultPluginName: defaultActressPluginName
            })}
          </SettingsSectionBlock> : null}
        </>
      )}
    </SettingsCard>
  )
}
