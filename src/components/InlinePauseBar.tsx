import { Pause } from 'lucide-react';
import { insertInlinePauseTag } from '../shared/dubsync';

interface InlinePauseBarProps {
  value: string;
  inputEl?: HTMLInputElement | HTMLTextAreaElement | null;
  onApply: (nextText: string) => void;
  compact?: boolean;
}

const QUICK_PAUSES = [0.3, 0.5, 1.0, 1.5] as const;

export function InlinePauseBar({
  value,
  inputEl,
  onApply,
  compact = false,
}: InlinePauseBarProps) {
  const handleInsert = (sec: number) => {
    const { nextText, nextCursor } = insertInlinePauseTag(
      value,
      inputEl?.selectionStart,
      inputEl?.selectionEnd,
      sec,
    );
    onApply(nextText);
    if (inputEl) {
      requestAnimationFrame(() => {
        inputEl.focus();
        inputEl.setSelectionRange(nextCursor, nextCursor);
      });
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-1">
      <span className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-500 dark:text-slate-400 mr-0.5">
        <Pause className="h-2.5 w-2.5 text-[#b8862d] dark:text-[#d4a853]" />
        {compact ? 'პაუზა:' : 'პაუზის ჩასმა:'}
      </span>
      {QUICK_PAUSES.map((sec) => (
        <button
          key={sec}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => handleInsert(sec)}
          title={`ჩასვი [პაუზა ${sec}წმ] კურსორის პოზიციაზე`}
          className="rounded border border-slate-900/12 dark:border-white/10 bg-white dark:bg-[#0d1118] px-1.5 py-0.5 text-[10px] font-mono tabular-nums text-slate-700 dark:text-slate-300 hover:border-[#b8862d]/60 dark:hover:border-[#d4a853]/60 hover:text-[#7c5310] dark:hover:text-[#f4d794] transition-colors cursor-pointer"
        >
          +{sec}წმ
        </button>
      ))}
    </div>
  );
}
