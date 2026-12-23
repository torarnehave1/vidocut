import { readStoredToken, readStoredUser } from '../lib/auth';

const GEMINI_SPEECH_URL = 'https://gemini.vegvisr.org/speech';
const MAX_CHUNK_CHARS = 1800;
const CHUNK_GAP_SECONDS = 0.25;
const MAX_PER_PARAGRAPH_CALLS = 6;

export const AI_WPM_MIN = 40;
export const AI_WPM_MAX = 240;
export const AI_WPM_DEFAULT = 135;

export const AI_PACE_PRESETS = [
  { label: 'Slow', wpm: 75 },
  { label: 'Calm', wpm: 100 },
  { label: 'Natural', wpm: 135 },
  { label: 'Brisk', wpm: 170 },
] as const;

export const AI_PARA_PAUSE_OPTIONS = [0, 0.6, 1.0, 1.2, 1.6, 2.0, 2.5, 3.0] as const;

export type AIVoiceName = 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';

export type AIVoicePaceOptions = {
  /** Target speaking pace in words per minute (40–240, default 135). */
  wpm?: number;
  /** Pause between paragraphs in seconds (0–3.0, default 1.2). */
  paraPauseSec?: number;
  /** Pause gently on commas, colons, em-dashes, and sentence endings (default true). */
  punctuationPauses?: boolean;
};

export type GenerateAIVoiceOptions = {
  pace?: AIVoicePaceOptions;
  onProgress?: (status: string) => void;
};

export type SpeechSegment = {
  text: string;
  gapAfterSec: number;
};

export type FitRangePlan = {
  wordCount: number;
  paragraphCount: number;
  windowSec: number;
  pauseBudgetSec: number;
  speechSec: number;
  rawWpm: number;
  targetWpm: number;
  warning: string | null;
  valid: boolean;
};

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function calculateFitRangePlan(
  text: string,
  startSec: number,
  endSec: number,
  paraPauseSec = 1.2
): FitRangePlan {
  const windowSec = isFinite(startSec) && isFinite(endSec) ? Math.round((endSec - startSec) * 100) / 100 : 0;
  const wordCount = countWords(text);
  const paragraphs = text.trim() ? text.trim().split(/\n+/).map((p) => p.trim()).filter(Boolean) : [];
  const paragraphCount = paragraphs.length;
  const pause = clampParaPause(paraPauseSec);
  const rawPauseBudget = Math.max(0, paragraphCount - 1) * pause;

  if (!isFinite(windowSec) || windowSec <= 0.2) {
    return {
      wordCount,
      paragraphCount,
      windowSec: Math.max(0, windowSec),
      pauseBudgetSec: rawPauseBudget,
      speechSec: 0,
      rawWpm: 0,
      targetWpm: AI_WPM_DEFAULT,
      warning: 'End time must be greater than Start time.',
      valid: false,
    };
  }

  if (wordCount === 0) {
    return {
      wordCount: 0,
      paragraphCount: 0,
      windowSec,
      pauseBudgetSec: 0,
      speechSec: windowSec,
      rawWpm: 0,
      targetWpm: AI_WPM_DEFAULT,
      warning: null,
      valid: false,
    };
  }

  const pauseBudgetSec = Math.min(rawPauseBudget, windowSec * 0.6);
  const speechSec = Math.max(0.5, windowSec - pauseBudgetSec);
  const rawWpm = Math.round(wordCount / (speechSec / 60));
  const targetWpm = clampWpm(rawWpm);

  let warning: string | null = null;
  if (rawWpm > 210) {
    warning = `Script needs ~${rawWpm} WPM to fit ${windowSec.toFixed(1)}s. Trim text or widen Start–End.`;
  } else if (rawWpm < 60) {
    warning = `Script needs ~${rawWpm} WPM to fill ${windowSec.toFixed(1)}s. Add text or shorten Start–End.`;
  } else if (rawPauseBudget > windowSec * 0.5) {
    warning = `Paragraph pauses (${rawPauseBudget.toFixed(1)}s) take over half the window; consider lowering Para pause.`;
  }

  return {
    wordCount,
    paragraphCount,
    windowSec,
    pauseBudgetSec: Math.round(pauseBudgetSec * 100) / 100,
    speechSec: Math.round(speechSec * 100) / 100,
    rawWpm,
    targetWpm,
    warning,
    valid: true,
  };
}

export function computeAutoFitSpeed(
  actualDurationSec: number,
  targetWindowSec: number
): { speed: number; clamped: boolean; fittedDurationSec: number } {
  if (!isFinite(actualDurationSec) || actualDurationSec <= 0 || !isFinite(targetWindowSec) || targetWindowSec <= 0.1) {
    return { speed: 1, clamped: false, fittedDurationSec: actualDurationSec > 0 ? actualDurationSec : 5 };
  }
  const raw = actualDurationSec / targetWindowSec;
  const clampedVal = Math.min(2, Math.max(0.5, raw));
  const speed = Math.round(clampedVal * 100) / 100;
  return {
    speed,
    clamped: raw < 0.5 || raw > 2.0,
    fittedDurationSec: actualDurationSec / speed,
  };
}

export function clampWpm(wpm?: number): number {
  if (typeof wpm !== 'number' || !isFinite(wpm)) return AI_WPM_DEFAULT;
  return Math.round(Math.min(AI_WPM_MAX, Math.max(AI_WPM_MIN, wpm)));
}

export function clampParaPause(sec?: number): number {
  if (typeof sec !== 'number' || !isFinite(sec)) return 1.2;
  return Math.max(0, Math.min(5, Math.round(sec * 10) / 10));
}

export function buildSpeechStyle(pace?: AIVoicePaceOptions, includeParagraphCue = false): string {
  const wpm = clampWpm(pace?.wpm);
  const punctuation = pace?.punctuationPauses !== false;
  const paraPause = clampParaPause(pace?.paraPauseSec);

  let tempo: string;
  if (wpm <= 80) {
    tempo = `Speak slowly and deliberately at around ${wpm} words per minute, with unhurried articulation and generous breath.`;
  } else if (wpm <= 115) {
    tempo = `Speak at a calm, steady, relaxed pace of around ${wpm} words per minute with clear articulation.`;
  } else if (wpm <= 150) {
    tempo = `Speak at a natural, conversational pace of around ${wpm} words per minute with clear, effortless flow.`;
  } else if (wpm <= 190) {
    tempo = `Speak at a brisk, energetic, crisp pace of around ${wpm} words per minute while staying clear and articulate.`;
  } else {
    tempo = `Speak at a fast, lively pace of around ${wpm} words per minute with crisp, clear diction.`;
  }

  const punctCue = punctuation
    ? ' Pause gently and naturally at commas, colons, em-dashes, and periods.'
    : ' Keep transitions across punctuation brief and continuous.';
  const paraCue = includeParagraphCue && paraPause > 0
    ? ` Leave about a ${paraPause.toFixed(1)}-second breath pause between paragraphs.`
    : '';

  return `${tempo}${punctCue}${paraCue}`;
}

export type AIVoiceAttemptError = {
  model?: string;
  api?: string;
  status?: number;
  error?: string;
};

export type AIVoiceErrorInfo = {
  title: string;
  detail: string;
  httpStatus?: number;
  upstreamStatus?: number;
  actionUrl?: string;
  attempts?: AIVoiceAttemptError[];
  raw: string;
};

export class AIVoiceError extends Error {
  readonly info: AIVoiceErrorInfo;

  constructor(info: AIVoiceErrorInfo) {
    super(info.detail ? `${info.title}: ${info.detail}` : info.title);
    this.name = 'AIVoiceError';
    this.info = info;
  }
}

export function extractActionUrl(text: string): string | undefined {
  const match = text.match(/https?:\/\/[^\s)>"',;]+/i);
  if (!match) return undefined;
  return match[0].replace(/[.,;:]+$/, '');
}

export function formatAIVoiceError(err: unknown): AIVoiceErrorInfo {
  if (err instanceof AIVoiceError) return err.info;
  if (err instanceof Error) {
    const raw = err.message || 'Unknown error';
    const isNetwork = err.name === 'TypeError' && /fetch|network/i.test(raw);
    return {
      title: isNetwork ? 'Could not reach AI Voice service (gemini.vegvisr.org)' : 'AI Voice generation failed',
      detail: raw,
      actionUrl: extractActionUrl(raw),
      raw,
    };
  }
  const raw = String(err || 'Unknown error');
  return {
    title: 'AI Voice generation failed',
    detail: raw,
    actionUrl: extractActionUrl(raw),
    raw,
  };
}

function buildServerError(httpStatus: number, body: unknown, fallbackText: string): AIVoiceError {
  const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  const serverError = typeof obj?.error === 'string' && obj.error.trim() ? obj.error.trim() : '';
  const attempts: AIVoiceAttemptError[] = Array.isArray(obj?.attempts)
    ? obj.attempts
        .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
        .map((a) => ({
          model: typeof a.model === 'string' ? a.model : undefined,
          api: typeof a.api === 'string' ? a.api : undefined,
          status: typeof a.status === 'number' ? a.status : undefined,
          error: typeof a.error === 'string' ? a.error.trim() : undefined,
        }))
    : [];

  const attemptMessages = attempts
    .map((a) => a.error || (a.status ? `HTTP ${a.status}` : ''))
    .filter(Boolean);
  const uniqueMessages = [...new Set(attemptMessages)];
  const upstreamStatus = attempts.find((a) => typeof a.status === 'number')?.status;

  let detail = '';
  if (uniqueMessages.length === 1) {
    detail = uniqueMessages[0];
  } else if (uniqueMessages.length > 1) {
    detail = attempts
      .map((a) => `${a.model || 'model'}${a.status ? ` (HTTP ${a.status})` : ''}: ${a.error || 'failed'}`)
      .join(' | ');
  } else if (serverError) {
    detail = serverError;
  } else if (fallbackText.trim()) {
    detail = fallbackText.trim().slice(0, 400);
  } else {
    detail = `HTTP ${httpStatus}`;
  }

  const combined = `${serverError} ${detail}`.toLowerCase();
  let title = `AI Voice service error (HTTP ${httpStatus})`;

  if (httpStatus === 401) {
    title = `Authentication required (HTTP 401)`;
    detail = `${detail} — Log out and log in again to refresh your Vegvisr session.`;
  } else if (upstreamStatus === 429 || /spending cap|quota|rate limit|resource_exhausted/.test(combined)) {
    title = `Gemini API quota / spending cap reached (HTTP ${upstreamStatus || httpStatus})`;
  } else if (upstreamStatus === 401 || upstreamStatus === 403 || /api key|permission|unauthenticated/.test(combined)) {
    title = `Gemini API key or permission error (HTTP ${upstreamStatus || httpStatus})`;
  } else if (httpStatus === 400) {
    title = `Invalid AI Voice request (HTTP 400)`;
  } else if (httpStatus >= 500 && upstreamStatus) {
    title = `Upstream Gemini TTS failed (HTTP ${upstreamStatus})`;
  }

  const rawLines = [
    `${title}`,
    `Server response: HTTP ${httpStatus}${serverError ? ` — ${serverError}` : ''}`,
    ...attempts.map(
      (a) => `- ${a.model || 'unknown-model'}${a.status ? ` [HTTP ${a.status}]` : ''}: ${a.error || 'failed'}`
    ),
  ];

  return new AIVoiceError({
    title,
    detail,
    httpStatus,
    upstreamStatus,
    actionUrl: extractActionUrl(detail) || extractActionUrl(serverError),
    attempts: attempts.length > 0 ? attempts : undefined,
    raw: rawLines.join('\n'),
  });
}

export type GeneratedAIVoice = {
  file: File;
  url: string;
  duration?: number;
  model?: string;
  cached?: boolean;
  style?: string;
  paceWpm?: number;
  styleFallback?: boolean;
};

type ParsedWav = {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  byteRate: number;
  blockAlign: number;
  bitsPerSample: number;
  data: Uint8Array;
  duration?: number;
};

function splitLongUnit(unit: string, maxLen: number): string[] {
  const words = unit.trim().split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let current = '';

  for (const word of words) {
    if (word.length > maxLen) {
      if (current) {
        out.push(current);
        current = '';
      }
      for (let i = 0; i < word.length; i += maxLen) {
        out.push(word.slice(i, i + maxLen));
      }
      continue;
    }
    const next = current ? `${current} ${word}` : word;
    if (next.length > maxLen) {
      if (current) out.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) out.push(current);
  return out;
}

export function splitTextIntoChunks(rawText: string, maxLen = MAX_CHUNK_CHARS): string[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxLen) return [trimmed];

  const paragraphs = trimmed.split(/\n+/).map(p => p.trim()).filter(Boolean);
  const sentences: string[] = [];
  for (const paragraph of paragraphs) {
    const parts = paragraph.match(/[^.!?…]+[.!?…]*\s*/g) || [paragraph];
    for (const part of parts) {
      const clean = part.trim();
      if (clean) sentences.push(clean);
    }
  }

  const chunks: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    if (sentence.length > maxLen) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      chunks.push(...splitLongUnit(sentence, maxLen));
      continue;
    }
    const next = current ? `${current} ${sentence}` : sentence;
    if (next.length > maxLen) {
      if (current) chunks.push(current);
      current = sentence;
    } else {
      current = next;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export function splitTextIntoSpeechSegments(
  rawText: string,
  paraPauseSec = 1.2,
  maxLen = MAX_CHUNK_CHARS
): { segments: SpeechSegment[]; usedParagraphSplit: boolean } {
  const trimmed = rawText.trim();
  if (!trimmed) return { segments: [], usedParagraphSplit: false };

  const pause = clampParaPause(paraPauseSec);
  const paragraphs = trimmed.split(/\n+/).map((p) => p.trim()).filter(Boolean);

  if (paragraphs.length > 1 && pause > 0 && paragraphs.length <= MAX_PER_PARAGRAPH_CALLS) {
    const segments: SpeechSegment[] = [];
    for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
      const subChunks = splitTextIntoChunks(paragraphs[pIdx], maxLen);
      for (let cIdx = 0; cIdx < subChunks.length; cIdx++) {
        const isLastSub = cIdx === subChunks.length - 1;
        const isLastPara = pIdx === paragraphs.length - 1;
        segments.push({
          text: subChunks[cIdx],
          gapAfterSec: isLastPara && isLastSub ? 0 : isLastSub ? pause : CHUNK_GAP_SECONDS,
        });
      }
    }
    return { segments, usedParagraphSplit: true };
  }

  const chunks = splitTextIntoChunks(trimmed, maxLen);
  return {
    segments: chunks.map((text, idx) => ({
      text,
      gapAfterSec: idx === chunks.length - 1 ? 0 : CHUNK_GAP_SECONDS,
    })),
    usedParagraphSplit: false,
  };
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

function parseWav(buffer: ArrayBuffer): ParsedWav | null {
  if (buffer.byteLength < 44) return null;
  const view = new DataView(buffer);
  if (readAscii(view, 0, 4) !== 'RIFF' || readAscii(view, 8, 4) !== 'WAVE') {
    return null;
  }

  let audioFormat = 1;
  let channels = 1;
  let sampleRate = 24000;
  let byteRate = 48000;
  let blockAlign = 2;
  let bitsPerSample = 16;
  let hasFmt = false;
  let data: Uint8Array | null = null;

  let offset = 12;
  while (offset + 8 <= buffer.byteLength) {
    const id = readAscii(view, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const payloadStart = offset + 8;
    const payloadEnd = Math.min(payloadStart + size, buffer.byteLength);

    if (id === 'fmt ' && payloadEnd - payloadStart >= 16) {
      audioFormat = view.getUint16(payloadStart, true);
      channels = view.getUint16(payloadStart + 2, true);
      sampleRate = view.getUint32(payloadStart + 4, true);
      byteRate = view.getUint32(payloadStart + 8, true);
      blockAlign = view.getUint16(payloadStart + 12, true);
      bitsPerSample = view.getUint16(payloadStart + 14, true);
      hasFmt = true;
    } else if (id === 'data') {
      data = new Uint8Array(buffer, payloadStart, payloadEnd - payloadStart);
    }

    offset = payloadStart + size + (size % 2);
  }

  if (!hasFmt || !data) return null;
  const duration = byteRate > 0 ? data.byteLength / byteRate : undefined;
  return { audioFormat, channels, sampleRate, byteRate, blockAlign, bitsPerSample, data, duration };
}

function resamplePcm16Mono(pcmBytes: Uint8Array, fromRate: number, toRate: number): Uint8Array {
  if (fromRate === toRate) return pcmBytes;
  const inSamples = Math.floor(pcmBytes.byteLength / 2);
  if (inSamples === 0) return pcmBytes;
  const inView = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength);
  const outSamples = Math.max(1, Math.round((inSamples * toRate) / fromRate));
  const out = new Uint8Array(new ArrayBuffer(outSamples * 2));
  const outView = new DataView(out.buffer);
  const ratio = fromRate / toRate;

  for (let i = 0; i < outSamples; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = inView.getInt16(Math.min(idx, inSamples - 1) * 2, true);
    const s1 = inView.getInt16(Math.min(idx + 1, inSamples - 1) * 2, true);
    const sample = Math.round(s0 + (s1 - s0) * frac);
    outView.setInt16(i * 2, Math.max(-32768, Math.min(32767, sample)), true);
  }
  return out;
}

function encodeWav(
  pcmChunks: Uint8Array[],
  sampleRate: number,
  channels: number,
  bitsPerSample: number
): Uint8Array<ArrayBuffer> {
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const totalPcmBytes = pcmChunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);

  const out = new Uint8Array(new ArrayBuffer(44 + totalPcmBytes));
  const view = new DataView(out.buffer);
  const writeAscii = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + totalPcmBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, totalPcmBytes, true);

  let offset = 44;
  for (const chunk of pcmChunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function combineWavBuffers(
  items: { buffer: ArrayBuffer; gapAfterSec?: number }[]
): { bytes: Uint8Array<ArrayBuffer>; duration?: number } {
  if (items.length === 1) {
    const parsed = parseWav(items[0].buffer);
    const copy = new Uint8Array(new ArrayBuffer(items[0].buffer.byteLength));
    copy.set(new Uint8Array(items[0].buffer));
    return { bytes: copy, duration: parsed?.duration };
  }

  const parsedList = items.map((item) => parseWav(item.buffer));
  if (parsedList.some(p => !p || p.audioFormat !== 1)) {
    throw new Error('Could not combine multi-part AI voice audio (unexpected WAV format).');
  }

  const first = parsedList[0]!;
  const pcmParts: Uint8Array[] = [];

  for (let i = 0; i < parsedList.length; i++) {
    const part = parsedList[i]!;
    if (part.sampleRate !== first.sampleRate && part.channels === 1 && part.bitsPerSample === 16) {
      pcmParts.push(resamplePcm16Mono(part.data, part.sampleRate, first.sampleRate));
    } else if (part.channels !== first.channels || part.bitsPerSample !== first.bitsPerSample) {
      throw new Error('Could not combine AI voice parts with mismatched audio formats.');
    } else {
      pcmParts.push(part.data);
    }

    if (i < parsedList.length - 1) {
      const gapSec = items[i].gapAfterSec ?? CHUNK_GAP_SECONDS;
      const gapBytesLen = Math.max(0, Math.round(first.sampleRate * gapSec) * first.blockAlign);
      if (gapBytesLen > 0) {
        pcmParts.push(new Uint8Array(gapBytesLen));
      }
    }
  }

  const bytes = encodeWav(pcmParts, first.sampleRate, first.channels, first.bitsPerSample);
  const totalPcmBytes = bytes.byteLength - 44;
  const duration = first.byteRate > 0 ? totalPcmBytes / first.byteRate : undefined;
  return { bytes, duration };
}

async function requestSpeechChunk(
  text: string,
  voiceName: AIVoiceName,
  token: string,
  userId?: string,
  style?: string
): Promise<{ arrayBuffer: ArrayBuffer; model?: string; cached: boolean; styleFallback?: boolean }> {
  const send = async (styleValue?: string) => {
    const res = await fetch(GEMINI_SPEECH_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Token': token,
      },
      body: JSON.stringify({
        text,
        voice: voiceName,
        ...(styleValue ? { style: styleValue } : {}),
        ...(userId ? { userId } : {}),
      }),
    });

    if (!res.ok) {
      let parsedBody: unknown = null;
      let fallbackText = '';
      try {
        fallbackText = await res.text();
        parsedBody = JSON.parse(fallbackText);
      } catch {
        /* response body was not JSON */
      }
      throw buildServerError(res.status, parsedBody, fallbackText);
    }

    const arrayBuffer = await res.arrayBuffer();
    if (arrayBuffer.byteLength <= 44) {
      throw new Error('No audio data received from AI Voice service.');
    }

    return {
      arrayBuffer,
      model: res.headers.get('X-Speech-Model') || undefined,
      cached: res.headers.get('X-Speech-Cache') === 'hit',
    };
  };

  try {
    return await send(style);
  } catch (err) {
    // Only gemini-3.8-flash-tts supports speech_metadata style; fallback models
    // return HTTP 400 when style is present. Retry once without style if a 400
    // attempt occurred so generation can still succeed on the fallback model.
    if (
      style &&
      err instanceof AIVoiceError &&
      err.info.attempts?.some((a) => a.status === 400)
    ) {
      const retry = await send(undefined);
      return { ...retry, styleFallback: true };
    }
    throw err;
  }
}

export async function generateAIVoice(
  text: string,
  voiceName: AIVoiceName = 'Kore',
  optionsOrProgress?: GenerateAIVoiceOptions | ((status: string) => void)
): Promise<GeneratedAIVoice> {
  const options: GenerateAIVoiceOptions =
    typeof optionsOrProgress === 'function'
      ? { onProgress: optionsOrProgress }
      : (optionsOrProgress || {});
  const { pace, onProgress } = options;

  const token = readStoredToken();
  if (!token) {
    throw new AIVoiceError({
      title: 'Vegvisr session token missing',
      detail: 'No X-API-Token found in your browser session. Log out and log in again to generate AI voice.',
      httpStatus: 401,
      raw: 'Missing X-API-Token in localStorage.user',
    });
  }

  const { segments, usedParagraphSplit } = splitTextIntoSpeechSegments(text, pace?.paraPauseSec);
  if (segments.length === 0) {
    throw new Error('Enter some text before generating AI voice.');
  }

  const paceWpm = clampWpm(pace?.wpm);
  const style = pace ? buildSpeechStyle(pace, !usedParagraphSplit) : undefined;
  const user = readStoredUser();
  const wavItems: { buffer: ArrayBuffer; gapAfterSec: number }[] = [];
  let model: string | undefined;
  let allCached = true;
  let styleFallback = false;

  for (let i = 0; i < segments.length; i++) {
    if (segments.length > 1) {
      onProgress?.(`Generating part ${i + 1} of ${segments.length}...`);
    } else {
      onProgress?.('Generating AI voice...');
    }
    const result = await requestSpeechChunk(segments[i].text, voiceName, token, user?.userId, style);
    wavItems.push({ buffer: result.arrayBuffer, gapAfterSec: segments[i].gapAfterSec });
    model = result.model || model;
    allCached = allCached && result.cached;
    if (result.styleFallback) styleFallback = true;
  }

  const { bytes, duration } = combineWavBuffers(wavItems);
  const fileName = `ai-voice-${voiceName.toLowerCase()}-${paceWpm}wpm-${Date.now()}.wav`;
  const file = new File([bytes], fileName, { type: 'audio/wav' });
  const url = URL.createObjectURL(file);

  return { file, url, duration, model, cached: allCached, style, paceWpm, styleFallback };
}
