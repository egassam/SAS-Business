/**
 * Request addresses as the server log keeps them: secrets that travel in an address (pay, card and calendar links'
 * tokens, a gift code typed for a balance check) are replaced, so the log never holds them.
 */
export function logSafeUrl(url: string): string {
  const [path = "", query] = url.split("?", 2);
  const safePath = path.replace(/^(\/(?:api\/)?(?:pay|card|cal)\/)[^/]+/, "$1[hidden]");
  if (query === undefined) return safePath;
  const safeQuery = query
    .split("&")
    .map((kv) => (/^(code|token)=/i.test(kv) ? kv.replace(/=.*/, "=[hidden]") : kv))
    .join("&");
  return `${safePath}?${safeQuery}`;
}
