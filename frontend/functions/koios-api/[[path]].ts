// Cloudflare Pages Function — same-origin Koios proxy for the static deploy.
// Mirrors the Vite dev proxy in vite.config.ts:
//   /koios-api/<endpoint>  →  https://preprod.koios.rest/api/v1/<endpoint>
// Koios sends no CORS headers, so browsers can't reach it directly; this
// function fetches server-side where CORS doesn't apply. Mesh's KoiosProvider
// uses POST with JSON bodies for most endpoints, so method/body/headers are
// forwarded verbatim. The frontend's default provider (src/chain.ts) already
// points at `${origin}/koios-api/`, so no build-time config is needed.

interface ProxyContext {
  request: Request;
}

const SAFE_REQUEST_HEADERS = ["content-type", "accept", "user-agent"];

export const onRequest = async ({ request }: ProxyContext): Promise<Response> => {
  const url = new URL(request.url);
  const endpoint = url.pathname.replace(/^\/koios-api\/?/, "");
  const target = `https://preprod.koios.rest/api/v1/${endpoint}${url.search}`;

  const headers = new Headers();
  for (const name of SAFE_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }

  const upstream = await fetch(target, {
    method: request.method,
    headers,
    body: request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer(),
  });

  const responseHeaders = new Headers();
  responseHeaders.set("content-type", upstream.headers.get("content-type") ?? "application/json");
  // Chain data moves every slot; a short cache smooths repeated reads without
  // going stale enough to matter for a demo. POSTs are never cached anyway.
  if (request.method === "GET") {
    responseHeaders.set("cache-control", "public, max-age=15");
  }
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
};
