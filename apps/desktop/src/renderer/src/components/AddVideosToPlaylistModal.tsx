import PlaylistVideoPicker from './PlaylistVideoPicker'
interface Props { videoIds:number[];source?:import('@shared/desktop/filmQueue').FilmQueueSource;onCancel:()=>void;onChanged?:()=>void }
export default function AddVideosToPlaylistModal(props: Props): JSX.Element {
  return <PlaylistVideoPicker {...props} subtitle={`${props.videoIds.length} 部`}/>
}
