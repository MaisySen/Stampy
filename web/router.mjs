/**
 * Web Surfaces router stub.
 * Implemented by Web Surfaces Engineer (M4) and mounted by Backend API host.
 */
export function createWebRouter({ origin, apiBase } = {}) {
  const safeOrigin = typeof origin === "string" ? origin : "";
  const safeApiBase = typeof apiBase === "string" ? apiBase : safeOrigin;
  return async function handleWebRequest(request) {
    const url = new URL(request.url);
    if (request.method !== "GET" && request.method !== "HEAD") return null;
    if (url.pathname === "/" || url.pathname === "/privacy" || url.pathname === "/terms" || url.pathname === "/support" || url.pathname.startsWith("/p/") || url.pathname.startsWith("/card/") || url.pathname.startsWith("/app") || url.pathname.startsWith("/admin")) {
      return new Response(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Stampies</title></head><body><h1>Stampies</h1><p>API: ${safeApiBase}</p></body></html>`,
        { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    }
    return null;
  };
}
