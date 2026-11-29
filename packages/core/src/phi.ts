/**
 * Redacts common identifiers from free text before it leaves the app (AI
 * prompts, logs, error reports). This is a safety net, not a replacement for
 * keeping PHI out of those paths in the first place.
 */
const PATTERNS: Array<[RegExp, string]> = [
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[EMAIL]"],
  [/\b\d{3}-\d{2}-\d{4}\b/g, "[SSN]"],
  [/\b(?:\d[ -]?){13,19}\b/g, "[CARD]"],
  [/(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}\b/g, "[PHONE]"],
  [/\b(?:0?[1-9]|1[0-2])[/-](?:0?[1-9]|[12]\d|3[01])[/-](?:19|20)?\d{2}\b/g, "[DATE]"],
  [/\b(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/g, "[DATE]"],
  [/\b(?:MRN|medical record(?: number)?|patient id|member id)[:#\s]*[A-Z0-9-]{4,}\b/gi, "[RECORD-ID]"],
  [/\b\d{1,6}\s+(?:[A-Z][a-z]+\s){1,3}(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Dr|Drive|Ln|Lane|Ct|Way)\b\.?/g, "[ADDRESS]"],
  [/\b\d{5}(?:-\d{4})?\b/g, "[ZIP]"],
];

export function redactPhi(text: string): { text: string; redactions: number } {
  let redactions = 0;
  let out = text;
  for (const [pattern, label] of PATTERNS) {
    out = out.replace(pattern, () => {
      redactions += 1;
      return label;
    });
  }
  return { text: out, redactions };
}
