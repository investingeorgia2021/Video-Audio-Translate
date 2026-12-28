import {
  Gauge,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Sliders,
  Sparkles,
  Square,
  Timer,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  EDGE_DELIVERY_PRESETS,
  TARGET_LANGUAGES,
  createDefaultEdgeSettings,
  getTargetLanguageSpec,
  insertInlinePauseTag,
  sanitizeEdgeSettings,
  type EdgeChannelSettings,
  type EdgeDeliveryPreset,
  type GlossaryRule,
  type SpeakerChannel,
  type TargetLanguageCode,
  type UiLanguageCode,
} from '../shared/dubsync';

interface EdgeChannelPanelProps {
  channel: SpeakerChannel;
  targetLang: TargetLanguageCode;
  uiLang?: UiLanguageCode;
  glossaryRules?: GlossaryRule[];
  onChangeChannel: (patch: Partial<SpeakerChannel>) => void;
}

const LABELS = {
  ka: {
    title: 'Edge Neural საკონტროლო პანელი',
    freeBadge: 'უფასო · ლიმიტის გარეშე',
    reset: 'განულება',
    presetsTitle: 'სწრაფი სტილის პრესეტები',
    voiceLabel: 'Edge Neural ხმა',
    currentLangGroup: 'არჩეული ენის ხმები',
    otherLangsGroup: 'სხვა ენების Edge Neural ხმები',
    qualityLabel: 'აუდიოს ბიტრეიტი',
    q96: '96 kbps · სტუდიური',
    q48: '48 kbps · სწრაფი',
    rateLabel: 'სიჩქარე (Rate)',
    pitchLabel: 'ტონალობა (Pitch)',
    edgeVolLabel: 'Edge ხმამაღლობა (Prosody)',
    mixVolLabel: 'არხის მიქსის დონე',
    muted: 'გამორთულია',
    audible: 'აქტიურია',
    pauseSectionTitle: 'პაუზების მართვა Edge-ზე',
    commaPause: 'მძიმე / ტირე (, ; —)',
    sentencePause: 'წინადადების ბოლო (. ! ? …)',
    pauseOff: 'გამორთული',
    pauseNatural: 'ბუნებრივი',
    pauseDeep: 'ღრმა',
    pauseHint:
      'ფრაზის შიგნით პაუზისთვის ჩასვით [პაუზა 0.5წმ] — სუბტიტრებიდან ტეგი ავტომატურად იწმინდება.',
    auditionTitle: 'ცოცხალი მოსმენა (პაუზებით და პარამეტრებით)',
    listen: 'მოსმენა',
    stop: 'გაჩერება',
    loading: 'სინთეზი...',
    insertPause: 'პაუზა:',
    customTagActive: 'მორგებული',
  },
  en: {
    title: 'Edge Neural Control Panel',
    freeBadge: 'Free · Unlimited',
    reset: 'Reset',
    presetsTitle: 'Quick Delivery Presets',
    voiceLabel: 'Edge Neural Voice',
    currentLangGroup: 'Selected Language Voices',
    otherLangsGroup: 'Other Edge Neural Voices',
    qualityLabel: 'Audio Bitrate',
    q96: '96 kbps · Studio',
    q48: '48 kbps · Fast',
    rateLabel: 'Speed (Rate)',
    pitchLabel: 'Pitch',
    edgeVolLabel: 'Edge Prosody Volume',
    mixVolLabel: 'Channel Mix Level',
    muted: 'Muted',
    audible: 'Active',
    pauseSectionTitle: 'Edge Pause Controls',
    commaPause: 'Comma / Dash (, ; —)',
    sentencePause: 'Sentence End (. ! ? …)',
    pauseOff: 'Off',
    pauseNatural: 'Natural',
    pauseDeep: 'Deep',
    pauseHint:
      'Insert [პაუზა 0.5წმ] or [pause 0.5s] inside any phrase — tags are auto-stripped from subtitles.',
    auditionTitle: 'Live Audition (with Pauses & Prosody)',
    listen: 'Listen',
    stop: 'Stop',
    loading: 'Synthesizing...',
    insertPause: 'Pause:',
    customTagActive: 'Custom',
  },
  ru: {
    title: 'Панель управления Edge Neural',
    freeBadge: 'Бесплатно · Без лимитов',
    reset: 'Сброс',
    presetsTitle: 'Быстрые пресеты стиля',
    voiceLabel: 'Голос Edge Neural',
    currentLangGroup: 'Голоса выбранного языка',
    otherLangsGroup: 'Другие голоса Edge Neural',
    qualityLabel: 'Битрейт аудио',
    q96: '96 kbps · Студия',
    q48: '48 kbps · Быстрый',
    rateLabel: 'Скорость (Rate)',
    pitchLabel: 'Тон (Pitch)',
    edgeVolLabel: 'Громкость Edge (Prosody)',
    mixVolLabel: 'Уровень канала в миксе',
    muted: 'Выкл.',
    audible: 'Активен',
    pauseSectionTitle: 'Управление паузами Edge',
    commaPause: 'Запятая / тире (, ; —)',
    sentencePause: 'Конец предложения (. ! ? …)',
    pauseOff: 'Выкл.',
    pauseNatural: 'Естеств.',
    pauseDeep: 'Глубокие',
    pauseHint:
      'Вставьте [პაუზა 0.5წმ] или [pause 0.5s] внутри фразы — из субтитров теги удаляются автоматически.',
    auditionTitle: 'Живое прослушивание (с паузами)',
    listen: 'Слушать',
    stop: 'Стоп',
    loading: 'Синтез...',
    insertPause: 'Пауза:',
    customTagActive: 'Свой',
  },
} as const;

export function EdgeChannelPanel({
  channel,
  targetLang,
  uiLang = 'ka',
  glossaryRules,
  onChangeChannel,
}: EdgeChannelPanelProps) {
  const txt = LABELS[uiLang] || LABELS.ka;
  const langSpec = useMemo(() => getTargetLanguageSpec(targetLang), [targetLang]);
  const otherLangSpecs = useMemo(
    () => TARGET_LANGUAGES.filter((l) => l.code !== targetLang),
    [targetLang],
  );

  const edgeSettings: EdgeChannelSettings = useMemo(
    () => sanitizeEdgeSettings(channel.edge),
    [channel.edge],
  );

  const [sampleText, setSampleText] = useState<string>(
    () => `${langSpec.sampleGreeting}`,
  );
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewInputRef = useRef<HTMLTextAreaElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  // Sync default preview text when target language changes (if user hasn't customized it)
  const prevLangRef = useRef<TargetLanguageCode>(targetLang);
  useEffect(() => {
    if (prevLangRef.current !== targetLang) {
      prevLangRef.current = targetLang;
      setSampleText(getTargetLanguageSpec(targetLang).sampleGreeting);
    }
  }, [targetLang]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
        audioUrlRef.current = null;
      }
    };
  }, []);

  const updateEdge = (patch: Partial<EdgeChannelSettings>, extraChannelPatch?: Partial<SpeakerChannel>) => {
    const nextEdge = sanitizeEdgeSettings({
      ...edgeSettings,
      ...patch,
      presetId: patch.presetId ?? 'custom',
    });
    onChangeChannel({
      ...extraChannelPatch,
      edge: nextEdge,
    });
  };

  const applyPreset = (preset: EdgeDeliveryPreset) => {
    onChangeChannel({
      rate: preset.rate,
      pitch: preset.pitch,
      edge: sanitizeEdgeSettings({
        prosodyVolumePct: preset.prosodyVolumePct,
        outputQuality: preset.outputQuality,
        commaPauseMs: preset.commaPauseMs,
        sentencePauseMs: preset.sentencePauseMs,
        presetId: preset.id,
      }),
    });
  };

  const resetToStandard = () => {
    onChangeChannel({
      rate: 0,
      pitch: 0,
      volume: 1.0,
      muted: false,
      edge: createDefaultEdgeSettings(),
    });
  };

  const handleInsertSamplePause = (seconds: number) => {
    const el = previewInputRef.current;
    const { nextText, nextCursor } = insertInlinePauseTag(
      sampleText,
      el?.selectionStart,
      el?.selectionEnd,
      seconds,
    );
    setSampleText(nextText);
    requestAnimationFrame(() => {
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const stopPreview = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    setPreviewPlaying(false);
  };

  const playPreview = async () => {
    if (previewPlaying) {
      stopPreview();
      return;
    }
    const clean = sampleText.trim();
    if (!clean) return;

    setPreviewError(null);
    setPreviewBusy(true);
    try {
      const res = await fetch('/api/tts-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: clean,
          ttsEngine: 'edge',
          voice: channel.voice || langSpec.maleEdgeVoice,
          rate: channel.rate || 0,
          pitch: channel.pitch || 0,
          voiceProfile: channel.voiceProfile,
          customVoiceProfile: channel.customVoiceProfile,
          targetLang,
          edge: edgeSettings,
          glossaryRules,
        }),
      });
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
      const url = URL.createObjectURL(blob);
      audioUrlRef.current = url;

      const audio = new Audio(url);
      audio.volume = Math.max(0, Math.min(1, Number(channel.volume ?? 1.0)));
      audioRef.current = audio;
      setPreviewPlaying(true);
      audio.onended = () => setPreviewPlaying(false);
      audio.onerror = () => {
        setPreviewPlaying(false);
        setPreviewError('აუდიოს დაკვრა ვერ მოხერხდა.');
      };
      await audio.play();
    } catch (err) {
      setPreviewPlaying(false);
      setPreviewError(err instanceof Error ? err.message : 'მოსმენა ვერ მოხერხდა.');
    } finally {
      setPreviewBusy(false);
    }
  };

  const safeRate = Math.max(-50, Math.min(100, Math.round(Number(channel.rate) || 0)));
  const safePitch = Math.max(-50, Math.min(50, Math.round(Number(channel.pitch) || 0)));
  const safeMixVolPct = Math.max(0, Math.min(200, Math.round((Number(channel.volume ?? 1.0) || 0) * 100)));

  return (
    <div className="studio-inset rounded-xl p-3.5 sm:p-4 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-900/10 dark:border-white/[0.08]">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400 border border-sky-500/30">
            <Sliders className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h4 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                {txt.title}
              </h4>
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/25">
                {txt.freeBadge}
              </span>
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={resetToStandard}
          className="inline-flex items-center gap-1.5 min-h-[36px] px-2.5 py-1.5 rounded-lg border border-slate-900/10 dark:border-white/[0.1] bg-white dark:bg-[#11151e] text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
        >
          <RotateCcw className="h-3 w-3" />
          {txt.reset}
        </button>
      </div>

      {/* Quick Delivery Presets */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
            <Sparkles className="h-3 w-3 text-[#b8862d] dark:text-[#d4a853]" />
            {txt.presetsTitle}
          </span>
          {edgeSettings.presetId === 'custom' && (
            <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
              {txt.customTagActive}
            </span>
          )}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {EDGE_DELIVERY_PRESETS.map((preset) => {
            const active = edgeSettings.presetId === preset.id;
            const label =
              uiLang === 'en' ? preset.labelEn : uiLang === 'ru' ? preset.labelRu : preset.labelKa;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyPreset(preset)}
                title={preset.descKa}
                className={`min-h-[44px] px-2.5 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                  active
                    ? 'border-sky-500/60 bg-sky-500/12 text-slate-900 dark:text-slate-100'
                    : 'border-slate-900/10 dark:border-white/[0.08] bg-white dark:bg-[#11151e] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <div className="text-[11px] font-semibold leading-tight truncate">{label}</div>
                <div className="mt-0.5 text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {preset.rate >= 0 ? `+${preset.rate}` : preset.rate}% ·{' '}
                  {preset.pitch >= 0 ? `+${preset.pitch}` : preset.pitch}Hz
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Voice Selector + Audio Bitrate Quality */}
      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
        <div className="sm:col-span-7 space-y-1.5">
          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400">
            {txt.voiceLabel}
          </label>
          <select
            value={channel.voice || langSpec.maleEdgeVoice}
            onChange={(e) => onChangeChannel({ voice: e.target.value })}
            className="w-full min-h-[44px] rounded-lg border border-slate-900/10 dark:border-white/[0.1] bg-white dark:bg-[#11151e] px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:border-sky-500/60 focus:outline-none"
          >
            <optgroup label={`${txt.currentLangGroup} (${langSpec.nativeName})`}>
              <option value={langSpec.maleEdgeVoice}>{langSpec.maleVoiceLabel}</option>
              <option value={langSpec.femaleEdgeVoice}>{langSpec.femaleVoiceLabel}</option>
            </optgroup>
            <optgroup label={txt.otherLangsGroup}>
              {otherLangSpecs.map((spec) => (
                <option key={spec.maleEdgeVoice} value={spec.maleEdgeVoice}>
                  {spec.labelKa} — {spec.maleVoiceLabel}
                </option>
              ))}
              {otherLangSpecs.map((spec) => (
                <option key={spec.femaleEdgeVoice} value={spec.femaleEdgeVoice}>
                  {spec.labelKa} — {spec.femaleVoiceLabel}
                </option>
              ))}
            </optgroup>
          </select>
        </div>

        <div className="sm:col-span-5 space-y-1.5">
          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400">
            {txt.qualityLabel}
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => updateEdge({ outputQuality: '96k' })}
              className={`min-h-[44px] px-2.5 py-2 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                edgeSettings.outputQuality === '96k'
                  ? 'border-sky-500/60 bg-sky-500/12 text-slate-900 dark:text-slate-100'
                  : 'border-slate-900/10 dark:border-white/[0.08] bg-white dark:bg-[#11151e] text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {txt.q96}
            </button>
            <button
              type="button"
              onClick={() => updateEdge({ outputQuality: '48k' })}
              className={`min-h-[44px] px-2.5 py-2 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                edgeSettings.outputQuality === '48k'
                  ? 'border-sky-500/60 bg-sky-500/12 text-slate-900 dark:text-slate-100'
                  : 'border-slate-900/10 dark:border-white/[0.08] bg-white dark:bg-[#11151e] text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {txt.q48}
            </button>
          </div>
        </div>
      </div>

      {/* Full Edge Prosody Sliders */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {/* Rate (-50% .. +100%) */}
        <div className="rounded-lg border border-slate-900/10 dark:border-white/[0.08] bg-white dark:bg-[#11151e] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
              <Gauge className="h-3.5 w-3.5 text-sky-500 dark:text-sky-400" />
              {txt.rateLabel}
            </span>
            <span className="text-xs font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {safeRate >= 0 ? `+${safeRate}%` : `${safeRate}%`}
            </span>
          </div>
          <input
            type="range"
            min={-50}
            max={100}
            step={1}
            value={safeRate}
            onChange={(e) =>
              updateEdge({ presetId: 'custom' }, { rate: Number(e.target.value) })
            }
            className="studio-range w-full cursor-pointer"
          />
          <div className="flex justify-between text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            <span>-50%</span>
            <span>0%</span>
            <span>+100%</span>
          </div>
        </div>

        {/* Pitch (-50Hz .. +50Hz) */}
        <div className="rounded-lg border border-slate-900/10 dark:border-white/[0.08] bg-white dark:bg-[#11151e] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
              {txt.pitchLabel}
            </span>
            <span className="text-xs font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {safePitch >= 0 ? `+${safePitch} Hz` : `${safePitch} Hz`}
            </span>
          </div>
          <input
            type="range"
            min={-50}
            max={50}
            step={1}
            value={safePitch}
            onChange={(e) =>
              updateEdge({ presetId: 'custom' }, { pitch: Number(e.target.value) })
            }
            className="studio-range w-full cursor-pointer"
          />
          <div className="flex justify-between text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            <span>-50 Hz</span>
            <span>0 Hz</span>
            <span>+50 Hz</span>
          </div>
        </div>

        {/* Edge Native Prosody Volume (-50% .. +50%) */}
        <div className="rounded-lg border border-slate-900/10 dark:border-white/[0.08] bg-white dark:bg-[#11151e] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
              <Volume2 className="h-3.5 w-3.5 text-[#b8862d] dark:text-[#d4a853]" />
              {txt.edgeVolLabel}
            </span>
            <span className="text-xs font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {edgeSettings.prosodyVolumePct >= 0
                ? `+${edgeSettings.prosodyVolumePct}%`
                : `${edgeSettings.prosodyVolumePct}%`}
            </span>
          </div>
          <input
            type="range"
            min={-50}
            max={50}
            step={1}
            value={edgeSettings.prosodyVolumePct}
            onChange={(e) => updateEdge({ prosodyVolumePct: Number(e.target.value) })}
            className="studio-range w-full cursor-pointer"
          />
          <div className="flex justify-between text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            <span>-50%</span>
            <span>0%</span>
            <span>+50%</span>
          </div>
        </div>

        {/* Channel Mix Level + Mute */}
        <div className="rounded-lg border border-slate-900/10 dark:border-white/[0.08] bg-white dark:bg-[#11151e] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
              {txt.mixVolLabel}
            </span>
            <div className="flex items-center gap-2">
              <span className="text-xs font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {safeMixVolPct}%
              </span>
              <button
                type="button"
                onClick={() => onChangeChannel({ muted: !channel.muted })}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-semibold transition-colors cursor-pointer ${
                  channel.muted
                    ? 'border-rose-500/50 bg-rose-500/15 text-rose-600 dark:text-rose-400'
                    : 'border-slate-900/10 dark:border-white/[0.1] bg-slate-50 dark:bg-[#0c0f16] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {channel.muted ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
                {channel.muted ? txt.muted : txt.audible}
              </button>
            </div>
          </div>
          <input
            type="range"
            min={0}
            max={200}
            step={5}
            value={safeMixVolPct}
            onChange={(e) =>
              onChangeChannel({ volume: Number((Number(e.target.value) / 100).toFixed(2)) })
            }
            className="studio-range w-full cursor-pointer"
          />
          <div className="flex justify-between text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            <span>0%</span>
            <span>100%</span>
            <span>200%</span>
          </div>
        </div>
      </div>

      {/* Edge Pause Management Section */}
      <div className="rounded-lg border border-slate-900/10 dark:border-white/[0.08] bg-white dark:bg-[#11151e] p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
            <Timer className="h-3.5 w-3.5 text-[#b8862d] dark:text-[#d4a853]" />
            {txt.pauseSectionTitle}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => updateEdge({ commaPauseMs: 0, sentencePauseMs: 0 })}
              className={`min-h-[32px] px-2.5 py-1 rounded border text-[10px] font-semibold transition-colors cursor-pointer ${
                edgeSettings.commaPauseMs === 0 && edgeSettings.sentencePauseMs === 0
                  ? 'border-sky-500/50 bg-sky-500/15 text-slate-900 dark:text-slate-100'
                  : 'border-slate-900/10 dark:border-white/[0.1] bg-slate-50 dark:bg-[#0c0f16] text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {txt.pauseOff}
            </button>
            <button
              type="button"
              onClick={() => updateEdge({ commaPauseMs: 160, sentencePauseMs: 360 })}
              className={`min-h-[32px] px-2.5 py-1 rounded border text-[10px] font-semibold transition-colors cursor-pointer ${
                edgeSettings.commaPauseMs === 160 && edgeSettings.sentencePauseMs === 360
                  ? 'border-sky-500/50 bg-sky-500/15 text-slate-900 dark:text-slate-100'
                  : 'border-slate-900/10 dark:border-white/[0.1] bg-slate-50 dark:bg-[#0c0f16] text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {txt.pauseNatural}
            </button>
            <button
              type="button"
              onClick={() => updateEdge({ commaPauseMs: 280, sentencePauseMs: 680 })}
              className={`min-h-[32px] px-2.5 py-1 rounded border text-[10px] font-semibold transition-colors cursor-pointer ${
                edgeSettings.commaPauseMs === 280 && edgeSettings.sentencePauseMs === 680
                  ? 'border-sky-500/50 bg-sky-500/15 text-slate-900 dark:text-slate-100'
                  : 'border-slate-900/10 dark:border-white/[0.1] bg-slate-50 dark:bg-[#0c0f16] text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {txt.pauseDeep}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-slate-600 dark:text-slate-400">{txt.commaPause}</span>
              <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {edgeSettings.commaPauseMs} მწ
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1200}
              step={20}
              value={edgeSettings.commaPauseMs}
              onChange={(e) => updateEdge({ commaPauseMs: Number(e.target.value) })}
              className="studio-range w-full cursor-pointer"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-slate-600 dark:text-slate-400">{txt.sentencePause}</span>
              <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {edgeSettings.sentencePauseMs} მწ
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1800}
              step={20}
              value={edgeSettings.sentencePauseMs}
              onChange={(e) => updateEdge({ sentencePauseMs: Number(e.target.value) })}
              className="studio-range w-full cursor-pointer"
            />
          </div>
        </div>

        <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">{txt.pauseHint}</p>
      </div>

      {/* Live Audition with Inline Pause Insertion */}
      <div className="rounded-lg border border-slate-900/10 dark:border-white/[0.08] bg-white dark:bg-[#11151e] p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">{txt.auditionTitle}</span>
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[10px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
              <Pause className="h-3 w-3" />
              {txt.insertPause}
            </span>
            {[0.3, 0.5, 1.0].map((sec) => (
              <button
                key={sec}
                type="button"
                onClick={() => handleInsertSamplePause(sec)}
                className="min-h-[30px] px-2 py-0.5 rounded border border-slate-900/10 dark:border-white/[0.1] bg-slate-50 dark:bg-[#0c0f16] text-[10px] font-mono tabular-nums text-slate-800 dark:text-slate-200 hover:border-[#b8862d]/60 dark:hover:border-[#d4a853]/60 hover:text-[#7c5310] dark:hover:text-[#f4d794] transition-colors cursor-pointer"
              >
                +{sec}წმ
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <textarea
            ref={previewInputRef}
            rows={2}
            value={sampleText}
            onChange={(e) => setSampleText(e.target.value)}
            className="flex-1 rounded-lg border border-slate-900/10 dark:border-white/[0.1] bg-slate-50 dark:bg-[#090b10] px-3 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-sky-500/60 focus:outline-none resize-none"
          />
          <button
            type="button"
            disabled={previewBusy || !sampleText.trim()}
            onClick={() => void playPreview()}
            className={`sm:w-36 min-h-[44px] inline-flex items-center justify-center gap-2 rounded-lg border px-4 py-2 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 ${
              previewPlaying
                ? 'border-rose-500/60 bg-rose-500/15 text-rose-600 dark:text-rose-400'
                : 'border-sky-500/60 bg-sky-500/15 text-sky-700 dark:text-sky-400 hover:bg-sky-500/25'
            }`}
          >
            {previewBusy ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {txt.loading}
              </>
            ) : previewPlaying ? (
              <>
                <Square className="h-3.5 w-3.5 fill-current" />
                {txt.stop}
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                {txt.listen}
              </>
            )}
          </button>
        </div>

        {previewError && (
          <p className="text-[11px] text-rose-600 dark:text-rose-400">{previewError}</p>
        )}
      </div>
    </div>
  );
}
