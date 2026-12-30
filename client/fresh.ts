/**
 * The server updates itself, and a tab opened before that keeps running the old client. The two then disagree about what
 * exists: once, the old client stopped at the first apple, and no object could be seen or picked up any more.
 */
const KEY = 'toofan.old-script';
/** Every build names its script after the contents, so a page from another build names a different one. */
export const sameBuild = (script: string, page: string) => page.includes(`src="${new URL(script).pathname}"`);
const mine = () => document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src;
/** Loads the current version if this page is an old one. True when that is happening. */
export async function reloadIfOld(): Promise<boolean> {
  const script = mine();
  // If a reload brought back the same old page, something on the way keeps it. Playing on beats reloading forever.
  if (!script || sessionStorage.getItem(KEY) === script) return false;
  try {
    const r = await fetch('/', { cache: 'no-cache', signal: AbortSignal.timeout(10_000) });
    if (!r.ok || sameBuild(script, await r.text())) return false;
  } catch {
    return false; // joining will say what is wrong with the connection
  }
  sessionStorage.setItem(KEY, script);
  location.reload();
  return true;
}
/** Whether this page was just loaded in place of an old one. */
export function justUpdated(): boolean {
  const old = sessionStorage.getItem(KEY);
  if (!old || old === mine()) return false;
  sessionStorage.removeItem(KEY);
  return true;
}
