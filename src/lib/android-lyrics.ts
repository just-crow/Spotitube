import { desktopAPI } from './desktop';

type Reply<T> = T | Promise<T>;
const android = (window as unknown as { SpotitubeAndroid?: {
  downloadLyricsModel?(): Reply<boolean>;
  lyricsModelInstalled?(): Reply<boolean>;
  lyricsAudioDownloaded?(id: string): Reply<boolean>;
  startLyricsTiming?(id: string, lines: string): Reply<boolean>;
  lyricsTimingStatus?(): Reply<string>;
  lyricsTimingRequest?(id: string, lines: string): Reply<string>;
  lyricsTimingResult?(id: string, lines: string): Reply<string>;
  cancelLyricsTiming?(): Reply<void>;
  lyricsTimingStorage?(): Reply<string>;
  removeLyricsTimingStorage?(model: boolean): Reply<boolean>;
} }).SpotitubeAndroid;

const api = desktopAPI;
export const androidLyrics: typeof android = api ? {
  downloadLyricsModel: () => api.invoke('downloadLyricsModel'),
  lyricsModelInstalled: () => api.invoke('lyricsModelInstalled'),
  lyricsAudioDownloaded: id => api.invoke('lyricsAudioDownloaded', { id }),
  startLyricsTiming: (id, lines) => api.invoke('startLyricsTiming', { id, lines }),
  lyricsTimingStatus: () => api.invoke('lyricsTimingStatus'),
  lyricsTimingRequest: (id, lines) => api.invoke('lyricsTimingRequest', { id, lines }),
  lyricsTimingResult: (id, lines) => api.invoke('lyricsTimingResult', { id, lines }),
  cancelLyricsTiming: () => api.invoke('cancelLyricsTiming'),
  lyricsTimingStorage: () => api.invoke('lyricsTimingStorage'),
  removeLyricsTimingStorage: model => api.invoke('deleteLyricsTimingStorage', { model }),
} : android;

export const hasLyricsTimingStorage = Boolean(androidLyrics?.lyricsTimingStorage);
