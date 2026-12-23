import { readStoredToken, readStoredUser } from '../lib/auth';

const GEMINI_SPEECH_URL = 'https://gemini.vegvisr.org/speech';
const MAX_CHUNK_CHARS = 1800;
const CHUNK_GAP_SECONDS = 0.25;

export type AIVoiceName = 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';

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

function combineWavBuffers(buffers: ArrayBuffer[]): { bytes: Uint8Array<ArrayBuffer>; duration?: number } {
  if (buffers.length === 1) {
    const parsed = parseWav(buffers[0]);
    const copy = new Uint8Array(new ArrayBuffer(buffers[0].byteLength));
    copy.set(new Uint8Array(buffers[0]));
    return { bytes: copy, duration: parsed?.duration };
  }

  const parsedList = buffers.map(parseWav);
  if (parsedList.some(p => !p || p.audioFormat !== 1)) {
    throw new Error('Could not combine multi-part AI voice audio (unexpected WAV format).');
  }

  const first = parsedList[0]!;
  const gapBytes = new Uint8Array(Math.round(first.sampleRate * CHUNK_GAP_SECONDS) * first.blockAlign);
  const pcmParts: Uint8Array[] = [];

  for (let i = 0; i < parsedList.length; i++) {
    const part = parsedList[i]!;
    if (i > 0 && gapBytes.byteLength > 0) {
      pcmParts.push(gapBytes);
    }
    if (part.sampleRate !== first.sampleRate && part.channels === 1 && part.bitsPerSample === 16) {
      pcmParts.push(resamplePcm16Mono(part.data, part.sampleRate, first.sampleRate));
    } else if (part.channels !== first.channels || part.bitsPerSample !== first.bitsPerSample) {
      throw new Error('Could not combine AI voice parts with mismatched audio formats.');
    } else {
      pcmParts.push(part.data);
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
  userId?: string
): Promise<{ arrayBuffer: ArrayBuffer; model?: string; cached: boolean }> {
  const res = await fetch(GEMINI_SPEECH_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Token': token,
    },
    body: JSON.stringify({
      text,
      voice: voiceName,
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
}

export async function generateAIVoice(
  text: string,
  voiceName: AIVoiceName = 'Kore',
  onProgress?: (status: string) => void
): Promise<GeneratedAIVoice> {
  const token = readStoredToken();
  if (!token) {
    throw new AIVoiceError({
      title: 'Vegvisr session token missing',
      detail: 'No X-API-Token found in your browser session. Log out and log in again to generate AI voice.',
      httpStatus: 401,
      raw: 'Missing X-API-Token in localStorage.user',
    });
  }

  const chunks = splitTextIntoChunks(text);
  if (chunks.length === 0) {
    throw new Error('Enter some text before generating AI voice.');
  }

  const user = readStoredUser();
  const buffers: ArrayBuffer[] = [];
  let model: string | undefined;
  let allCached = true;

  for (let i = 0; i < chunks.length; i++) {
    if (chunks.length > 1) {
      onProgress?.(`Generating part ${i + 1} of ${chunks.length}...`);
    } else {
      onProgress?.('Generating AI voice...');
    }
    const result = await requestSpeechChunk(chunks[i], voiceName, token, user?.userId);
    buffers.push(result.arrayBuffer);
    model = result.model || model;
    allCached = allCached && result.cached;
  }

  const { bytes, duration } = combineWavBuffers(buffers);
  const fileName = `ai-voice-${voiceName.toLowerCase()}-${Date.now()}.wav`;
  const file = new File([bytes], fileName, { type: 'audio/wav' });
  const url = URL.createObjectURL(file);

  return { file, url, duration, model, cached: allCached };
}
