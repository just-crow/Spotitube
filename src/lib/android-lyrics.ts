import { desktopAPI } from './desktop';

type Reply<T> = T | Promise<T>;
const android = (window as unknown as { SpotitubeAndroid?: {
  downloadLyricsModel?(): Reply<boolean>;
  lyricsModelInstalled?(): Reply<boolean>;
  lyricsAudioDownloaded?(id: string): Reply<boolean>;
  startLyricsTiming?(id: string, lines: string, offset: number): Reply<boolean>;
  lyricsTimingStatus?(): Reply<string>;
  lyricsTimingRequest?(id: string, lines: string, offset: number): Reply<string>;
  lyricsTimingResult?(id: string, lines: string, offset: number): Reply<string>;
  cancelLyricsTiming?(): Reply<void>;
  lyricsTimingStorage?(): Reply<string>;
  removeLyricsTimingStorage?(model: boolean): Reply<boolean>;
} }).SpotitubeAndroid;

const api = desktopAPI;
export const androidLyrics: typeof android = api ? {
  downloadLyricsModel: () => api.invoke('downloadLyricsModel'),
  lyricsModelInstalled: () => api.invoke('lyricsModelInstalled'),
  lyricsAudioDownloaded: id => api.invoke('lyricsAudioDownloaded', { id }),
  startLyricsTiming: (id, lines, offset) => api.invoke('startLyricsTiming', { id, lines, offset }),
  lyricsTimingStatus: () => api.invoke('lyricsTimingStatus'),
  lyricsTimingRequest: (id, lines, offset) => api.invoke('lyricsTimingRequest', { id, lines, offset }),
  lyricsTimingResult: (id, lines, offset) => api.invoke('lyricsTimingResult', { id, lines, offset }),
  cancelLyricsTiming: () => api.invoke('cancelLyricsTiming'),
  lyricsTimingStorage: () => api.invoke('lyricsTimingStorage'),
  removeLyricsTimingStorage: model => api.invoke('deleteLyricsTimingStorage', { model }),
} : android;

export const hasLyricsTimingStorage = Boolean(androidLyrics?.lyricsTimingStorage);
