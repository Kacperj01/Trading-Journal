// Checks that a webhook really came from Whop.
const enc = new TextEncoder();
const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));

// Standard Webhooks, as Whop uses them: HMAC-SHA256 over "id.timestamp.body", keyed with the whole
// ws_... secret as UTF-8 (not base64-decoded); header "webhook-signature: v1,<base64>" (maybe several).
export async function verify(payload: string, id: string, ts: string, header: string, secret: string, now = Date.now() / 1000) {
  const t = Number(ts);
  if (!id || !t || Math.abs(now - t) > 300) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = b64(await crypto.subtle.sign("HMAC", key, enc.encode(`${id}.${ts}.${payload}`)));
  const sigs = header.split(" ").filter(s => s.startsWith("v1,")).map(s => s.slice(3));
  return sigs.some(s => s.length === expected.length && [...s].reduce((d, c, i) => d | (c.charCodeAt(0) ^ expected.charCodeAt(i)), 0) === 0);
}
