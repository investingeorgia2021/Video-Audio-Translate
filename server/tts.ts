import fs from 'fs';
import path from 'path';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import {
  INLINE_PAUSE_TAG_REGEX,
  getAllowedEdgeVoices,
  getTargetLanguageSpec,
  isGttsSupported,
  parsePauseMatchSeconds,
  sanitizeEdgeSettings,
  stripInlinePauseTags,
  type EdgeChannelSettings,
  type ElevenLabsChannelSettings,
  type TargetLanguageCode,
  type TtsEngine,
} from '../src/shared/dubsync.ts';
import { synthesizeElevenLabsTts } from './elevenlabs.ts';
import { synthesizeGeminiAudioWav } from './gemini.ts';
import {
  encodeWavToMp3,
  extractWavPcm,
  runFfmpeg,
  trimSilenceToStereo44kWav,
  writeStereo44kWav,
} from './media.ts';

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatEdgeRate(ratePercent: number): string {
  const clamped = Math.max(-50, Math.min(100, Math.round(ratePercent || 0)));
  return `${clamped >= 0 ? '+' : ''}${clamped}%`;
}

function formatEdgePitch(pitchHz: number): string {
  const clamped = Math.max(-50, Math.min(50, Math.round(pitchHz || 0)));
  return `${clamped >= 0 ? '+' : ''}${clamped}Hz`;
}

function formatEdgeVolume(volumePct: number): string {
  const clamped = Math.max(-50, Math.min(50, Math.round(volumePct || 0)));
  return `${clamped >= 0 ? '+' : ''}${clamped}%`;
}

const ALLOWED_EDGE_VOICES = getAllowedEdgeVoices();

type SpeechPlanItem = { type: 'text'; value: string } | { type: 'pause'; sec: number };

function splitTextWithPunctuationPauses(
  rawText: string,
  commaPauseMs: number,
  sentencePauseMs: number,
): SpeechPlanItem[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];
  if (commaPauseMs <= 0 && sentencePauseMs <= 0) {
    return [{ type: 'text', value: trimmed }];
  }

  // Split after sentence-ending punctuation (. ! ? …) or clause punctuation (, ; —) ONLY when followed by more text
  const punctRegex = /([.!?…]+|[,;—]+)(?=\s+\S)/g;
  const out: SpeechPlanItem[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = punctRegex.exec(trimmed)) !== null) {
    const token = match[1];
    const endIdx = match.index + token.length;
    const isSentence = /[.!?…]/.test(token);
    const pauseMs = isSentence ? sentencePauseMs : commaPauseMs;

    if (pauseMs > 0) {
      const piece = trimmed.slice(cursor, endIdx).trim();
      if (piece) out.push({ type: 'text', value: piece });
      out.push({ type: 'pause', sec: Math.max(0.05, Math.min(3.0, pauseMs / 1000)) });
      cursor = endIdx;
    }
  }

  const tail = trimmed.slice(cursor).trim();
  if (tail) out.push({ type: 'text', value: tail });
  return out.length > 0 ? out : [{ type: 'text', value: trimmed }];
}

export function buildEdgeSpeechPlan(
  rawText: string,
  edgeSettings?: Partial<EdgeChannelSettings>,
): SpeechPlanItem[] {
  const safeEdge = sanitizeEdgeSettings(edgeSettings);
  const input = String(rawText || '');
  const rawItems: SpeechPlanItem[] = [];

  INLINE_PAUSE_TAG_REGEX.lastIndex = 0;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = INLINE_PAUSE_TAG_REGEX.exec(input)) !== null) {
    const before = input.slice(cursor, match.index).trim();
    if (before) {
      rawItems.push(
        ...splitTextWithPunctuationPauses(before, safeEdge.commaPauseMs, safeEdge.sentencePauseMs),
      );
    }
    const pauseSec = parsePauseMatchSeconds(match[1] ?? match[3], match[2] ?? match[4]);
    if (pauseSec > 0) {
      rawItems.push({ type: 'pause', sec: pauseSec });
    }
    cursor = match.index + match[0].length;
  }

  const tail = input.slice(cursor).trim();
  if (tail) {
    rawItems.push(
      ...splitTextWithPunctuationPauses(tail, safeEdge.commaPauseMs, safeEdge.sentencePauseMs),
    );
  }

  // Merge adjacent pauses (e.g. comma pause immediately followed by an explicit [პაუზა Xწმ] tag)
  const merged: SpeechPlanItem[] = [];
  for (const item of rawItems) {
    const prev = merged[merged.length - 1];
    if (item.type === 'pause' && prev && prev.type === 'pause') {
      prev.sec = Math.min(5.0, Number((prev.sec + item.sec).toFixed(3)));
    } else {
      merged.push(item);
    }
  }
  return merged;
}

/**
 * Low-level single-chunk Microsoft Edge Neural TTS synthesis.
 * Automatically retries up to 3 times with exponential backoff.
 */
async function synthesizeEdgeSingleChunk(
  text: string,
  outMp3Path: string,
  voice = 'ka-GE-GiorgiNeural',
  ratePercent = 0,
  pitchHz = 0,
  targetLang: TargetLanguageCode = 'ka',
  edgeSettings?: Partial<EdgeChannelSettings>,
): Promise<void> {
  const fallbackVoice = getTargetLanguageSpec(targetLang).maleEdgeVoice;
  const safeVoice = ALLOWED_EDGE_VOICES.has(voice) ? voice : fallbackVoice;
  const safeEdge = sanitizeEdgeSettings(edgeSettings);
  const rate = formatEdgeRate(ratePercent);
  const pitch = formatEdgePitch(pitchHz);
  const volume = formatEdgeVolume(safeEdge.prosodyVolumePct);
  const outputFormat =
    safeEdge.outputQuality === '48k'
      ? OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3
      : OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3;
  const escaped = escapeXml(text.trim());

  let lastErr: unknown;

  for (let attempt = 1; attempt <= 3; attempt++) {
    const tts = new MsEdgeTTS({
      connectionTimeoutMs: 15000,
      synthesisTimeoutMs: 45000,
    });

    try {
      await tts.setMetadata(safeVoice, outputFormat);
      const { audioStream } = tts.toStream(escaped, { rate, pitch, volume });

      const chunks: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        audioStream.on('data', (chunk: Buffer) => chunks.push(chunk));
        audioStream.on('end', () => resolve());
        audioStream.on('error', (err: Error) => reject(err));
      });

      const merged = Buffer.concat(chunks);
      if (merged.length < 256) {
        throw new Error('Edge TTS-მა ცარიელი აუდიო ნაკადი დააბრუნა.');
      }

      fs.writeFileSync(outMp3Path, merged);
      return;
    } catch (err) {
      lastErr = err;
      if (attempt < 3) {
        const delayMs = 600 * Math.pow(2, attempt - 1);
        await new Promise((r) => setTimeout(r, delayMs));
      }
    } finally {
      try {
        tts.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(`Edge Neural TTS შეცდომა: ${msg}`);
}

/**
 * Primary FREE Multi-Language Neural TTS via Microsoft Edge Neural voices.
 * Supports full Prosody (rate -50%..+100%, pitch -50Hz..+50Hz, volume -50%..+50%, 96k/48k)
 * plus sample-accurate PCM pause insertion for inline [პაუზა Xწმ] tags and punctuation pauses.
 */
export async function synthesizeEdgeTts(
  text: string,
  outMp3Path: string,
  voice = 'ka-GE-GiorgiNeural',
  ratePercent = 0,
  pitchHz = 0,
  targetLang: TargetLanguageCode = 'ka',
  edgeSettings?: Partial<EdgeChannelSettings>,
  workDir?: string,
): Promise<void> {
  const safeEdge = sanitizeEdgeSettings(edgeSettings);
  const plan = buildEdgeSpeechPlan(text, safeEdge);

  const hasPause = plan.some((item) => item.type === 'pause');
  const textItems = plan.filter((item): item is { type: 'text'; value: string } => item.type === 'text');

  // Fast single-call path when there are no inline or punctuation pauses
  if (!hasPause) {
    const cleanText = textItems.map((t) => t.value).join(' ').trim() || stripInlinePauseTags(text);
    if (!cleanText) {
      throw new Error('გახმოვანების ტექსტი ცარიელია.');
    }
    await synthesizeEdgeSingleChunk(
      cleanText,
      outMp3Path,
      voice,
      ratePercent,
      pitchHz,
      targetLang,
      safeEdge,
    );
    return;
  }

  // Sample-accurate PCM pause assembly path (100% reliable on Georgian & all Edge voices)
  const tmpRoot = workDir || path.dirname(outMp3Path);
  const stamp = `edgep_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const tmpFiles: string[] = [];
  const pcmChunks: Buffer[] = [];
  const SAMPLE_RATE = 44100;
  const BYTES_PER_FRAME = 4; // Stereo 16-bit PCM

  try {
    let partIdx = 0;
    for (const item of plan) {
      if (item.type === 'pause') {
        const frames = Math.max(1, Math.round(item.sec * SAMPLE_RATE));
        pcmChunks.push(Buffer.alloc(frames * BYTES_PER_FRAME));
        continue;
      }

      const chunkText = item.value.trim();
      if (!chunkText) continue;

      // Skip punctuation-only fragments that Edge refuses to synthesize
      if (!/[\p{L}\p{N}]/u.test(chunkText)) continue;

      const partMp3 = path.join(tmpRoot, `${stamp}_${partIdx}.mp3`);
      const partWav = path.join(tmpRoot, `${stamp}_${partIdx}.wav`);
      partIdx++;
      tmpFiles.push(partMp3, partWav);

      await synthesizeEdgeSingleChunk(
        chunkText,
        partMp3,
        voice,
        ratePercent,
        pitchHz,
        targetLang,
        safeEdge,
      );
      await trimSilenceToStereo44kWav(partMp3, partWav, false);
      const { pcm } = extractWavPcm(partWav);
      if (pcm.length > 0) {
        pcmChunks.push(pcm);
      }
    }

    if (pcmChunks.length === 0) {
      pcmChunks.push(Buffer.alloc(Math.round(0.25 * SAMPLE_RATE) * BYTES_PER_FRAME));
    }

    const mergedWav = path.join(tmpRoot, `${stamp}_merged.wav`);
    tmpFiles.push(mergedWav);
    writeStereo44kWav(mergedWav, pcmChunks);

    const bitrate = safeEdge.outputQuality === '48k' ? '64k' : '128k';
    await runFfmpeg([
      '-y',
      '-i',
      mergedWav,
      '-c:a',
      'libmp3lame',
      '-b:a',
      bitrate,
      '-ar',
      '44100',
      outMp3Path,
    ]);
  } finally {
    for (const f of tmpFiles) {
      fs.rmSync(f, { force: true });
    }
  }
}

/**
 * Splits long text into <= maxLen chunks on punctuation or word boundaries for Google Translate TTS.
 */
function splitTextForGoogleTts(text: string, maxLen = 175): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const chunks: string[] = [];
  let remaining = clean;

  while (remaining.length > maxLen) {
    const slice = remaining.slice(0, maxLen);
    let splitIdx = -1;

    // Prefer sentence or clause punctuation
    for (const sep of ['. ', '! ', '? ', '; ', ', ', ' — ', ' - ']) {
      const idx = slice.lastIndexOf(sep);
      if (idx > maxLen * 0.35 && idx > splitIdx) {
        splitIdx = idx + sep.length;
      }
    }

    if (splitIdx === -1) {
      const spaceIdx = slice.lastIndexOf(' ');
      splitIdx = spaceIdx > 20 ? spaceIdx : maxLen;
    }

    chunks.push(remaining.slice(0, splitIdx).trim());
    remaining = remaining.slice(splitIdx).trim();
  }

  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

/**
 * Automatic FREE Fallback: Google Translate Free TTS (no API key required).
 */
export async function synthesizeGoogleFreeTts(
  text: string,
  outMp3Path: string,
  workDir: string,
  filePrefix = 'gtts',
  targetLang: TargetLanguageCode = 'ka',
): Promise<void> {
  const parts = splitTextForGoogleTts(stripInlinePauseTags(text), 175);
  if (parts.length === 0) {
    throw new Error('გახმოვანების ტექსტი ცარიელია.');
  }

  const gttsCode = getTargetLanguageSpec(targetLang).gttsCode;
  const partPaths: string[] = [];

  try {
    for (let i = 0; i < parts.length; i++) {
      const encoded = encodeURIComponent(parts[i]);
      const url = `https://translate.google.com/translate_tts?ie=UTF-8&tl=${encodeURIComponent(gttsCode)}&client=tw-ob&q=${encoded}`;

      let audioBuf: Buffer | null = null;
      let lastErr: unknown;

      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const res = await fetch(url, {
            signal: AbortSignal.timeout(15_000),
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
              Referer: 'https://translate.google.com/',
            },
          });
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          const arr = await res.arrayBuffer();
          const buf = Buffer.from(arr);
          if (buf.length < 128) throw new Error('ცარიელი MP3 პასუხი');
          audioBuf = buf;
          break;
        } catch (err) {
          lastErr = err;
          if (attempt < 2) await new Promise((r) => setTimeout(r, 400));
        }
      }

      if (!audioBuf) {
        throw new Error(
          `Google უფასო TTS ვერ შესრულდა: ${lastErr instanceof Error ? lastErr.message : 'ქსელის შეცდომა'}`,
        );
      }

      const partPath = path.join(workDir, `${filePrefix}_part_${i}.mp3`);
      fs.writeFileSync(partPath, audioBuf);
      partPaths.push(partPath);
    }

    if (partPaths.length === 1) {
      fs.copyFileSync(partPaths[0], outMp3Path);
    } else {
      const listPath = path.join(workDir, `${filePrefix}_concat.txt`);
      const listBody = partPaths
        .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
        .join('\n');
      fs.writeFileSync(listPath, listBody, 'utf8');
      await runFfmpeg([
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        listPath,
        '-ar',
        '24000',
        '-ac',
        '1',
        '-b:a',
        '96k',
        outMp3Path,
      ]);
      fs.rmSync(listPath, { force: true });
    }
  } finally {
    for (const p of partPaths) {
      fs.rmSync(p, { force: true });
    }
  }
}

export async function synthesizeGeminiTtsToMp3(
  text: string,
  outMp3Path: string,
  voice: string,
  workDir: string,
  filePrefix = 'gemtts',
  targetLang: TargetLanguageCode = 'ka',
): Promise<void> {
  const wavBuf = await synthesizeGeminiAudioWav(stripInlinePauseTags(text), voice, targetLang);
  const tmpWav = path.join(workDir, `${filePrefix}_raw.wav`);
  try {
    fs.writeFileSync(tmpWav, wavBuf);
    await encodeWavToMp3(tmpWav, outMp3Path);
  } finally {
    fs.rmSync(tmpWav, { force: true });
  }
}

export interface SynthesizeOptions {
  text: string;
  outMp3Path: string;
  workDir: string;
  ttsEngine: TtsEngine;
  voice: string;
  rate: number;
  pitch: number;
  targetLang?: TargetLanguageCode;
  edgeSettings?: Partial<EdgeChannelSettings>;
  elevenLabsApiKey?: string;
  elevenLabsSettings?: Partial<ElevenLabsChannelSettings>;
  segmentLabel?: string;
  onLog?: (msg: string) => void;
}

/**
 * Synthesizes a single phrase using the chosen engine, with automatic Edge -> Google Free TTS fallback.
 */
export async function synthesizeWithFallback(
  opts: SynthesizeOptions,
): Promise<{ engineUsed: string }> {
  const prefix = `seg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const targetLang: TargetLanguageCode = opts.targetLang || 'ka';

  if (opts.ttsEngine === 'gtts') {
    if (!isGttsSupported(targetLang)) {
      opts.onLog?.(
        `${opts.segmentLabel ? `${opts.segmentLabel}: ` : ''}Google უფასო TTS არ უჭერს მხარს ქართულ ენას — ავტომატურად ირთვება უფასო Edge Neural (${opts.voice})...`,
      );
      await synthesizeEdgeTts(
        opts.text,
        opts.outMp3Path,
        opts.voice,
        opts.rate,
        opts.pitch,
        targetLang,
        opts.edgeSettings,
        opts.workDir,
      );
      return { engineUsed: `Edge Neural (${opts.voice})` };
    }
    try {
      await synthesizeGoogleFreeTts(opts.text, opts.outMp3Path, opts.workDir, prefix, targetLang);
      return { engineUsed: `Google უფასო TTS (${targetLang.toUpperCase()})` };
    } catch (gttsErr) {
      const errText = gttsErr instanceof Error ? gttsErr.message : 'უცნობი შეცდომა';
      opts.onLog?.(
        `${opts.segmentLabel ? `${opts.segmentLabel}: ` : ''}Google უფასო TTS შეფერხდა (${errText}) — ავტომატურად გადართვა Edge Neural-ზე...`,
      );
      await synthesizeEdgeTts(
        opts.text,
        opts.outMp3Path,
        opts.voice,
        opts.rate,
        opts.pitch,
        targetLang,
        opts.edgeSettings,
        opts.workDir,
      );
      return { engineUsed: `Edge Neural (${opts.voice})` };
    }
  }

  if (opts.ttsEngine === 'gemini') {
    await synthesizeGeminiTtsToMp3(
      opts.text,
      opts.outMp3Path,
      opts.voice,
      opts.workDir,
      prefix,
      targetLang,
    );
    return { engineUsed: `Gemini 3.8 TTS (${opts.voice})` };
  }

  if (opts.ttsEngine === 'elevenlabs') {
    const { modelId } = await synthesizeElevenLabsTts({
      apiKey: opts.elevenLabsApiKey || '',
      text: stripInlinePauseTags(opts.text),
      voiceId: opts.voice,
      outMp3Path: opts.outMp3Path,
      settings: opts.elevenLabsSettings,
      targetLang,
    });
    const voiceLabel = opts.elevenLabsSettings?.voiceName || opts.voice.slice(0, 12);
    return { engineUsed: `ElevenLabs ${modelId} (${voiceLabel})` };
  }

  // Primary Default: Edge Neural TTS with automatic free Google Translate fallback (when language is supported)
  try {
    await synthesizeEdgeTts(
      opts.text,
      opts.outMp3Path,
      opts.voice,
      opts.rate,
      opts.pitch,
      targetLang,
      opts.edgeSettings,
      opts.workDir,
    );
    return { engineUsed: `Edge Neural (${opts.voice})` };
  } catch (edgeErr) {
    const errText = edgeErr instanceof Error ? edgeErr.message : 'უცნობი შეცდომა';
    if (!isGttsSupported(targetLang)) {
      throw new Error(
        `${errText} (Google უფასო TTS ქართულ ენას არ უჭერს მხარს — გთხოვთ სცადოთ ხელახლა).`,
      );
    }
    opts.onLog?.(
      `${opts.segmentLabel ? `${opts.segmentLabel}: ` : ''}Edge Neural TTS შეფერხდა (${errText}) — ავტომატურად გადართვა Google უფასო TTS-ზე...`,
    );
    await synthesizeGoogleFreeTts(opts.text, opts.outMp3Path, opts.workDir, prefix, targetLang);
    return { engineUsed: `Google უფასო TTS (${targetLang.toUpperCase()})` };
  }
}

/**
 * Runs async workers with bounded concurrency (default 2) to prevent Edge WebSocket throttling.
 */
export async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;

  async function next(): Promise<void> {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const runners = Array.from({ length: Math.min(concurrency, items.length) }, () => next());
  await Promise.all(runners);
  return results;
}
