import type { TtsMixSettings } from '../components/StepTtsMixCard';
import {
  DEFAULT_SPEAKER_CHANNELS,
  createDefaultEdgeSettings,
  createDefaultElevenLabsSettings,
  getTargetLanguageSpec,
  isValidTargetLanguage,
  remapChannelsToTargetLanguage,
  sanitizeEdgeSettings,
  type AudioFlowMode,
  type AudioInputFormat,
  type AudioTimingMode,
  type DurationFitMeasureMode,
  type MasteringPresetId,
  type MixMode,
  type PrepareMode,
  type SpeakerChannel,
  type TargetLanguageCode,
  type TtsEngine,
  type VoiceAcousticProfile,
  type VoiceProfileId,
  type VoiceSourceMode,
  type WatermarkPosition,
} from '../shared/dubsync';

const LOCAL_STUDIO_PREFS_KEY = 'dubsync_ka_studio_preferences_v1';
const CLOUD_DEBOUNCE_MS = 1800;

export interface VideoStudioPreferences {
  settings: TtsMixSettings;
  speakerChannels: SpeakerChannel[];
}

export interface AudioDubStudioPreferences {
  prepareMode: PrepareMode;
  sourceLang: string;
  aiModel: string;
  defaultTtsEngine: TtsEngine;
  speakerChannels: SpeakerChannel[];
  selectedChannelId: string;
  mixMode: MixMode;
  musicVolume: number;
  vocalSuppression: number;
  audioFlowMode: AudioFlowMode;
  maxPauseSec: number;
  trimInternalPauses: boolean;
  maxAtempo: number;
  minGap: number;
  strictSync: boolean;
  masteringPreset: MasteringPresetId;
}

export interface JsonAudioStudioPreferences {
  inputFormat: AudioInputFormat;
  speakerChannels: SpeakerChannel[];
  selectedChannelId: string;
  timingMode: AudioTimingMode;
  pauseBetweenMs: number;
  globalSpeed: number;
  trimInternalPauses: boolean;
  maxAtempo: number;
  masteringPreset: MasteringPresetId;
  musicVolume: number;
}

export interface StudioPreferencesSnapshot {
  version: 1;
  updatedAtMs: number;
  targetLang?: TargetLanguageCode;
  video?: VideoStudioPreferences;
  audioDub?: AudioDubStudioPreferences;
  jsonAudio?: JsonAudioStudioPreferences;
}

type CloudPreferencesWriter = (uid: string, snapshot: StudioPreferencesSnapshot) => Promise<void>;
type HydrationListener = (snapshot: StudioPreferencesSnapshot) => void;

const hydrationListeners = new Set<HydrationListener>();

let activeCloudUid: string | null = null;
let activeCloudWriter: CloudPreferencesWriter | null = null;
let cloudSyncTimer: number | null = null;
let pendingCloudSnapshot: StudioPreferencesSnapshot | null = null;
let lastSyncedFingerprint = '';

function clampNum(val: unknown, min: number, max: number, fallback: number, decimals?: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(min, Math.min(max, n));
  return typeof decimals === 'number' ? Number(clamped.toFixed(decimals)) : clamped;
}

function sanitizeVoiceProfile(val: unknown): VoiceProfileId | undefined {
  if (
    val === 'man' ||
    val === 'woman' ||
    val === 'child' ||
    val === 'old_man' ||
    val === 'old_woman' ||
    val === 'young_man' ||
    val === 'young_woman' ||
    val === 'narrator'
  ) {
    return val;
  }
  return undefined;
}

function sanitizeTtsEngine(val: unknown): TtsEngine {
  return val === 'gtts' || val === 'gemini' || val === 'elevenlabs' ? val : 'edge';
}

function sanitizeMixMode(val: unknown): MixMode {
  return val === 'pure_georgian' || val === 'custom_bg_or_ai' || val === 'duck_original'
    ? val
    : 'keep_music_free';
}

function sanitizeMasteringPreset(val: unknown): MasteringPresetId {
  return val === 'raw_none' ||
    val === 'reels_punch' ||
    val === 'podcast_warm' ||
    val === 'broadcast_14'
    ? val
    : 'broadcast_14';
}

function sanitizeAudioFlowMode(val: unknown): AudioFlowMode {
  return val === 'continuous' || val === 'original' || val === 'cap_pauses' ? val : 'cap_pauses';
}

function sanitizeTimingMode(val: unknown): AudioTimingMode {
  return val === 'timecoded' || val === 'sequential' ? val : 'sequential';
}

function sanitizePrepareMode(val: unknown): PrepareMode {
  return val === 'ai_auto' || val === 'personal_voice' || val === 'json_direct'
    ? val
    : 'json_direct';
}

function sanitizeInputFormat(val: unknown): AudioInputFormat {
  return val === 'auto' || val === 'json' || val === 'plain_text' ? val : 'auto';
}

function sanitizeDurationFitMeasureMode(val: unknown): DurationFitMeasureMode {
  return val === 'fast_chars' || val === 'active_tts' || val === 'edge_tts' ? val : 'edge_tts';
}

function sanitizeVoiceSourceMode(val: unknown): VoiceSourceMode {
  return val === 'personal_track' || val === 'segments' ? val : 'segments';
}

function sanitizeWatermarkPosition(val: unknown): WatermarkPosition {
  return val === 'top_left' ||
    val === 'top_right' ||
    val === 'bottom_left' ||
    val === 'bottom_right'
    ? val
    : 'top_right';
}

function sanitizeCustomVoiceProfile(raw: unknown): VoiceAcousticProfile | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  return {
    estimatedPitchHz: clampNum(r.estimatedPitchHz, 50, 500, 140, 1),
    brightness:
      r.brightness === 'warm' || r.brightness === 'bright' ? r.brightness : 'balanced',
    suggestedBaseVoice:
      r.suggestedBaseVoice === 'ka-GE-EkaNeural' ? 'ka-GE-EkaNeural' : 'ka-GE-GiorgiNeural',
    formantShift: clampNum(r.formantShift, 0.7, 1.4, 1.0, 3),
    pitchOffsetHz: clampNum(r.pitchOffsetHz, -40, 40, 0, 1),
    rateOffsetPct: clampNum(r.rateOffsetPct, -30, 30, 0, 1),
    eqFilter: String(r.eqFilter || '').slice(0, 260),
  };
}

export function sanitizeSpeakerChannelsForPreferences(
  channels: unknown,
  fallbackCount: number,
  targetLang: TargetLanguageCode = 'ka',
): SpeakerChannel[] {
  if (!Array.isArray(channels) || channels.length === 0) {
    return remapChannelsToTargetLanguage(
      DEFAULT_SPEAKER_CHANNELS.slice(0, fallbackCount),
      targetLang,
    );
  }
  return channels.slice(0, 6).map((raw, idx) => {
    const c = (raw && typeof raw === 'object' ? raw : {}) as Partial<SpeakerChannel>;
    const vp = sanitizeVoiceProfile(c.voiceProfile);
    const engine = sanitizeTtsEngine(c.ttsEngine);
    const baseEl = createDefaultElevenLabsSettings(targetLang);
    return {
      id: String(c.id || `ch${idx + 1}`).slice(0, 16),
      name: String(c.name || `დიქტორი ${idx + 1}`).slice(0, 60),
      color: String(c.color || '#d4a853').slice(0, 24),
      ...(vp ? { voiceProfile: vp } : {}),
      ttsEngine: engine,
      voice: String(c.voice || getTargetLanguageSpec(targetLang).maleEdgeVoice).slice(0, 80),
      rate: Math.round(clampNum(c.rate, -50, 100, 0)),
      pitch: Math.round(clampNum(c.pitch, -50, 50, 0)),
      volume: clampNum(c.volume, 0.5, 1.4, 1.0, 2),
      muted: Boolean(c.muted),
      solo: Boolean(c.solo),
      ...(c.edge ? { edge: sanitizeEdgeSettings(c.edge) } : {}),
      ...(c.elevenLabs
        ? {
            elevenLabs: {
              modelId:
                c.elevenLabs.modelId === 'eleven_multilingual_v2' ||
                c.elevenLabs.modelId === 'eleven_flash_v2_5' ||
                c.elevenLabs.modelId === 'eleven_turbo_v2_5' ||
                c.elevenLabs.modelId === 'eleven_v3'
                  ? c.elevenLabs.modelId
                  : baseEl.modelId,
              stability: clampNum(c.elevenLabs.stability, 0, 1, 0.5, 2),
              similarityBoost: clampNum(c.elevenLabs.similarityBoost, 0, 1, 0.75, 2),
              style: clampNum(c.elevenLabs.style, 0, 1, 0, 2),
              useSpeakerBoost: c.elevenLabs.useSpeakerBoost !== false,
              speed: clampNum(c.elevenLabs.speed, 0.7, 1.2, 1.0, 2),
              ...(c.elevenLabs.voiceName
                ? { voiceName: String(c.elevenLabs.voiceName).slice(0, 80) }
                : {}),
            },
          }
        : {}),
      ...(c.customVoiceId ? { customVoiceId: String(c.customVoiceId).slice(0, 80) } : {}),
      ...(c.customVoiceProfile
        ? { customVoiceProfile: sanitizeCustomVoiceProfile(c.customVoiceProfile) }
        : {}),
    };
  });
}

export function createFactoryVideoPreferences(
  targetLang: TargetLanguageCode = 'ka',
): VideoStudioPreferences {
  const spec = getTargetLanguageSpec(targetLang);
  return {
    settings: {
      ttsEngine: 'edge',
      voice: spec.maleEdgeVoice,
      rate: 0,
      pitch: 0,
      mixMode: 'keep_music_free',
      musicVolume: 0.5,
      vocalSuppression: 0.03,
      maxAtempo: 1.45,
      minGap: 0.08,
      aiFitDuration: false,
      aiFitMeasureMode: 'edge_tts',
      strictSync: true,
      embedSubtitles: true,
      masteringPreset: 'broadcast_14',
      voiceSourceMode: 'segments',
      personalVoiceOffsetSec: 0,
      personalVoiceVolume: 1.0,
      personalVoiceDenoise: true,
      personalVoiceNormalize: true,
      watermarkPosition: 'top_right',
      watermarkOpacity: 0.85,
      watermarkScale: 0.13,
    },
    speakerChannels: remapChannelsToTargetLanguage(
      DEFAULT_SPEAKER_CHANNELS.slice(0, 2).map((ch) => ({
        ...ch,
        edge: createDefaultEdgeSettings(),
      })),
      targetLang,
    ),
  };
}

export function createFactoryAudioDubPreferences(
  targetLang: TargetLanguageCode = 'ka',
): AudioDubStudioPreferences {
  return {
    prepareMode: 'json_direct',
    sourceLang: 'auto',
    aiModel: 'gemini-2.5-flash',
    defaultTtsEngine: 'edge',
    speakerChannels: remapChannelsToTargetLanguage(
      DEFAULT_SPEAKER_CHANNELS.slice(0, 4).map((ch) => ({
        ...ch,
        edge: createDefaultEdgeSettings(),
      })),
      targetLang,
    ),
    selectedChannelId: 'ch1',
    mixMode: 'keep_music_free',
    musicVolume: 0.55,
    vocalSuppression: 0.05,
    audioFlowMode: 'cap_pauses',
    maxPauseSec: 0.9,
    trimInternalPauses: true,
    maxAtempo: 1.45,
    minGap: 0.08,
    strictSync: true,
    masteringPreset: 'broadcast_14',
  };
}

export function createFactoryJsonAudioPreferences(
  targetLang: TargetLanguageCode = 'ka',
): JsonAudioStudioPreferences {
  return {
    inputFormat: 'auto',
    speakerChannels: remapChannelsToTargetLanguage(
      DEFAULT_SPEAKER_CHANNELS.slice(0, 4).map((ch) => ({
        ...ch,
        edge: createDefaultEdgeSettings(),
      })),
      targetLang,
    ),
    selectedChannelId: 'ch1',
    timingMode: 'sequential',
    pauseBetweenMs: 400,
    globalSpeed: 0,
    trimInternalPauses: true,
    maxAtempo: 1.3,
    masteringPreset: 'broadcast_14',
    musicVolume: 0.2,
  };
}

function sanitizeVideoPreferences(
  raw: unknown,
  targetLang: TargetLanguageCode,
): VideoStudioPreferences | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Partial<VideoStudioPreferences>;
  const defaults = createFactoryVideoPreferences(targetLang);
  const s = (r.settings && typeof r.settings === 'object' ? r.settings : {}) as Partial<TtsMixSettings>;
  return {
    settings: {
      ttsEngine: sanitizeTtsEngine(s.ttsEngine),
      voice: String(s.voice || defaults.settings.voice).slice(0, 80),
      rate: Math.round(clampNum(s.rate, -50, 100, defaults.settings.rate)),
      pitch: Math.round(clampNum(s.pitch, -50, 50, defaults.settings.pitch)),
      mixMode: sanitizeMixMode(s.mixMode),
      musicVolume: clampNum(s.musicVolume, 0.05, 1.0, defaults.settings.musicVolume, 2),
      vocalSuppression: clampNum(s.vocalSuppression, 0.01, 0.25, defaults.settings.vocalSuppression, 3),
      maxAtempo: clampNum(s.maxAtempo, 1.0, 1.6, defaults.settings.maxAtempo, 2),
      minGap: clampNum(s.minGap, 0, 0.5, defaults.settings.minGap, 2),
      aiFitDuration: Boolean(s.aiFitDuration ?? defaults.settings.aiFitDuration),
      aiFitMeasureMode: sanitizeDurationFitMeasureMode(s.aiFitMeasureMode),
      strictSync: Boolean(s.strictSync ?? defaults.settings.strictSync),
      embedSubtitles: Boolean(s.embedSubtitles ?? defaults.settings.embedSubtitles),
      masteringPreset: sanitizeMasteringPreset(s.masteringPreset),
      voiceSourceMode: sanitizeVoiceSourceMode(s.voiceSourceMode),
      personalVoiceOffsetSec: clampNum(s.personalVoiceOffsetSec, -60, 60, 0, 2),
      personalVoiceVolume: clampNum(s.personalVoiceVolume, 0.2, 2.0, 1.0, 2),
      personalVoiceDenoise: Boolean(s.personalVoiceDenoise ?? true),
      personalVoiceNormalize: Boolean(s.personalVoiceNormalize ?? true),
      watermarkPosition: sanitizeWatermarkPosition(s.watermarkPosition),
      watermarkOpacity: clampNum(s.watermarkOpacity, 0.1, 1.0, 0.85, 2),
      watermarkScale: clampNum(s.watermarkScale, 0.05, 0.4, 0.13, 2),
    },
    speakerChannels: sanitizeSpeakerChannelsForPreferences(r.speakerChannels, 2, targetLang),
  };
}

function sanitizeAudioDubPreferences(
  raw: unknown,
  targetLang: TargetLanguageCode,
): AudioDubStudioPreferences | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Partial<AudioDubStudioPreferences>;
  const defaults = createFactoryAudioDubPreferences(targetLang);
  const channels = sanitizeSpeakerChannelsForPreferences(r.speakerChannels, 4, targetLang);
  const selectedId =
    typeof r.selectedChannelId === 'string' && channels.some((c) => c.id === r.selectedChannelId)
      ? r.selectedChannelId
      : channels[0]?.id || 'ch1';
  return {
    prepareMode: sanitizePrepareMode(r.prepareMode),
    sourceLang: String(r.sourceLang || defaults.sourceLang).slice(0, 16),
    aiModel: String(r.aiModel || defaults.aiModel).slice(0, 64),
    defaultTtsEngine: sanitizeTtsEngine(r.defaultTtsEngine),
    speakerChannels: channels,
    selectedChannelId: selectedId,
    mixMode: sanitizeMixMode(r.mixMode),
    musicVolume: clampNum(r.musicVolume, 0.05, 1.0, defaults.musicVolume, 2),
    vocalSuppression: clampNum(r.vocalSuppression, 0.01, 0.25, defaults.vocalSuppression, 3),
    audioFlowMode: sanitizeAudioFlowMode(r.audioFlowMode),
    maxPauseSec: clampNum(r.maxPauseSec, 0.1, 5.0, defaults.maxPauseSec, 2),
    trimInternalPauses: Boolean(r.trimInternalPauses ?? defaults.trimInternalPauses),
    maxAtempo: clampNum(r.maxAtempo, 1.0, 1.6, defaults.maxAtempo, 2),
    minGap: clampNum(r.minGap, 0, 0.5, defaults.minGap, 2),
    strictSync: Boolean(r.strictSync ?? defaults.strictSync),
    masteringPreset: sanitizeMasteringPreset(r.masteringPreset),
  };
}

function sanitizeJsonAudioPreferences(
  raw: unknown,
  targetLang: TargetLanguageCode,
): JsonAudioStudioPreferences | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Partial<JsonAudioStudioPreferences>;
  const defaults = createFactoryJsonAudioPreferences(targetLang);
  const channels = sanitizeSpeakerChannelsForPreferences(r.speakerChannels, 4, targetLang);
  const selectedId =
    typeof r.selectedChannelId === 'string' && channels.some((c) => c.id === r.selectedChannelId)
      ? r.selectedChannelId
      : channels[0]?.id || 'ch1';
  return {
    inputFormat: sanitizeInputFormat(r.inputFormat),
    speakerChannels: channels,
    selectedChannelId: selectedId,
    timingMode: sanitizeTimingMode(r.timingMode),
    pauseBetweenMs: Math.round(clampNum(r.pauseBetweenMs, 0, 3000, defaults.pauseBetweenMs)),
    globalSpeed: Math.round(clampNum(r.globalSpeed, -50, 100, defaults.globalSpeed)),
    trimInternalPauses: Boolean(r.trimInternalPauses ?? defaults.trimInternalPauses),
    maxAtempo: clampNum(r.maxAtempo, 1.0, 1.6, defaults.maxAtempo, 2),
    masteringPreset: sanitizeMasteringPreset(r.masteringPreset),
    musicVolume: clampNum(r.musicVolume, 0.0, 1.0, defaults.musicVolume, 2),
  };
}

export function sanitizeStudioPreferencesSnapshot(raw: unknown): StudioPreferencesSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<StudioPreferencesSnapshot>;
  const lang: TargetLanguageCode = isValidTargetLanguage(r.targetLang) ? r.targetLang : 'ka';
  const video = sanitizeVideoPreferences(r.video, lang);
  const audioDub = sanitizeAudioDubPreferences(r.audioDub, lang);
  const jsonAudio = sanitizeJsonAudioPreferences(r.jsonAudio, lang);
  const updatedAtMs =
    typeof r.updatedAtMs === 'number' && Number.isFinite(r.updatedAtMs) && r.updatedAtMs >= 0
      ? Math.min(9999999999999, Math.round(r.updatedAtMs))
      : 0;

  return {
    version: 1,
    updatedAtMs,
    ...(isValidTargetLanguage(r.targetLang) ? { targetLang: r.targetLang } : {}),
    ...(video ? { video } : {}),
    ...(audioDub ? { audioDub } : {}),
    ...(jsonAudio ? { jsonAudio } : {}),
  };
}

function fingerprintSnapshot(snap: StudioPreferencesSnapshot): string {
  return JSON.stringify({
    targetLang: snap.targetLang,
    video: snap.video,
    audioDub: snap.audioDub,
    jsonAudio: snap.jsonAudio,
  });
}

export function loadLocalStudioPreferences(): StudioPreferencesSnapshot | null {
  try {
    const raw = window.localStorage.getItem(LOCAL_STUDIO_PREFS_KEY);
    if (!raw) return null;
    return sanitizeStudioPreferencesSnapshot(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveLocalStudioPreferences(snapshot: StudioPreferencesSnapshot): void {
  try {
    window.localStorage.setItem(LOCAL_STUDIO_PREFS_KEY, JSON.stringify(snapshot));
  } catch {
    // ignore storage quota error
  }
}

export function subscribeStudioPreferencesHydrated(listener: HydrationListener): () => void {
  hydrationListeners.add(listener);
  return () => {
    hydrationListeners.delete(listener);
  };
}

function emitHydration(snapshot: StudioPreferencesSnapshot): void {
  for (const listener of hydrationListeners) {
    try {
      listener(snapshot);
    } catch {
      // keep other listeners resilient
    }
  }
}

export function setStudioPreferencesCloudSyncTarget(
  uid: string | null,
  writer: CloudPreferencesWriter | null,
): void {
  if (cloudSyncTimer !== null) {
    window.clearTimeout(cloudSyncTimer);
    cloudSyncTimer = null;
  }
  activeCloudUid = uid;
  activeCloudWriter = writer;
  pendingCloudSnapshot = null;
  if (!uid) {
    lastSyncedFingerprint = '';
  }
}

async function performCloudWrite(snapshot: StudioPreferencesSnapshot): Promise<void> {
  if (!activeCloudUid || !activeCloudWriter) return;
  const fp = fingerprintSnapshot(snapshot);
  if (fp === lastSyncedFingerprint) return;
  const uid = activeCloudUid;
  const writer = activeCloudWriter;
  lastSyncedFingerprint = fp;
  try {
    await writer(uid, snapshot);
  } catch {
    // Reset fingerprint so next change or render retries cleanly
    if (lastSyncedFingerprint === fp) {
      lastSyncedFingerprint = '';
    }
  }
}

export function flushStudioPreferencesCloudSync(): void {
  if (cloudSyncTimer !== null) {
    window.clearTimeout(cloudSyncTimer);
    cloudSyncTimer = null;
  }
  const snap = pendingCloudSnapshot || loadLocalStudioPreferences();
  pendingCloudSnapshot = null;
  if (snap) {
    void performCloudWrite(snap);
  }
}

export function updateStudioPreferences(
  patch: Partial<Omit<StudioPreferencesSnapshot, 'version' | 'updatedAtMs'>>,
  options?: { immediateCloud?: boolean },
): StudioPreferencesSnapshot {
  const existing = loadLocalStudioPreferences() || {
    version: 1 as const,
    updatedAtMs: 0,
  };

  const mergedRaw: StudioPreferencesSnapshot = {
    ...existing,
    ...patch,
    version: 1,
    updatedAtMs: existing.updatedAtMs,
  };

  const sanitized = sanitizeStudioPreferencesSnapshot(mergedRaw) || {
    version: 1 as const,
    updatedAtMs: Date.now(),
  };

  const prevFp = fingerprintSnapshot(existing);
  const nextFp = fingerprintSnapshot(sanitized);

  if (prevFp === nextFp) {
    if (options?.immediateCloud && activeCloudUid && activeCloudWriter && nextFp !== lastSyncedFingerprint) {
      const toFlush = { ...sanitized, updatedAtMs: sanitized.updatedAtMs || Date.now() };
      pendingCloudSnapshot = null;
      if (cloudSyncTimer !== null) {
        window.clearTimeout(cloudSyncTimer);
        cloudSyncTimer = null;
      }
      void performCloudWrite(toFlush);
    }
    return existing;
  }

  const nextSnapshot: StudioPreferencesSnapshot = {
    ...sanitized,
    updatedAtMs: Date.now(),
  };

  saveLocalStudioPreferences(nextSnapshot);

  if (activeCloudUid && activeCloudWriter) {
    if (options?.immediateCloud) {
      if (cloudSyncTimer !== null) {
        window.clearTimeout(cloudSyncTimer);
        cloudSyncTimer = null;
      }
      pendingCloudSnapshot = null;
      void performCloudWrite(nextSnapshot);
    } else {
      pendingCloudSnapshot = nextSnapshot;
      if (cloudSyncTimer !== null) {
        window.clearTimeout(cloudSyncTimer);
      }
      cloudSyncTimer = window.setTimeout(() => {
        cloudSyncTimer = null;
        const latest = pendingCloudSnapshot;
        pendingCloudSnapshot = null;
        if (latest) {
          void performCloudWrite(latest);
        }
      }, CLOUD_DEBOUNCE_MS);
    }
  }

  return nextSnapshot;
}

export function reconcileCloudStudioPreferences(
  cloudSnapshot: StudioPreferencesSnapshot | null,
): StudioPreferencesSnapshot | null {
  const localSnapshot = loadLocalStudioPreferences();
  const cleanCloud = cloudSnapshot ? sanitizeStudioPreferencesSnapshot(cloudSnapshot) : null;

  const hasLocalContent = Boolean(
    localSnapshot &&
      (localSnapshot.video || localSnapshot.audioDub || localSnapshot.jsonAudio || localSnapshot.targetLang),
  );
  const hasCloudContent = Boolean(
    cleanCloud &&
      (cleanCloud.video || cleanCloud.audioDub || cleanCloud.jsonAudio || cleanCloud.targetLang),
  );

  if (hasCloudContent && cleanCloud && (!hasLocalContent || cleanCloud.updatedAtMs >= (localSnapshot?.updatedAtMs || 0))) {
    // Merge any locally present sections that don't exist in cloud yet, while cloud wins on overlapping sections
    const merged: StudioPreferencesSnapshot = {
      ...(localSnapshot?.targetLang ? { targetLang: localSnapshot.targetLang } : {}),
      ...(localSnapshot?.video ? { video: localSnapshot.video } : {}),
      ...(localSnapshot?.audioDub ? { audioDub: localSnapshot.audioDub } : {}),
      ...(localSnapshot?.jsonAudio ? { jsonAudio: localSnapshot.jsonAudio } : {}),
      ...cleanCloud,
      version: 1,
      updatedAtMs: cleanCloud.updatedAtMs,
    };
    saveLocalStudioPreferences(merged);
    lastSyncedFingerprint = fingerprintSnapshot(merged);
    emitHydration(merged);
    return merged;
  }

  if (hasLocalContent && localSnapshot) {
    // Local is newer than cloud (or cloud has no doc yet): push local once to cloud
    const toPush: StudioPreferencesSnapshot = {
      ...localSnapshot,
      updatedAtMs: localSnapshot.updatedAtMs || Date.now(),
    };
    void performCloudWrite(toPush);
    return toPush;
  }

  return null;
}
