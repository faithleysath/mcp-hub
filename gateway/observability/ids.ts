const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";
function random(n: number) {
  return Array.from(
    crypto.getRandomValues(new Uint8Array(n)),
    (v) => alphabet[v % 32],
  ).join("");
}
export const callId = () => "c_" + random(12);
export const traceId = () => "t_" + random(12);
export const andonId = (now: number) =>
  "a_" +
  new Date(now).toISOString().slice(2, 10).replaceAll("-", "") +
  "_" +
  random(4);
export async function fingerprint(...parts: unknown[]) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(parts)),
  );
  return Array.from(new Uint8Array(hash).slice(0, 16), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
}
