import { useEffect, useState } from 'react';
import { Icon } from './Icon';

type CoverProps = {
  src?: string;
  alt?: string;
  className?: string;
  rounded?: 'sm' | 'md' | 'lg' | 'circle' | 'none';
  size?: number | string;
  children?: React.ReactNode;
};

const isYouTubeArt = (src?: string) => Boolean(src && /(^|\.)ytimg\.com|youtube\.com/i.test(src));

export function Cover({ src, alt = '', className = '', rounded = 'md', size, children }: CoverProps) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  const show = Boolean(src) && !failed;
  const remote = isYouTubeArt(src) ? ' cover-yt' : '';
  return (
    <span
      className={`cover cover-${rounded}${remote} ${className}`.trim()}
      style={size === undefined ? undefined : { width: size, height: size }}
    >
      {show ? (
        <img src={src} alt={alt} loading="lazy" decoding="async" onError={() => setFailed(true)} />
      ) : (
        <span className="cover-fallback" aria-hidden="true"><Icon name="music" size={22} /></span>
      )}
      {children}
    </span>
  );
}

export function PlaylistCover({ tracks, className = '' }: { tracks: { thumbnail_url?: string }[]; className?: string }) {
  const sources = tracks.map((track) => track.thumbnail_url).filter((src): src is string => Boolean(src));
  if (sources.length >= 4) {
    return (
      <span className={`cover cover-md cover-yt mosaic ${className}`.trim()}>
        {sources.slice(0, 4).map((src, index) => (
          <span className="mosaic-cell" key={src + index}>
            <img src={src} alt="" loading="lazy" decoding="async"
              onError={(event) => { event.currentTarget.style.visibility = 'hidden'; }} />
          </span>
        ))}
      </span>
    );
  }
  return <Cover className={className} src={sources[0]} />;
}

export function LikedCover({ className = '' }: { className?: string }) {
  return (
    <span className={`cover cover-md liked-cover ${className}`.trim()} aria-hidden="true">
      <Icon name="heart-filled" size={30} />
    </span>
  );
}
