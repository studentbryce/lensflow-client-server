import type { BrowserConfig } from "./config.ts";

export function isAllowedOrigin(config: BrowserConfig, origin: string | null): boolean {
  return origin !== null && config.allowedOrigins.includes(origin);
}

export function getCorsHeaders(config: BrowserConfig, origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Vary": "Origin",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (isAllowedOrigin(config, origin) && origin !== null) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] = "authorization, x-client-info, apikey, content-type";
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
  }
  return headers;
}

export function jsonResponse(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

// Return a response for rejected requests/preflights; null means continue to authentication.
 // Browser endpoints only. Stripe webhooks must NOT use this helper.
export function checkBrowserRequest(req: Request, config: BrowserConfig): Response | null {
  const origin = req.headers.get("Origin");
  const headers = getCorsHeaders(config, origin);
  if (!isAllowedOrigin(config, origin)) return jsonResponse({ error: "Origin not allowed." }, 403, headers);
  if (req.method === "OPTIONS") {
    const method = req.headers.get("Access-Control-Request-Method");
    const requested = (req.headers.get("Access-Control-Request-Headers") ?? "").split(",").map(v => v.trim().toLowerCase()).filter(Boolean);
    const permitted = ["authorization", "x-client-info", "apikey", "content-type"];
    if (method !== "POST" || requested.some(v => !permitted.includes(v))) {
      return jsonResponse({ error: "Preflight not allowed." }, 403, headers);
    }
    return new Response(null, { status: 204, headers: { ...headers, "Vary": "Origin, Access-Control-Request-Method, Access-Control-Request-Headers" } });
  }
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405, { ...headers, Allow: "POST, OPTIONS" });
  return null;
}
