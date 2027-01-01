import { useNavigate } from 'react-router-dom'
import { ROUTE_PATH } from '../listView/routePaths'
import { SegmentedControl, SegmentedOption } from './SegmentedControl'

export default function PlaylistKindSwitch({ clips = false }: { clips?: boolean }) {
  const navigate = useNavigate()
  return <SegmentedControl variant="toolbar" aria-label="清单类型">
    <SegmentedOption selected={!clips} onClick={() => clips && navigate(ROUTE_PATH.playlists)}>影片清单</SegmentedOption>
    <SegmentedOption selected={clips} onClick={() => !clips && navigate(ROUTE_PATH.clipPlaylists)}>片段清单</SegmentedOption>
  </SegmentedControl>
}
