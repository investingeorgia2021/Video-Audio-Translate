/**
 * Cross-browser & iframe-safe clipboard copy helper.
 * Uses the Async Clipboard API when permitted, and seamlessly falls back to
 * a temporary textarea + document.execCommand('copy') inside permission-restricted
 * iframes or mobile browsers where navigator.clipboard.writeText is denied.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  const value = String(text ?? '');
  if (!value) return false;

  // 1. Try modern Async Clipboard API first
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Fall through to execCommand fallback (common inside iframes / mobile WebViews)
    }
  }

  // 2. Fallback: hidden off-screen textarea + execCommand('copy')
  if (typeof document === 'undefined' || !document.body) return false;

  const activeEl = document.activeElement as HTMLElement | null;
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('aria-hidden', 'true');
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.left = '-9999px';
  textarea.style.width = '1px';
  textarea.style.height = '1px';
  textarea.style.padding = '0';
  textarea.style.border = 'none';
  textarea.style.outline = 'none';
  textarea.style.boxShadow = 'none';
  textarea.style.background = 'transparent';
  textarea.style.opacity = '0';

  document.body.appendChild(textarea);

  let copied = false;
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, value.length);
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    document.body.removeChild(textarea);
    if (activeEl && typeof activeEl.focus === 'function') {
      try {
        activeEl.focus({ preventScroll: true });
      } catch {
        // Ignore focus restoration failure
      }
    }
  }

  return copied;
}
