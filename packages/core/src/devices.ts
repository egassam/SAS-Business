/**
 * A short, plain name for the device a person signed in on ("Chrome on Android"),
 * from the browser's User-Agent. Only this label is kept, never the full
 * User-Agent text. Unknown browsers or systems fall back to "a web browser" and
 * "an unknown device".
 */
export function deviceLabel(userAgent: string | undefined | null): string {
  const ua = (userAgent ?? "").slice(0, 512);
  return `${browserName(ua)} on ${systemName(ua)}`;
}

function browserName(ua: string): string {
  // Order matters: most browsers also say "Chrome" or "Safari".
  if (/\bEdg(e|A|iOS)?\//.test(ua)) return "Edge";
  if (/\bSamsungBrowser\//.test(ua)) return "Samsung Internet";
  if (/\b(OPR|Opera)\//.test(ua)) return "Opera";
  if (/\b(Firefox|FxiOS)\//.test(ua)) return "Firefox";
  if (/\b(Chrome|CriOS|Chromium)\//.test(ua)) return "Chrome";
  if (/\bSafari\//.test(ua) && /\bVersion\//.test(ua)) return "Safari";
  return "A web browser";
}

function systemName(ua: string): string {
  if (/\biPhone\b/.test(ua)) return "iPhone";
  if (/\biPad\b/.test(ua)) return "iPad";
  if (/\bAndroid\b/.test(ua)) return /\bMobile\b/.test(ua) ? "Android phone" : "Android tablet";
  if (/\bWindows\b/.test(ua)) return "Windows";
  if (/\bCrOS\b/.test(ua)) return "Chromebook";
  if (/\bMac OS X\b|\bMacintosh\b/.test(ua)) return "Mac";
  if (/\bLinux\b/.test(ua)) return "Linux";
  return "an unknown device";
}
