export const androidLyrics = (window as unknown as { SpotitubeAndroid?: {
  downloadLyricsModel?(): boolean;
  lyricsModelInstalled?(): boolean;
  lyricsAudioDownloaded?(id: string): boolean;
  startLyricsTiming?(id: string, lines: string): boolean;
  lyricsTimingStatus?(): string;
  lyricsTimingRequest?(id: string, lines: string): string;
  lyricsTimingResult?(id: string, lines: string): string;
  cancelLyricsTiming?(): void;
  lyricsTimingStorage?(): string;
  removeLyricsTimingStorage?(model: boolean): boolean;
} }).SpotitubeAndroid;
