/**
 * Opens the phone's texting app with the words filled in. Android wants "?body=" (with "?&body=" it opened empty,
 * owner, 2026-12-24); iPhones want "&body=", and also take "?&body=".
 */
export function smsLink(phone: string, text: string, userAgent = navigator.userAgent): string {
  return `sms:${phone}${/android/i.test(userAgent) ? "?" : "?&"}body=${encodeURIComponent(text)}`;
}
