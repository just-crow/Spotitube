import { useRef } from 'react';
import type { Video } from '../types';
import { Cover } from './Cover';
import { Icon, type IconName } from './Icon';
import { clock } from '../lib/format';

type Props = {
  video: Video;
  index: number;
  isCurrent?: boolean;
  isPlaying?: boolean;
  liked: boolean;
  saved: boolean;
  hasPlaylists?: boolean;
  inPlaylist?: boolean;
  downloadState?: 'idle' | 'downloading' | 'downloaded';
  duration?: number;
  addedAt?: number;
  showIndex?: boolean;
  onPlay: () => void;
  onLike: () => void;
  onSave?: () => void;
  onRemoveSaved?: () => void;
  onAddToPlaylist?: () => void;
  onRemove?: () => void;
  onQueue?: () => void;
  onPlayNext?: () => void;
  onRadio?: () => void;
  onBlock?: () => void;
  onDownload?: () => void;
  onArtist?: () => void;
  onShare?: () => void;
};

type MenuItem = {
  label: string;
  icon: IconName;
  run?: () => void;
  danger?: boolean;
  disabled?: boolean;
};

export function TrackRow({
  video,
  index,
  isCurrent = false,
  isPlaying = false,
  liked,
  saved,
  hasPlaylists = true,
  inPlaylist = false,
  downloadState = 'idle',
  duration,
  addedAt,
  showIndex = true,
  onPlay,
  onLike,
  onSave,
  onRemoveSaved,
  onAddToPlaylist,
  onRemove,
  onQueue,
  onPlayNext,
  onRadio,
  onBlock,
  onDownload,
  onArtist,
  onShare,
}: Props) {
  const menu = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const groups: MenuItem[][] = [
    [
      { label: 'Play now', icon: 'play', run: onPlay },
      { label: 'Play next', icon: 'queue', run: onPlayNext },
      { label: 'Add to queue', icon: 'queue', run: onQueue },
    ],
    [
      { label: liked ? 'Remove from Liked Songs' : 'Add to Liked Songs', icon: liked ? 'heart-filled' : 'heart', run: onLike },
      { label: saved ? 'Remove from your library' : 'Save to your library', icon: saved ? 'check' : 'plus', run: saved ? onRemoveSaved : onSave },
      { label: 'Add to playlist', icon: 'plus', run: hasPlaylists ? onAddToPlaylist : undefined },
    ],
    [
      { label: 'Start radio', icon: 'radio', run: onRadio },
      {
        label: downloadState === 'downloaded' ? 'Remove download' : downloadState === 'downloading' ? 'Downloading…' : 'Download for offline',
        icon: downloadState === 'downloaded' ? 'downloaded' : 'download',
        run: downloadState === 'downloading' ? undefined : onDownload,
        disabled: downloadState === 'downloading',
      },
      { label: 'Go to artist', icon: 'user', run: onArtist },
      { label: 'Share song', icon: 'share', run: onShare },
    ],
    [
      { label: 'Remove from this playlist', icon: 'trash', run: inPlaylist ? onRemove : undefined, danger: true },
      { label: "Don't recommend this song", icon: 'close', run: onBlock, danger: true },
    ],
  ];

  return (
    <div className={'track-row' + (isCurrent ? ' is-current' : '') + (isPlaying ? ' is-playing' : '')} data-current={isCurrent || undefined}>
      <button type="button" className="row-main" onClick={onPlay} aria-label={'Play ' + video.title}>
        {showIndex && (
          <span className="row-index" aria-hidden="true">
            {isCurrent ? (
              <span className={'playing-bars' + (isPlaying ? ' is-animated' : '')}><i /><i /><i /></span>
            ) : (
              <>
                <span className="row-number">{index + 1}</span>
                <Icon name="play" size={13} className="row-play-glyph" />
              </>
            )}
          </span>
        )}
        <Cover src={video.thumbnail_url} className="row-art" rounded="sm" />
        <span className="row-copy">
          <strong>{video.title}</strong>
          <span className="row-meta">
            <span className="row-artist">{video.author_name || 'Unknown artist'}</span>
            {downloadState === 'downloaded' && <span className="row-badge"><Icon name="downloaded" size={12} /> Downloaded</span>}
            {downloadState === 'downloading' && <span className="row-badge"><Icon name="download" size={12} /> Downloading</span>}
            {addedAt && <span className="row-date">{new Date(addedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</span>}
          </span>
        </span>
      </button>
      {duration !== undefined && duration > 0 && <span className="row-duration">{clock(duration)}</span>}
      <button type="button" className={'icon-button row-like' + (liked ? ' is-liked' : '')}
        aria-label={liked ? 'Remove from Liked Songs' : 'Add to Liked Songs'} title={liked ? 'Remove from Liked Songs' : 'Add to Liked Songs'}
        aria-pressed={liked} onClick={onLike}>
        <Icon name={liked ? 'heart-filled' : 'heart'} size={19} />
      </button>
      <button ref={trigger} type="button" className="icon-button row-more" aria-label={'More options for ' + video.title}
        aria-haspopup="dialog" title="More options" onClick={() => menu.current?.showModal()}>
        <Icon name="more" size={19} />
      </button>

      <dialog ref={menu} className="track-menu sheet" aria-label={'Options for ' + video.title}
        onClose={() => trigger.current?.focus()}
        onClick={(event) => { if (event.target === event.currentTarget) menu.current?.close(); }}>
        <div className="track-menu-body">
          <span className="sheet-handle" aria-hidden="true" />
          <header className="track-menu-head">
            <Cover src={video.thumbnail_url} className="track-menu-art" rounded="sm" />
            <div>
              <strong>{video.title}</strong>
              <small>{video.author_name}</small>
            </div>
            <button type="button" className="icon-button" aria-label="Close menu" onClick={() => menu.current?.close()}>
              <Icon name="close" size={18} />
            </button>
          </header>
          {groups.map((group, groupIndex) => {
            const visible = group.filter((item) => item.run || item.disabled);
            if (!visible.length) return null;
            return (
              <div className="menu-group" key={groupIndex}>
                {visible.map((item) => (
                  <button key={item.label} type="button" disabled={item.disabled}
                    className={'menu-item' + (item.danger ? ' is-danger' : '')}
                    onClick={() => { menu.current?.close(); item.run?.(); }}>
                    <Icon name={item.icon} size={18} />
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      </dialog>
    </div>
  );
}
