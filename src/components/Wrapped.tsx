import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Playlist } from '../types';
import { Aurora, Contour, Grain } from './WrappedArt';
import { Icon } from './Icon';
import {
  deriveYear,
  monthName,
  weekdayName,
  wrappedYears,
  type WrappedArtist,
  type WrappedData,
  type WrappedTrack,
} from '../lib/wrapped';
import { renderShareCard, shareCard, type ShareCardArt } from '../lib/wrapped-share';
import { isNative } from '../lib/platform';

type Props = {
  open: boolean;
  year: number;
  playlists: Playlist[];
  playing?: boolean;
  onClose: () => void;
  onYearChange: (year: number) => void;
  onPlay: (track: { id: string; title: string; artist: string; thumb: string }) => void;
  onSoundtrack: (track: { id: string; title: string; artist: string; thumb: string } | null) => void;
  onSaveTop: (tracks: WrappedTrack[]) => void;
  notify: (message: string) => void;
};

const HUE = [232, 212, 188, 158, 128, 96, 42, 14, 330, 292, 262, 226, 200, 168];

const compact = (value: number): string => {
  if (value >= 1_000_000) return (value / 1_000_000).toFixed(1).replace('.0', '') + 'M';
  if (value >= 10_000) return Math.round(value / 1000) + 'K';
  if (value >= 1000) return (value / 1000).toFixed(1).replace('.0', '') + 'K';
  return Math.round(value).toLocaleString();
};

const reduce = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Animated counter that restarts whenever its slide becomes active. */
function CountUp({ value, active, format = compact, duration = 1500 }: { value: number; active: boolean; format?: (n: number) => string; duration?: number }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (!active) {
      setShown(0);
      return;
    }
    if (reduce()) {
      setShown(value);
      return;
    }
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      setShown(value * eased);
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [active, value, duration]);
  return <>{format(shown)}</>;
}

function Art({ src, className = '', rounded = 'lg' }: { src?: string; className?: string; rounded?: 'lg' | 'circle' | 'sm' }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return (
    <span className={`wrap-art wrap-art-${rounded} ${className}`}>
      {src && !failed ? (
        <img src={src} alt="" loading="lazy" decoding="async"
          onLoad={(event) => { if (event.currentTarget.naturalWidth < 200) setFailed(true); }}
          onError={() => setFailed(true)} />
      ) : (
        <span className="wrap-art-fallback"><Icon name="music" size={26} /></span>
      )}
    </span>
  );
}

/** Letter-by-letter reveal that still wraps at word boundaries. */
function Kinetic({ text, className = '' }: { text: string; className?: string }) {
  let index = 0;
  const parts = text.split(/(\s+)/);
  return (
    <span className={'kinetic ' + className} aria-label={text} role="text">
      {parts.map((part, partIndex) => {
        if (/^\s+$/.test(part)) {
          return <span key={partIndex} className="kinetic-space" aria-hidden="true" style={{ ['--i' as string]: index++ }}>&nbsp;</span>;
        }
        return (
          <span key={partIndex} className="kinetic-word" aria-hidden="true">
            {Array.from(part).map((char, charIndex) => (
              <span key={charIndex} style={{ ['--i' as string]: index++ }}>{char}</span>
            ))}
          </span>
        );
      })}
    </span>
  );
}

function Stack({ data, active, onPlay }: { data: WrappedData; active: boolean; onPlay: (track: WrappedTrack) => void }) {
  const [index, setIndex] = useState(0);
  const [dir, setDir] = useState(1);
  const drag = useRef({ x: 0, y: 0, active: false });
  useEffect(() => {
    if (active) {
      setIndex(0);
      setDir(1);
    }
  }, [active]);
  const artists = data.artists;
  const cards = artists.slice(0, 5);
  const total = Math.max(1, artists[0]?.seconds || 1);
  const move = (next: number) => {
    if (next < 0 || next >= cards.length) return;
    setDir(next > index ? 1 : -1);
    setIndex(next);
  };
  const playArtist = (artist: WrappedArtist) => {
    const track = data.tracks.find((row) => row.artist === artist.name);
    if (track) onPlay(track);
  };
  return (
    <div className="wrap-stack-area">
      <div className="wrap-stack" onPointerDown={(event) => { drag.current = { x: event.clientX, y: event.clientY, active: true }; }}
        onPointerUp={(event) => {
          if (!drag.current.active) return;
          const dx = event.clientX - drag.current.x;
          const dy = event.clientY - drag.current.y;
          drag.current.active = false;
          if (Math.abs(dx) > 46 && Math.abs(dx) > Math.abs(dy)) move(index + (dx < 0 ? 1 : -1));
        }}>
      {cards.map((artist, position) => {
        const offset = position - index;
        const state = offset === 0 ? 'is-current' : offset < 0 ? 'is-past' : 'is-next';
        return (
          <button
            type="button"
            key={artist.name}
            className={`wrap-card ${state}`}
            style={{
              ['--offset' as string]: offset,
              ['--depth' as string]: Math.min(3, Math.abs(offset)),
              ['--dir' as string]: dir,
              zIndex: cards.length - Math.abs(offset),
            }}
            onClick={() => (offset === 0 ? playArtist(artist) : move(position))}
          >
            <span className="wrap-card-rank">#{position + 1}</span>
            <Art src={artist.thumb} rounded="circle" className="wrap-card-art" />
            <strong>{artist.name}</strong>
            <span className="wrap-card-stats">
              <span><b>{Math.round(artist.seconds / 60).toLocaleString()}</b> min</span>
              <span><b>{artist.plays}</b> plays</span>
            </span>
            <span className="wrap-card-months" aria-hidden="true">
              {artist.months.map((value, month) => (
                <i key={month} style={{ ['--i' as string]: month, ['--h' as string]: `${Math.max(5, (value / Math.max(1, Math.max(...artist.months))) * 100)}%` }} />
              ))}
            </span>
            <span className="wrap-card-power">Listening power <b>{Math.max(1, Math.min(1000, Math.round((artist.seconds / total) * 1000)))}</b></span>
          </button>
        );
      })}
      </div>
      <div className="wrap-stack-dots" aria-hidden="true">
        {cards.map((artist, position) => (
          <i key={artist.name} className={position === index ? 'on' : ''} />
        ))}
      </div>
      <div className="wrap-stack-hint">{index === 0 ? 'Tap the card to play your top artist' : 'Swipe or tap a card for the next artist'}</div>
    </div>
  );
}

export function Wrapped({ open, year, playlists, playing = false, onClose, onYearChange, onPlay, onSoundtrack, onSaveTop, notify }: Props) {
  const [step, setStep] = useState(0);
  const [closing, setClosing] = useState(false);
  const [chapters, setChapters] = useState(false);
  const [soundOn, setSoundOn] = useState(true);
  const [receipt, setReceipt] = useState<{ title: string; subtitle: string; months: number[]; accent: string } | null>(null);
  const [preview, setPreview] = useState<{ url: string; filename: string; title: string; blob: Blob } | null>(null);
  const [busy, setBusy] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const data = useMemo(() => deriveYear(year, playlists), [year, playlists, open]);
  const years = useMemo(() => wrappedYears(), [open]);
  const past = useMemo(
    () => years.filter((value) => value !== year).map((value) => ({ year: value, data: deriveYear(value, []) })),
    [years, year, open],
  );

  const slides = useMemo(() => {
    const list: { key: string; label: string; node: React.ReactNode; card: ShareCardArt }[] = [];
    const top = data.tracks[0];
    const topArtist = data.artists[0];
    const topPlaylist = data.playlists[0];

    if (!data.hasData) {
      list.push({
        key: 'empty',
        label: 'Getting started',
        card: { eyebrow: 'Getting started', title: `Your ${year} Wrapped`, body: 'Play a few songs and come back.', hue: HUE[0] },
        node: (
          <div className="wrap-slide wrap-empty-slide">
            <div className="wrap-orb" aria-hidden="true"><Contour /><span className="wrap-orb-core" /></div>
            <span className="wrap-eyebrow" style={{ ['--i' as string]: 0 }}>Not enough listening yet</span>
            <h1 className="wrap-hero-year" style={{ ['--i' as string]: 1 }}>{year}</h1>
            <p className="wrap-line" style={{ ['--i' as string]: 2 }}>
              Wrapped starts counting the moment you press play. Give it a few songs — the story writes itself.
            </p>
          </div>
        ),
      });
      return list;
    }

    list.push({
      key: 'intro',
      label: 'Intro',
      card: { eyebrow: 'Intro', title: `Your ${year} Wrapped`, body: 'Your year, in sound.', hue: HUE[0] },
      node: (
        <div className="wrap-slide wrap-intro">
          <div className="wrap-orb" aria-hidden="true"><Contour /><span className="wrap-orb-core" /></div>
          <div className="wrap-notes" aria-hidden="true">
            <Icon name="music" size={16} /><Icon name="music" size={22} /><Icon name="music" size={13} />
          </div>
          <span className="wrap-eyebrow" style={{ ['--i' as string]: 0 }}>Spotitube presents</span>
          <h1 className="wrap-hero-year" style={{ ['--i' as string]: 1 }}>{year}</h1>
          <h2 className="wrap-hero-title" style={{ ['--i' as string]: 2 }}>Wrapped</h2>
          <p className="wrap-hero-sub" style={{ ['--i' as string]: 3 }}>Every song you couldn’t let go of. Let’s rewind.</p>
        </div>
      ),
    });

    list.push({
      key: 'minutes',
      label: 'Minutes',
      card: { eyebrow: 'Minutes listened', title: 'You listened for', stat: compact(data.minutes), statLabel: 'minutes', body: `That’s ${data.days.toFixed(1)} days of sound.`, hue: HUE[1], accent: '#c9a7ff' },
      node: (
        <div className="wrap-slide wrap-stat-slide">
          <span className="wrap-eyebrow" style={{ ['--i' as string]: 0 }}>You listened for</span>
          <strong className="wrap-giant" style={{ ['--i' as string]: 1 }}>
            <CountUp value={data.minutes} active />
          </strong>
          <span className="wrap-stat-label" style={{ ['--i' as string]: 2 }}>minutes</span>
          <p className="wrap-line" style={{ ['--i' as string]: 3 }}>
            {data.minutes >= 1440 ? (
              <>That’s <b>{data.days.toFixed(1)} days</b> of sound. Non-stop, that’s about{' '}
                <b>{Math.round(data.minutes / 1440)} full {Math.round(data.minutes / 1440) === 1 ? 'day' : 'days'}</b>{' '}
                with your headphones on.</>
            ) : data.minutes >= 60 ? (
              <>That’s <b>{Math.floor(data.minutes / 60)} hours</b> and <b>{Math.round(data.minutes % 60)} minutes</b>{' '}
                — every one of them on purpose.</>
            ) : (
              <>That’s <b>{Math.round(data.minutes)} minutes</b> — every one of them on purpose.</>
            )}
          </p>
        </div>
      ),
    });

    list.push({
      key: 'plays',
      label: 'Plays',
      card: { eyebrow: 'The numbers', title: `${compact(data.plays)} plays`, body: `${data.trackCount.toLocaleString()} songs · ${data.artistCount.toLocaleString()} artists`, hue: HUE[2], accent: '#b8ff5c' },
      node: (
        <div className="wrap-slide wrap-stat-slide">
          <span className="wrap-eyebrow" style={{ ['--i' as string]: 0 }}>The shape of your year</span>
          <div className="wrap-triptych">
            {[
              { value: data.plays, label: 'plays' },
              { value: data.trackCount, label: 'songs' },
              { value: data.artistCount, label: 'artists' },
            ].map((item, index) => (
              <div key={item.label} className="wrap-triptych-cell" style={{ ['--i' as string]: index + 1 }}>
                <strong><CountUp value={item.value} active /></strong>
                <span>{item.label}</span>
              </div>
            ))}
          </div>
          <p className="wrap-line" style={{ ['--i' as string]: 4 }}>
            That’s <b>{data.plays.toLocaleString()}</b> plays across <b>{data.trackCount.toLocaleString()}</b> songs —
            about <b>{Math.max(1, Math.round(data.plays / Math.max(1, data.trackCount)))}</b> plays per song.
          </p>
        </div>
      ),
    });

    if (data.first) {
      list.push({
        key: 'first',
        label: 'Intro track',
        card: { eyebrow: 'The first song', title: data.first.title, body: `${data.first.artist} · ${new Date(data.first.at).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}`, art: [data.first.thumb], hue: HUE[3], accent: '#8fd3ff' },
        node: (
          <div className="wrap-slide wrap-track-slide">
            <span className="wrap-eyebrow" style={{ ['--i' as string]: 0 }}>Let’s start at the very beginning</span>
            <div className="wrap-art-shell" style={{ ['--i' as string]: 1 }}>
              <Art src={data.first.thumb} />
              <span className="wrap-art-glow" />
            </div>
            <Kinetic text={data.first.title} className="wrap-track-name" />
            <span className="wrap-track-by" style={{ ['--i' as string]: 3 }}>{data.first.artist}</span>
            <span className="wrap-stamp" style={{ ['--i' as string]: 4 }}>
              {new Date(data.first.at).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })} ·{' '}
              {new Date(data.first.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
            </span>
          </div>
        ),
      });
    }

    if (top) {
      list.push({
        key: 'topsong',
        label: 'Top song',
        card: { eyebrow: 'Your top song', title: top.title, stat: compact(top.plays), statLabel: 'plays', body: top.artist, art: [top.thumb], hue: HUE[4], accent: '#ffd166' },
        node: (
          <div className="wrap-slide wrap-track-slide">
            <span className="wrap-eyebrow" style={{ ['--i' as string]: 0 }}>But one song rose above them all</span>
            <div className="wrap-art-shell" style={{ ['--i' as string]: 1 }}>
              <Art src={top.thumb} />
              <span className="wrap-art-glow" />
            </div>
            <Kinetic text={top.title} className="wrap-track-name" />
            <span className="wrap-track-by" style={{ ['--i' as string]: 3 }}>{top.artist}</span>
            <span className="wrap-stamp" style={{ ['--i' as string]: 4 }}>
              {top.plays.toLocaleString()} plays · {Math.round(top.seconds / 60).toLocaleString()} minutes together
            </span>
            <button type="button" className="wrap-mini-link" style={{ ['--i' as string]: 5 }}
              onClick={() => setReceipt({ title: top.title, subtitle: top.artist, months: top.months, accent: '#ffd166' })}>
              <Icon name="info" size={16} /> Listening receipt
            </button>
          </div>
        ),
      });
    }

    if (data.tracks.length > 1) {
      list.push({
        key: 'topsongs',
        label: 'Top 5 songs',
        card: { eyebrow: 'Top 5 songs', title: 'The songs you kept coming back to', art: data.tracks.slice(0, 4).map((t) => t.thumb), hue: HUE[5], accent: '#ff8f6b' },
        node: (
          <div className="wrap-slide wrap-list-slide">
            <span className="wrap-eyebrow" style={{ ['--i' as string]: 0 }}>Top 5 songs</span>
            <h2 className="wrap-heading" style={{ ['--i' as string]: 1 }}>On repeat</h2>
            <ol className="wrap-rank-list">
              {data.tracks.slice(0, 5).map((track, index) => (
                <li key={track.id} style={{ ['--i' as string]: index + 2 }}>
                  <button type="button" className="wrap-rank-row" onClick={() => onPlay(track)}>
                    <span className="wrap-rank-num">{index + 1}</span>
                    <Art src={track.thumb} rounded="sm" />
                    <span className="wrap-rank-copy">
                      <strong>{track.title}</strong>
                      <small>{track.artist}</small>
                    </span>
                    <span className="wrap-rank-meta">{track.plays}</span>
                    <i className="wrap-rank-bar" style={{ ['--fill' as string]: `${Math.round((track.plays / Math.max(1, data.tracks[0].plays)) * 100)}%` }} />
                  </button>
                </li>
              ))}
            </ol>
            <p className="wrap-note" style={{ ['--i' as string]: 8 }}>Tap a song to play it</p>
          </div>
        ),
      });
    }

    if (topArtist) {
      list.push({
        key: 'topartist',
        label: 'Top artist',
        card: { eyebrow: 'Your top artist', title: topArtist.name, stat: compact(Math.round(topArtist.seconds / 60)), statLabel: 'minutes together', body: `${topArtist.plays} plays · ${topArtist.tracks} songs`, art: [topArtist.thumb ?? ''], hue: HUE[6], accent: '#ff5c8a' },
        node: (
          <div className="wrap-slide wrap-artist-slide">
            <span className="wrap-eyebrow" style={{ ['--i' as string]: 0 }}>Your top artist</span>
            <div className="wrap-portrait" style={{ ['--i' as string]: 1 }}>
              <Art src={topArtist.thumb} rounded="circle" />
              <Contour className="wrap-portrait-rings" />
            </div>
            <Kinetic text={topArtist.name} className="wrap-artist-name" />
            <p className="wrap-line" style={{ ['--i' as string]: 3 }}>
              <b>{Math.round(topArtist.seconds / 60).toLocaleString()}</b> minutes together across <b>{topArtist.plays}</b> plays and <b>{topArtist.tracks}</b> songs.
            </p>
            <span className="wrap-stamp" style={{ ['--i' as string]: 4 }}>
              First played {new Date(topArtist.first).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}
            </span>
            <button type="button" className="wrap-mini-link" style={{ ['--i' as string]: 5 }}
              onClick={() => setReceipt({ title: topArtist.name, subtitle: `${topArtist.plays} plays · ${topArtist.tracks} songs`, months: topArtist.months, accent: '#ff5c8a' })}>
              <Icon name="info" size={16} /> Listening receipt
            </button>
          </div>
        ),
      });
    }

    if (data.artists.length > 1) {
      list.push({
        key: 'topartists',
        label: 'Top 5 artists',
        card: { eyebrow: 'Top 5 artists', title: 'Your trading cards', body: `You listened to ${data.artistCount.toLocaleString()} artists this year.`, art: data.artists.slice(0, 4).map((a) => a.thumb || ''), hue: HUE[7], accent: '#c9a7ff' },
        node: (
          <div className="wrap-slide wrap-stack-slide">
            <span className="wrap-eyebrow" style={{ ['--i' as string]: 0 }}>You listened to {data.artistCount.toLocaleString()} artists</span>
            <h2 className="wrap-heading" style={{ ['--i' as string]: 1 }}>Top 5 artists</h2>
            <Stack data={data} active onPlay={(track) => onPlay(track)} />
          </div>
        ),
      });
    }

    if (topPlaylist) {
      list.push({
        key: 'playlist',
        label: 'Top playlist',
        card: { eyebrow: 'Top playlist', title: topPlaylist.name, stat: compact(topPlaylist.plays), statLabel: 'plays', body: `${topPlaylist.tracks} tracks in rotation`, art: topPlaylist.art, hue: HUE[8], accent: '#7ef0c4' },
        node: (
          <div className="wrap-slide wrap-playlist-slide">
            <span className="wrap-eyebrow" style={{ ['--i' as string]: 0 }}>Speaking of playlists, this one had you</span>
            <div className="wrap-mosaic" style={{ ['--i' as string]: 1 }}>
              {(topPlaylist.art.length ? topPlaylist.art : ['', '', '', '']).slice(0, 4).map((src, index) => (
                <Art key={index} src={src} rounded="sm" />
              ))}
            </div>
            <Kinetic text={topPlaylist.name} className="wrap-playlist-name" />
            <p className="wrap-line" style={{ ['--i' as string]: 3 }}>
              <b>{topPlaylist.plays.toLocaleString()}</b> plays across <b>{topPlaylist.tracks}</b> tracks.
            </p>
            <span className="wrap-stamp" style={{ ['--i' as string]: 4 }}>Your most-played playlist of {year}</span>
          </div>
        ),
      });
    }

    list.push({
      key: 'status',
      label: 'Sound status',
      card: { eyebrow: 'Sound status', title: data.status.name, body: data.status.body, hue: HUE[9], accent: data.status.accent },
      node: (
        <div className="wrap-slide wrap-status-slide" style={{ ['--accent' as string]: data.status.accent, ['--ink' as string]: data.status.ink }}>
          <span className="wrap-eyebrow" style={{ ['--i' as string]: 0 }}>Time to define the relationship</span>
          <span className="wrap-charm" style={{ ['--i' as string]: 1 }} aria-hidden="true">
            <span /><span /><span />
          </span>
          <Kinetic text={data.status.name} className="wrap-status-name" />
          <span className="wrap-status-tag" style={{ ['--i' as string]: 3 }}>{data.status.tagline}</span>
          <p className="wrap-line" style={{ ['--i' as string]: 4 }}>{data.status.body}</p>
          <div className="wrap-status-meter" style={{ ['--i' as string]: 5 }}>
            <span>Loyalty <b>{Math.round(data.repeatRate * 100)}%</b></span>
            <span>Discovery <b>{Math.round(data.discoveryRate * 100)}%</b></span>
            <span>Devotion <b>{Math.round(data.topShare * 100)}%</b></span>
          </div>
        </div>
      ),
    });

    list.push({
      key: 'place',
      label: 'Listening place',
      card: { eyebrow: 'Listening place', title: data.place.name, body: data.place.body, hue: HUE[10], accent: '#8fd3ff' },
      node: (
        <div className="wrap-slide wrap-place-slide">
          <span className="wrap-eyebrow" style={{ ['--i' as string]: 0 }}>If your year had an address</span>
          <div className="wrap-place-window" style={{ ['--i' as string]: 1, background: data.place.gradient }}>
            <span className="wrap-place-orb" />
            <span className="wrap-place-horizon" />
            <span className="wrap-place-floor" />
          </div>
          <Kinetic text={data.place.name} className="wrap-place-name" />
          <p className="wrap-line" style={{ ['--i' as string]: 3 }}>{data.place.body}</p>
        </div>
      ),
    });

    list.push({
      key: 'rhythm',
      label: 'Year in rhythm',
      card: { eyebrow: 'Your year in rhythm', title: data.biggestMonth ? `${monthName(data.biggestMonth.index)} was the loudest` : 'Your year in rhythm', body: `${data.streak}-day listening streak`, hue: HUE[11], accent: '#b8ff5c' },
      node: (
        <div className="wrap-slide wrap-rhythm-slide">
          <span className="wrap-eyebrow" style={{ ['--i' as string]: 0 }}>Your year in rhythm</span>
          <div className="wrap-bars">
            {data.months.map((value, index) => (
              <div key={index} className={'wrap-bar' + (data.biggestMonth?.index === index ? ' is-peak' : '')}
                style={{ ['--i' as string]: index, ['--h' as string]: `${Math.max(4, (value / Math.max(1, Math.max(...data.months))) * 100)}%` }}>
                <i />
                <span>{monthName(index).slice(0, 1)}</span>
              </div>
            ))}
          </div>
          <p className="wrap-line" style={{ ['--i' as string]: 13 }}>
            {data.biggestMonth ? <><b>{monthName(data.biggestMonth.index)}</b> was your loudest month with <b>{Math.round(data.biggestMonth.seconds / 60).toLocaleString()} minutes</b>. </> : null}
            {data.streak > 1 ? <>And you listened <b>{data.streak} days in a row</b>.</> : null}
          </p>
          <Heatmap data={data} />
        </div>
      ),
    });

    list.push({
      key: 'book',
      label: 'Year as a book',
      card: { eyebrow: 'Your year as a book', title: data.book.title, body: data.book.subtitle, hue: HUE[12], accent: '#ffd166' },
      node: (
        <div className="wrap-slide wrap-book-slide">
          <span className="wrap-eyebrow" style={{ ['--i' as string]: 0 }}>Your year as a book</span>
          <div className="wrap-book" style={{ ['--i' as string]: 1 }}>
            <span className="wrap-book-spine" />
            <div className="wrap-book-face">
              <span className="wrap-book-mark">Spotitube Press</span>
              <strong>{data.book.title}</strong>
              <span className="wrap-book-by">{year} · a listening memoir</span>
            </div>
          </div>
          <p className="wrap-line" style={{ ['--i' as string]: 2 }}>{data.book.subtitle}</p>
        </div>
      ),
    });

    if (past.length) {
      list.push({
        key: 'time',
        label: 'Time machine',
        card: { eyebrow: 'Time machine', title: 'Your listening, year by year', hue: HUE[13], accent: '#c9a7ff' },
        node: (
          <div className="wrap-slide wrap-time-slide">
            <span className="wrap-eyebrow" style={{ ['--i' as string]: 0 }}>Oh, and one more thing</span>
            <h2 className="wrap-heading" style={{ ['--i' as string]: 1 }}>Time machine</h2>
            <p className="wrap-line" style={{ ['--i' as string]: 2 }}>Take a trip through your past years and see how your taste moved.</p>
            <div className="wrap-years">
              {[{ year, data }, ...past].slice(0, 4).map((row, index) => (
                <button type="button" key={row.year} className={'wrap-year-card' + (row.year === year ? ' is-current' : '')}
                  style={{ ['--i' as string]: index + 3 }} onClick={() => onYearChange(row.year)}>
                  <strong>{row.year}</strong>
                  <small>{compact(Math.round(row.data.minutes))} min</small>
                  <span>{row.data.tracks[0]?.title ?? 'No data yet'}</span>
                  <em>{row.data.tracks[0]?.artist ?? ''}</em>
                </button>
              ))}
            </div>
          </div>
        ),
      });
    }

    list.push({
      key: 'summary',
      label: 'Summary',
      card: {
        eyebrow: `${year} in short`,
        title: topArtist ? topArtist.name : data.book.title,
        stat: compact(data.minutes),
        statLabel: 'minutes',
        body: top ? `Top song: ${top.title}` : data.book.subtitle,
        art: data.tracks.slice(0, 4).map((t) => t.thumb),
        hue: HUE[0],
        accent: '#c9a7ff',
      },
      node: (
        <div className="wrap-slide wrap-summary-slide">
          <span className="wrap-eyebrow" style={{ ['--i' as string]: 0 }}>Your {year} in short</span>
          <div className="wrap-summary-card" style={{ ['--i' as string]: 1 }}>
            <div className="wrap-summary-art">{data.tracks.slice(0, 4).map((track) => <Art key={track.id} src={track.thumb} />)}</div>
            <div className="wrap-summary-grid">
              <div><small>Minutes</small><strong>{compact(data.minutes)}</strong></div>
              <div><small>Plays</small><strong>{compact(data.plays)}</strong></div>
              <div><small>Songs</small><strong>{compact(data.trackCount)}</strong></div>
              <div><small>Artists</small><strong>{compact(data.artistCount)}</strong></div>
            </div>
            <div className="wrap-summary-lists">
              <div>
                <small>Top artists</small>
                {data.artists.slice(0, 5).map((artist) => <span key={artist.name}>{artist.name}</span>)}
              </div>
              <div>
                <small>Top songs</small>
                {data.tracks.slice(0, 5).map((track) => <span key={track.id}>{track.title}</span>)}
              </div>
            </div>
            <span className="wrap-summary-status">Sound status · <b>{data.status.name}</b></span>
          </div>
          <div className="wrap-summary-actions" style={{ ['--i' as string]: 2 }}>
            <button type="button" className="wrap-action" onClick={() => onSaveTop(data.tracks.slice(0, 50))}>
              <Icon name="plus" size={18} /> Save top songs
            </button>
            {top && (
              <button type="button" className="wrap-action" onClick={() => onPlay(top)}>
                <Icon name="play" size={18} /> Play your #1
              </button>
            )}
          </div>
        </div>
      ),
    });

    return list;
  }, [data, year, past, onPlay, onSaveTop]);

  const total = slides.length;
  const slide = slides[Math.min(step, total - 1)];

  const go = useCallback((next: number) => {
    setStep((current) => {
      const target = Math.max(0, Math.min(total - 1, next));
      if (target === current) return current;
      return target;
    });
  }, [total]);

  // Every story carries a song, exactly like the real deck: the intro track
  // opens, the top-song and top-artist stories bring their own, and the
  // summary returns to your number one.
  const soundtrackFor = useCallback((key?: string) => {
    if (!data.hasData) return null;
    switch (key) {
      case 'first':
        return data.first ? { id: data.first.id, title: data.first.title, artist: data.first.artist, thumb: data.first.thumb } : null;
      case 'topsong':
      case 'topsongs':
      case 'summary':
        return data.tracks[0] ?? null;
      case 'topartist':
      case 'topartists': {
        const artist = data.artists[0];
        return artist ? data.tracks.find((track) => track.artist === artist.name) ?? null : null;
      }
      case 'playlist': {
        const playlist = data.playlists[0];
        return playlist ? data.tracks.find((track) => playlist.ids.includes(track.id)) ?? null : null;
      }
      default:
        return null;
    }
  }, [data]);

  const soundtrackRef = useRef(onSoundtrack);
  soundtrackRef.current = onSoundtrack;

  useEffect(() => {
    if (!open || !soundOn) return;
    const track = soundtrackFor(slides[step]?.key);
    if (track) soundtrackRef.current(track);
  }, [open, step, soundOn, soundtrackFor, slides]);

  function toggleSound() {
    setSoundOn((current) => {
      if (current) soundtrackRef.current(null);
      return !current;
    });
  }

  useEffect(() => {
    if (!open) return;
    setStep(0);
    setClosing(false);
    restore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const timer = setTimeout(() => {
      stage.current?.querySelector<HTMLElement>('.wrap-close')?.focus({ preventScroll: true });
    }, 40);
    return () => {
      document.body.style.overflow = previous;
      clearTimeout(timer);
    };
  }, [open]);

  useEffect(() => () => clearTimeout(closeTimer.current), []);

  // Release the preview blob URL whenever the sheet changes or the deck unmounts.
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  const close = useCallback(() => {
    clearTimeout(closeTimer.current);
    setClosing(true);
    closeTimer.current = setTimeout(() => {
      setClosing(false);
      onClose();
      restore.current?.focus({ preventScroll: true });
    }, reduce() ? 0 : 320);
  }, [onClose]);



  const share = useCallback(async () => {
    if (!slide) return;
    notify('Rendering your card…');
    try {
      const blob = await renderShareCard(slide.card, year);
      if (!blob) {
        notify('Could not render the card');
        return;
      }
      setPreview({
        url: URL.createObjectURL(blob),
        filename: `spotitube-wrapped-${year}-${slide.key}.png`,
        title: `My ${year} Wrapped`,
        blob,
      });
    } finally {
      setBusy(false);
    }
  }, [slide, year, notify]);

  const closePreview = useCallback(() => {
    setPreview((current) => {
      if (current) URL.revokeObjectURL(current.url);
      return null;
    });
  }, []);

  const savePreview = useCallback(() => {
    if (!preview) return;
    const link = document.createElement('a');
    link.href = preview.url;
    link.download = preview.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    notify(isNative ? 'Saved — check your downloads' : 'Card saved');
  }, [preview, notify]);

  const sendPreview = useCallback(async () => {
    if (!preview) return;
    const outcome = await shareCard(preview.blob, preview.filename, preview.title);
    notify(outcome === 'shared' ? 'Shared' : outcome === 'downloaded' ? 'Card saved' : 'Long-press the image to save it');
    if (outcome !== 'unavailable') closePreview();
  }, [preview, notify, closePreview]);

  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      if (preview) {
        if (event.key === 'Escape') closePreview();
        return;
      }
      if (receipt) {
        if (event.key === 'Escape') setReceipt(null);
        return;
      }
      if (chapters) {
        if (event.key === 'Escape') setChapters(false);
        return;
      }
      if (event.key === 'Escape') close();
      else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') go(step + 1);
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') go(step - 1);
      else if (event.key === 'Home') go(0);
      else if (event.key === 'End') go(total - 1);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open, step, total, go, close, receipt, chapters, preview, closePreview]);

  useEffect(() => {
    if (!busy) return;
    void share();
    // share() clears busy when it finishes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  if (!open && !closing) return null;

  return createPortal(
    <section
      className={'wrapped' + (closing ? ' is-closing' : '') + (soundOn && playing ? ' is-playing' : '')}
      role="dialog"
      aria-modal="true"
      aria-label={`Spotitube ${year} Wrapped`}
      style={{ ['--slide-hue' as string]: slide?.card.hue ?? HUE[0] }}
    >
      <Aurora hue={slide?.card.hue ?? HUE[0]} intensity={0.85} saturation={0.88} pulse={soundOn && playing} />
      <div className="wrap-scrim" aria-hidden="true" />
      <Grain />

      <header className="wrap-top">
        <button type="button" className="wrap-round wrap-close" aria-label="Close Wrapped" onClick={close}>
          <Icon name="chevron-down" size={22} />
        </button>
        <div className="wrap-top-mid">
          <button type="button" className="wrap-tag" onClick={() => setChapters(true)} aria-label="Jump to a story">
            <span className="wrap-tag-ring"><Contour /></span>
            <b>{year}</b>
          </button>
          <button type="button" className={'wrap-round wrap-sound' + (soundOn && playing ? ' is-live' : '')}
            aria-label={soundOn ? 'Mute Wrapped music' : 'Unmute Wrapped music'}
            aria-pressed={soundOn} onClick={toggleSound}>
            <Icon name={soundOn ? 'volume' : 'mute'} size={17} />
          </button>
        </div>
        <button type="button" className="wrap-round" aria-label="Story menu" onClick={() => setChapters(true)}>
          <Icon name="list" size={20} />
        </button>
      </header>

      <div className="wrap-stage" ref={stage}
        onPointerDown={(event) => {
          const target = event.target as HTMLElement;
          if (target.closest('button, a, input, .wrap-stack, .wrap-receipt')) return;
          (event.currentTarget as HTMLElement).dataset.startX = String(event.clientX);
          (event.currentTarget as HTMLElement).dataset.startY = String(event.clientY);
        }}
        onPointerUp={(event) => {
          const target = event.target as HTMLElement;
          if (target.closest('button, a, input, .wrap-stack, .wrap-receipt')) return;
          const startX = Number((event.currentTarget as HTMLElement).dataset.startX || event.clientX);
          const startY = Number((event.currentTarget as HTMLElement).dataset.startY || event.clientY);
          const dx = event.clientX - startX;
          const dy = event.clientY - startY;
          if (Math.abs(dx) > 54 && Math.abs(dx) > Math.abs(dy) * 1.2) {
            go(step + (dx < 0 ? 1 : -1));
          } else if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
            // Tap the right side to advance, the left side to go back.
            go(step + (event.clientX > window.innerWidth * 0.5 ? 1 : -1));
          }
        }}>
        {slides.map((item, index) => (
          <article
            key={item.key}
            className={'wrap-page' + (index === step ? ' is-active' : index < step ? ' is-past' : ' is-future')}
            aria-hidden={index !== step}
            inert={index !== step ? true : undefined}
          >
            <div className="wrap-page-inner">{item.node}</div>
          </article>
        ))}
      </div>

      <div className="wrap-tap" aria-hidden="true" onClick={() => go(step - 1)} />
      <div className="wrap-tap wrap-tap-next" aria-hidden="true" onClick={() => go(step + 1)} />

      <footer className="wrap-dock">
        <button type="button" className="wrap-next" aria-label="Next story" onClick={() => go(step + 1)} disabled={step >= total - 1}>
          <span>Next</span>
          <Icon name="chevron-down" size={18} />
        </button>
        <div className="wrap-progress" aria-hidden="false">
          {slides.map((item, index) => (
            <button key={item.key} type="button" className={'wrap-dot' + (index === step ? ' is-current' : index < step ? ' on' : '')}
              aria-label={`Go to ${item.label}`} onClick={() => go(index)}>
              <i />
            </button>
          ))}
        </div>
        {step === total - 1 ? (
          <button type="button" className="wrap-share" onClick={() => setBusy(true)} disabled={busy}>
            <Icon name="share" size={16} /> <span>Share</span>
          </button>
        ) : (
          <button type="button" className="wrap-share" onClick={() => setBusy(true)} disabled={busy}>
            <Icon name="share" size={16} /> <span>Share this story</span>
          </button>
        )}
      </footer>

      {chapters && (
        <div className="wrap-chapters" role="dialog" aria-label="All stories">
          <header>
            <h2>Your {year} Wrapped</h2>
            <button type="button" className="wrap-round" aria-label="Close chapters" onClick={() => setChapters(false)}>
              <Icon name="close" size={20} />
            </button>
          </header>
          <div className="wrap-chapter-grid">
            {slides.map((item, index) => (
              <button type="button" key={item.key} className={index === step ? 'is-current' : ''}
                onClick={() => { go(index); setChapters(false); }}>
                <span className="wrap-chapter-num">{String(index + 1).padStart(2, '0')}</span>
                <span>{item.label}</span>
              </button>
            ))}
          </div>
          {years.length > 1 && (
            <div className="wrap-chapter-years">
              <small>Year</small>
              {years.map((value) => (
                <button type="button" key={value} className={value === year ? 'is-current' : ''}
                  onClick={() => { onYearChange(value); setChapters(false); }}>
                  {value}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {preview && (
        <div className="wrap-preview" role="dialog" aria-label="Your story card">
          <button type="button" className="wrap-preview-scrim" aria-label="Close preview" onClick={closePreview} />
          <section className="wrap-preview-sheet">
            <span className="wrap-receipt-handle" />
            <div className="wrap-preview-top">
              <span>Your story card</span>
              <button type="button" className="wrap-round" aria-label="Close preview" onClick={closePreview}>
                <Icon name="close" size={18} />
              </button>
            </div>
            <div className="wrap-preview-frame">
              <img src={preview.url} alt={`Your ${year} Wrapped story card`} />
            </div>
            <p className="wrap-preview-hint">
              {isNative ? 'Long-press the image to save it to your photos.' : 'Save it, post it, send it.'}
            </p>
            <div className="wrap-preview-actions">
              <button type="button" className="wrap-action" onClick={savePreview}>Save image</button>
              <button type="button" className="wrap-action is-primary" onClick={() => void sendPreview()}>Share</button>
            </div>
          </section>
        </div>
      )}

      {receipt && (
        <div className="wrap-receipt" role="dialog" aria-label="Listening receipt">
          <button type="button" className="wrap-receipt-scrim" aria-label="Close receipt" onClick={() => setReceipt(null)} />
          <section className="wrap-receipt-sheet">
            <span className="wrap-receipt-handle" />
            <header>
              <div>
                <small>Listening receipt</small>
                <h2>{receipt.title}</h2>
                <p>{receipt.subtitle}</p>
              </div>
              <button type="button" className="wrap-round" aria-label="Close receipt" onClick={() => setReceipt(null)}>
                <Icon name="close" size={18} />
              </button>
            </header>
            <div className="wrap-receipt-bars">
              {receipt.months.map((value, index) => (
                <div key={index} className="wrap-receipt-bar">
                  <i style={{ ['--h' as string]: `${Math.max(3, (value / Math.max(1, Math.max(...receipt.months))) * 100)}%`, background: receipt.accent }} />
                  <span>{monthName(index).slice(0, 1)}</span>
                </div>
              ))}
            </div>
            <p className="wrap-receipt-total">
              <b>{Math.round(receipt.months.reduce((sum, value) => sum + value, 0) / 60).toLocaleString()}</b> minutes across {year}
            </p>
          </section>
        </div>
      )}
    </section>,
    document.body,
  );
}

function Heatmap({ data }: { data: WrappedData }) {
  const cells = useMemo(() => {
    const out: { key: string; value: number; week: number; day: number }[] = [];
    const start = new Date(data.year, 0, 1);
    const offset = start.getDay();
    for (let index = 0; index < 365; index += 1) {
      const date = new Date(data.year, 0, 1 + index);
      if (date.getFullYear() !== data.year) break;
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      out.push({ key, value: data.daySeconds[key] || 0, week: Math.floor((index + offset) / 7), day: (index + offset) % 7 });
    }
    return out;
  }, [data]);
  const max = Math.max(1, ...cells.map((cell) => cell.value));
  const weeks = Math.max(1, ...cells.map((cell) => cell.week)) + 1;
  return (
        <div className="wrap-heat" aria-hidden="true">
      <div className="wrap-heat-grid" style={{ gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))` }}>
        {cells.map((cell, index) => {
          const ratio = cell.value / max;
          return (
            <i
              key={cell.key}
              style={{
                gridColumn: cell.week + 1,
                gridRow: cell.day + 1,
                ['--i' as string]: Math.min(60, Math.floor(index / 6)),
                opacity: cell.value > 0 ? 0.25 + ratio * 0.75 : 0.06,
              }}
            />
          );
        })}
      </div>
      <div className="wrap-heat-legend"><span>{weekdayName(0)}</span><span>{weekdayName(3)}</span><span>{weekdayName(6)}</span></div>
    </div>
  );
}
