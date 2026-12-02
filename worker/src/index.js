// Copies de prompts partagées entre appareils.
// GET  /copies       → toutes les copies (lecture publique, comme le reste du site)
// PUT  /copies/:uuid → crée ou met à jour une copie (Authorization: Bearer SYNC_KEY)
// Chaque copie tient dans les métadonnées de sa clé KV : un seul list() suffit à tout relire.

const ORIGINS = new Set(["https://yohannf.github.io", "http://localhost:4817"]);
const UUID = /^[0-9a-f-]{36}$/;
const PROMPT_ID = /^prompt-[a-z0-9-]{1,120}$/;

function cors(request) {
  const origin = request.headers.get("Origin");
  return {
    "Access-Control-Allow-Origin": ORIGINS.has(origin) ? origin : "https://yohannf.github.io",
    "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Vary": "Origin",
  };
}

function json(request, body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors(request) },
  });
}

function sameKey(a, b) {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function listCopies(env) {
  const copies = [];
  let cursor;
  do {
    const page = await env.COPIES.list({ prefix: "c:", cursor });
    for (const key of page.keys) if (key.metadata) copies.push({ uuid: key.name.slice(2), ...key.metadata });
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return copies;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });

    if (request.method === "GET" && url.pathname === "/copies") {
      return json(request, await listCopies(env));
    }

    const authorized = Boolean(env.SYNC_KEY) && sameKey(request.headers.get("Authorization") || "", `Bearer ${env.SYNC_KEY}`);
    if (request.method === "GET" && url.pathname === "/check") {
      return json(request, { ok: authorized }, authorized ? 200 : 401);
    }

    const match = url.pathname.match(/^\/copies\/([^/]+)$/);
    if (request.method === "PUT" && match) {
      if (!authorized) return json(request, { error: "unauthorized" }, 401);
      const uuid = match[1];
      let body;
      try { body = await request.json(); } catch { return json(request, { error: "bad json" }, 400); }
      const date = new Date(body.date);
      const project = body.project == null ? null : String(body.project).trim().slice(0, 60) || null;
      if (!UUID.test(uuid) || !PROMPT_ID.test(body.id || "") || Number.isNaN(date.getTime())) {
        return json(request, { error: "invalid copy" }, 400);
      }
      const copy = { id: body.id, date: date.toISOString(), project };
      await env.COPIES.put(`c:${uuid}`, "", { metadata: copy });
      return json(request, { uuid, ...copy });
    }

    return json(request, { error: "not found" }, 404);
  },
};
