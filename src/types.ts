export interface Subtitle {
  id: string;
  text: string;
  start: number;
  end: number;
  fontSize?: number; // e.g. 24
  color?: string; // e.g. '#ffffff'
  backgroundColor?: string; // e.g. 'rgba(0,0,0,0.75)'
  positionY?: 'top' | 'center' | 'bottom';
  positionX?: 'left' | 'center' | 'right';
  fontWeight?: 'normal' | 'bold' | 'extrabold';
  fontStyle?: 'normal' | 'italic';
  hasShadow?: boolean;
}

export interface Voiceover {
  id: string;
  url: string;
  file?: File | Blob;
  clipId?: string; // Optional for backward compatibility, but preferred
  relativeStartTime: number; // Time relative to the clip's start (trimStart)
  type: 'recorded' | 'ai' | 'extracted';
  text?: string;
  duration?: number;
  /** Playback/export volume, 0–1. Missing = 1 (full). */
  volume?: number;
  /** Audio track (timeline lane) this sound sits on. Missing = first track. */
  trackId?: string;
}

/** One audio lane on the timeline. Voiceovers point at it through `trackId`. */
export interface AudioTrack {
  id: string;
  name: string;
  /** Silences every sound on this lane in preview and export. */
  muted?: boolean;
}

export interface VideoClip {
  id: string;
  url: string;
  file?: File | Blob;
  duration: number;
  trimStart: number;
  trimEnd: number;
  type: 'video' | 'image';
  muted?: boolean;
  /** Volume of the clip's own soundtrack, 0–1. Missing = 1 (full). */
  volume?: number;
}

export type WatermarkPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center' | 'top-center' | 'bottom-center';

export interface VideoState {
  clips: VideoClip[];
  subtitles: Subtitle[];
  voiceovers: Voiceover[];
  /** Audio lanes, top to bottom. Missing/empty = one default lane. */
  audioTracks?: AudioTrack[];
  watermarkUrl?: string;
  watermarkSize?: number; // percentage of width (0-100)
  watermarkPosition?: WatermarkPosition; // default 'top-right'
  watermarkOpacity?: number; // percentage (0-100), default 80
  watermarkStart?: number; // seconds; undefined = 0 (start of video)
  watermarkEnd?: number; // seconds; undefined = full video duration
}
