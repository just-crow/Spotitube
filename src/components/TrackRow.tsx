import { useRef } from 'react';
import type { Video } from '../types';

type Props = {
  video: Video;
  index: number;
  isPlaying: boolean;
  liked: boolean;
  saved: boolean;
  hasPlaylists: boolean;
  inPlaylist?: boolean;
  downloadState?: 'idle' | 'downloading' | 'downloaded';
  onDownload?: () => void;
  onPlay: () => void;
  onLike: () => void;
  onSave: () => void;
  onAddToPlaylist?: () => void;
  onRemove?: () => void;
  onQueue: () => void;
  onRadio: () => void;
  onBlock?: () => void;
};

export function TrackRow({
  video,
  index,
  isPlaying,
  liked,
  saved,
  hasPlaylists,
  inPlaylist,
  downloadState,
  onDownload,
  onPlay,
  onLike,
  onSave,
  onAddToPlaylist,
  onRemove,
  onQueue,
  onRadio,
  onBlock,
}: Props) {
  const menu = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const actions: [string, (() => void) | undefined][] = [
    ['Save video', saved ? undefined : onSave],
    ['Add to playlist', hasPlaylists ? onAddToPlaylist : undefined],
    [downloadState === 'downloaded' ? 'Remove download' : 'Download for offline',
      downloadState === 'downloading' ? undefined : onDownload],
    ['Add to queue', onQueue],
    ['Start radio', onRadio],
    ['Remove from playlist', inPlaylist ? onRemove : undefined],
    ["Don't recommend…", onBlock],
  ];
  const icon = (label: string, glyph: string, action: () => void, active?: boolean) => (
    <button
      type="button"
      className={'icon ' + (active ? 'active' : '')}
      title={label}
      aria-label={label}
      onClick={action}
    >
      {glyph}
    </button>
  );

  return (
    <div className={'track' + (isPlaying ? ' is-playing' : '')}>
      <button className="track-play" onClick={onPlay}>
        <span className="index">{isPlaying ? '\u266a' : index + 1}</span>
        <span className="track-art" aria-hidden="true">{video.thumbnail_url &&
          <img src={video.thumbnail_url} alt="" onError={event => { event.currentTarget.hidden = true; }} />}</span>
        <span className="copy">
          <strong>{video.title}</strong>
          <small>{video.author_name}{downloadState === 'downloaded' ? ' · Downloaded' :
            downloadState === 'downloading' ? ' · Downloading…' : ''}</small>
        </span>
      </button>
      <div className="track-actions">
      {icon(liked ? 'Unlike video' : 'Like video', liked ? '\u2665' : '\u2661', onLike, liked)}
      <button ref={trigger} type="button" className="icon" aria-label={'More options for ' + video.title}
        title="More options" aria-haspopup="dialog" onClick={() => menu.current?.showModal()}>⋯</button>
      <dialog ref={menu} className="track-menu" aria-label={'Options for ' + video.title}
        onClose={() => trigger.current?.focus()} onClick={event => {
          if (event.target === event.currentTarget) menu.current?.close();
        }}>
        <div className="track-menu-body">
          <header><strong>{video.title}</strong><small>{video.author_name}</small></header>
          {actions.map(([label, run]) => run && <button key={label} type="button" onClick={() => {
            menu.current?.close(); run();
          }}>{label}</button>)}
          <button type="button" className="secondary" onClick={() => menu.current?.close()}>Close</button>
        </div>
      </dialog>
      </div>
    </div>
  );
}

