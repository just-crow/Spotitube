import { Fragment, useState } from 'react';
import { MAX_UPCOMING_PER_PERSON, normalizeRoomCode } from '../lib/room-logic';
import { read, write } from '../lib/storage';
import type { Room } from '../hooks/useRoom';
import { Cover, PlaylistCover } from './Cover';
import { clock } from '../lib/format';
import { Icon } from './Icon';

const NAME_KEY = 'spotitube-room-name';

export function Together({
  room,
  playing,
  defaultName,
  onCreate,
  onJoin,
  onBrowse,
}: {
  room: Room;
  playing: boolean;
  defaultName: string;
  onCreate: (name: string) => void;
  onJoin: (code: string, name: string) => void;
  onBrowse: () => void;
}) {
  const [displayName, setDisplayName] = useState(() => read<string>(NAME_KEY, defaultName));
  const [joinCode, setJoinCode] = useState('');
  const [copied, setCopied] = useState(false);

  const saveName = () => write(NAME_KEY, displayName.trim());

  if (room.connecting) {
    return (
      <div className="view together-view">
        <div className="page-head"><h1>Listen together</h1></div>
        <section className="settings-card room-card">
          <h2>{room.status || 'Connecting…'}</h2>
          <p className="room-copy">
            {room.isHost || room.phase === 'connecting'
              ? `Room ${room.code} — opening the channel…`
              : `Looking for room ${room.code}. If the code is wrong or the host left, this fails within a few seconds.`}
          </p>
          <button type="button" className="secondary" onClick={() => room.leaveRoom()}>Cancel</button>
        </section>
      </div>
    );
  }

  if (!room.inRoom) {
    return (
      <div className="view together-view">
        <div className="page-head"><h1>Listen together</h1></div>
        <p className="room-lead">
          Create a room, share the code, and listen in perfect sync. The host controls playback —
          everyone can add songs, up to {MAX_UPCOMING_PER_PERSON} waiting per person.
        </p>

        {room.error && <p className="room-error" role="alert">{room.error}</p>}

        <section className="settings-card room-card">
          <label className="field-label">Your display name
            <input aria-label="Display name" placeholder="e.g. Mak" maxLength={24}
              value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
          </label>
        </section>

        <section className="settings-card room-card">
          <h2>Create a room</h2>
          <p className="room-copy">You will be the host: play, pause, skip and seek for everyone. The room starts empty — your current queue stays yours and is not imported; add songs to build the shared queue.</p>
          <button type="button" className="primary" onClick={() => { saveName(); onCreate(displayName); }}>
            <Icon name="people" size={18} /> Create room
          </button>
        </section>

        <section className="settings-card room-card">
          <h2>Join a room</h2>
          <label className="field-label">Room code
            <input className="room-code-input" aria-label="Room code" placeholder="ABC123" maxLength={6}
              autoCapitalize="characters" autoComplete="off" spellCheck={false}
              value={joinCode}
              onChange={(event) => setJoinCode(normalizeRoomCode(event.target.value))}
              onKeyDown={(event) => { if (event.key === 'Enter' && joinCode.length === 6) { saveName(); onJoin(joinCode, displayName); } }} />
          </label>
          <button type="button" className="secondary" disabled={joinCode.length !== 6}
            onClick={() => { saveName(); onJoin(joinCode, displayName); }}>
            Join room
          </button>
        </section>

        <ul className="room-rules">
          <li><Icon name="crown" size={16} /> The host drives play, pause, skip and seek.</li>
          <li><Icon name="queue" size={16} /> Tap any song to add it to the shared queue — {MAX_UPCOMING_PER_PERSON} waiting per person.</li>
          <li><Icon name="people" size={16} /> No account needed. If the host leaves, the next person takes over.</li>
        </ul>
      </div>
    );
  }

  const currentIndex = room.queue.findIndex((entry) => entry.key === room.currentKey);

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(`Listen together on Spotitube — room code ${room.code}`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  const totalSeconds = room.queue.reduce((sum, item) => sum + (item.video.duration || 0), 0);

  return (
    <div className="view together-view">
      <div className="page-head">
        <h1>Listen together</h1>
        <div className="page-head-actions">
          {room.isHost && (
            <button type="button" className="danger" onClick={() => room.endRoom()}>End room for everyone</button>
          )}
          <button type="button" className="secondary" onClick={() => room.leaveRoom()}>Leave room</button>
        </div>
      </div>

      <header className="collection-hero room-hero">
        <PlaylistCover tracks={room.queue.map((item) => item.video)} className="collection-art" />
        <div className="collection-copy">
          <span className="collection-type">Listen together room</span>
          <h1 className="room-code-title">{room.code}</h1>
          <p>{room.queue.length} songs{totalSeconds ? ` · ${clock(totalSeconds)}` : ''} · {room.members.length} {room.members.length === 1 ? 'person' : 'people'}</p>
          <p className="room-status-line" role="status">{room.status || 'Listening together'}</p>
          {!room.isHost && !room.personalHold && (
            <p className="room-copy">
              Following <strong>{room.hostName || 'the host'}</strong> — playback controls stay with them.
              Your volume and mute are still yours.
            </p>
          )}
        </div>
        <button type="button" className="secondary room-invite-btn" onClick={copyInvite}>
          <Icon name="share" size={16} /> {copied ? 'Copied!' : 'Copy invite'}
        </button>
      </header>

      <section>
        <div className="room-members" aria-label="People in this room">
          {room.members.map((member) => (
            <span className={'member-chip' + (member.isHost ? ' is-host' : '')} key={member.id}>
              <span className="member-avatar" aria-hidden="true">{(member.name || '?').slice(0, 1).toUpperCase()}</span>
              {member.name}
              {member.isHost && <Icon name="crown" size={14} />}
              {member.id === room.myId && <small>you</small>}
            </span>
          ))}
        </div>

        <div className="room-slots" aria-label={`You have ${room.myUpcoming} of ${MAX_UPCOMING_PER_PERSON} songs waiting`}>
          <span className="room-slot-dots" aria-hidden="true">
            {Array.from({ length: MAX_UPCOMING_PER_PERSON }, (_, index) => (
              <i key={index} className={index < room.myUpcoming ? 'filled' : ''} />
            ))}
          </span>
          <span>You have {room.myUpcoming}/{MAX_UPCOMING_PER_PERSON} songs waiting</span>
        </div>

      </section>

      <section className="room-queue-head">
        <h2>Shared queue</h2>
        <span className="page-count">{room.queue.length} tracks</span>
        <button type="button" className="primary" onClick={onBrowse}>
          <Icon name="plus" size={16} /> Add songs
        </button>
      </section>

      {room.queue.length ? (
        <div className="room-queue">
          {room.queue.map((item, index) => {
            const isCurrent = item.key === room.currentKey;
            const isPlayed = currentIndex > 0 && index < currentIndex;
            const canRemove = index > currentIndex && (item.byId === room.myId || room.isHost);
            return (
              <Fragment key={item.key}>
                {index === 0 && currentIndex > 0 && <h2 className="queue-section-title">Played</h2>}
                {index === currentIndex && currentIndex >= 0 && <h2 className="queue-section-title">Now playing</h2>}
                {index === currentIndex + 1 && <h2 className="queue-section-title">Up next</h2>}
                <div className={'room-row' + (isCurrent ? ' is-current' : '') + (isPlayed ? ' is-played' : '')}>
                  <span className="room-row-index" aria-hidden="true">{isCurrent
                    ? <span className={'playing-bars' + (playing ? ' is-animated' : '')}><i /><i /><i /></span>
                    : index + 1}</span>
                  <Cover src={item.video.thumbnail_url} className="room-row-art" rounded="sm" />
                  <span className="row-copy">
                    <strong>{item.video.title}</strong>
                    <small>{item.video.author_name} · added by {item.byName}</small>
                  </span>
                  {item.video.duration ? <span className="row-duration">{clock(item.video.duration)}</span> : null}
                  {canRemove && (
                    <button type="button" className="icon-button" aria-label={`Remove ${item.video.title} from the room queue`}
                      onClick={() => room.removeSong(item.key)}>
                      <Icon name="close" size={16} />
                    </button>
                  )}
                </div>
              </Fragment>
            );
          })}
        </div>
      ) : (
        <div className="empty-state">
          <span className="empty-icon"><Icon name="queue" size={24} /></span>
          <h2>No songs yet</h2>
          <p>Search for something you love — tapping a song adds it to the shared queue.</p>
          <button type="button" className="primary" onClick={onBrowse}>Find songs</button>
        </div>
      )}
    </div>
  );
}
