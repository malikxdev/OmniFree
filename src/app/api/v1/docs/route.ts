import { GET as openapi } from "@/app/api/v1/openapi.json/route";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Human-readable endpoint reference rendered from the OpenAPI document. */
export async function GET() {
  const doc = (await openapi().json()) as {
    info: { title: string; version: string; description: string };
    paths: Record<string, Record<string, { summary?: string; description?: string }>>;
    "x-headers": Record<string, string>;
  };

  const rows = Object.entries(doc.paths)
    .flatMap(([path, methods]) =>
      Object.entries(methods).map(
        ([method, op]) =>
          `<tr><td><code>${method.toUpperCase()}</code></td><td><code>${path}</code></td><td>${op.summary ?? ""}${
            op.description ? `<br><small>${op.description}</small>` : ""
          }</td></tr>`,
      ),
    )
    .join("");

  const headers = Object.entries(doc["x-headers"])
    .map(([k, v]) => `<tr><td><code>${k}</code></td><td>${v}</td></tr>`)
    .join("");

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${doc.info.title} v${doc.info.version}</title>
<style>
:root{color-scheme:dark light}
body{font:15px/1.6 ui-sans-serif,system-ui,sans-serif;margin:0;padding:40px 24px;max-width:980px;margin-inline:auto;background:#0b0b0f;color:#e8e8ee}
h1{font-size:26px;margin:0 0 6px}h2{font-size:17px;margin:32px 0 10px;color:#9aa0b4}
p.lead{color:#9aa0b4;margin:0 0 24px}
table{width:100%;border-collapse:collapse}td,th{padding:9px 10px;border-bottom:1px solid #23232e;vertical-align:top;text-align:left}
code{font:13px ui-monospace,monospace;background:#17171f;padding:2px 6px;border-radius:5px}
small{color:#8b90a3}a{color:#7aa2ff}
</style></head><body>
<h1>${doc.info.title} <small>v${doc.info.version}</small></h1>
<p class="lead">${doc.info.description}</p>
<p class="lead">Machine-readable spec: <a href="/api/v1/openapi.json">/api/v1/openapi.json</a> · Authenticate with <code>Authorization: Bearer sk-omni-…</code></p>
<h2>Endpoints</h2>
<table><thead><tr><th>Method</th><th>Path</th><th>Description</th></tr></thead><tbody>${rows}</tbody></table>
<h2>Response headers</h2>
<table><thead><tr><th>Header</th><th>Meaning</th></tr></thead><tbody>${headers}</tbody></table>
</body></html>`;

  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}
