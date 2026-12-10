// Saving files. Inside the Claude artifact frame, plain downloads are blocked, so we
// go through the platform's `downloads` capability when present; standalone, we fall
// back to an <a download> click.
//
// Allowed extensions inside the artifact frame: png gif jpg webp svg json txt md csv html zip pdf ...
// (NOT .gpl / .hex / custom extensions — use .txt or .json for those.)
import { toast } from './ui.js';

let capPromise = null;
function getDownloadsCap() {
  if (capPromise) return capPromise;
  const c = typeof window !== 'undefined' ? window.claude : null;
  if (!c || typeof c.use !== 'function') return (capPromise = Promise.resolve(null));
  capPromise = Promise.race([
    Promise.resolve(c.use('downloads')).catch(() => null),
    new Promise((r) => setTimeout(() => r(null), 4000)),
  ]);
  return capPromise;
}
// warm it up early
if (typeof window !== 'undefined') setTimeout(getDownloadsCap, 0);

/** True when running inside a sandboxed host frame (anchor downloads likely blocked). */
export const inHostFrame = () => { try { return window.top !== window.self; } catch { return true; } };

/**
 * saveFile(filename, data: Blob | string | ArrayBuffer | Uint8Array)
 * Resolves true if handed to the browser/host, false if declined/failed (a toast explains).
 */
export async function saveFile(filename, data) {
  const cap = await getDownloadsCap();
  if (cap && typeof cap.save === 'function') {
    try {
      await cap.save({ filename, data });
      toast(`Saved ${filename}`, { type: 'success' });
      return true;
    } catch (err) {
      const code = err?.code;
      if (code === 'declined') { toast('Download cancelled'); return false; }
      if (code === 'rate_limited') { toast('Another download prompt is open — try again in a moment', { type: 'warn' }); return false; }
      if (code === 'rejected_extension' || code === 'extension_not_enabled') { toast(`This file type can't be saved here`, { type: 'error' }); return false; }
      if (code === 'host_unavailable') { toast('This app can’t save files here — open it in a browser', { type: 'error' }); return false; }
      console.warn('downloads capability failed, falling back', err);
    }
  }
  try {
    const blob = data instanceof Blob ? data : new Blob([data]);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.rel = 'noopener';
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    if (inHostFrame() && !cap) toast('If nothing downloaded, use the Copy option instead', { type: 'warn', duration: 4000 });
    return true;
  } catch (err) {
    console.error(err);
    toast('Download failed', { type: 'error' });
    return false;
  }
}

/** canvas -> PNG Blob */
export function canvasToBlob(canvas, type = 'image/png', quality) {
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('toBlob failed'))), type, quality));
}

/** Copy text to the clipboard (call from a click handler). */
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied to clipboard', { type: 'success' }); return true; }
  catch { toast('Clipboard not available here', { type: 'error' }); return false; }
}

/** Copy a canvas as PNG image to the clipboard (call from a click handler). */
export async function copyImage(canvas) {
  try {
    const blob = await canvasToBlob(canvas);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    toast('Image copied to clipboard', { type: 'success' });
    return true;
  } catch { toast('Image clipboard not available here', { type: 'error' }); return false; }
}

/** Ask the user to pick a file. accept e.g. 'image/*,.json'. Resolves File or null. */
export function pickFile(accept = '*/*', { multiple = false } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = accept; input.multiple = multiple;
    input.style.display = 'none';
    input.addEventListener('change', () => { resolve(multiple ? [...input.files] : input.files[0] || null); input.remove(); });
    input.addEventListener('cancel', () => { resolve(null); input.remove(); });
    document.body.append(input);
    input.click();
  });
}
