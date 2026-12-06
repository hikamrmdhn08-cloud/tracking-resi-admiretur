// lib/auth.ts
// Hanya memakai Web Crypto, jadi bisa dipakai di proxy/middleware maupun di route.

export const SESSION_COOKIE = "session";
export const SESSION_HOURS = 12;

const ITERATIONS = 100_000;
const enc = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// Perbandingan teks dengan waktu tetap (tidak membocorkan huruf yang cocok)
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function hashPassword(password: string, salt: string): Promise<string> {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: enc.encode(salt),
      iterations: ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    256
  );
  return toHex(bits);
}

// AUTH_USERS formatnya: username:salt:hash,username2:salt2:hash2
export function parseUsers(): Map<string, { salt: string; hash: string }> {
  const map = new Map<string, { salt: string; hash: string }>();
  for (const item of (process.env.AUTH_USERS ?? "").split(",")) {
    const [u, salt, hash] = item.trim().split(":");
    if (u && salt && hash) map.set(u.toLowerCase(), { salt, hash });
  }
  return map;
}

export async function verifyLogin(
  username: string,
  password: string
): Promise<boolean> {
  const user = parseUsers().get(username.trim().toLowerCase());
  // Tetap menghitung hash walau user tidak ada, supaya waktunya sama
  const hash = await hashPassword(password, user?.salt ?? "00");
  return !!user && safeEqual(hash, user.hash);
}

async function sign(data: string): Promise<string> {
  const secret = process.env.AUTH_SECRET?.trim();
  if (!secret) throw new Error("AUTH_SECRET belum diisi");
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return toHex(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

export async function createSession(username: string): Promise<string> {
  const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  const payload = `${username}.${exp}`;
  return `${payload}.${await sign(payload)}`;
}

// Mengembalikan username kalau sesi sah, null kalau tidak
export async function readSession(
  token: string | undefined
): Promise<string | null> {
  if (!token) return null;
  const i = token.lastIndexOf(".");
  if (i < 0) return null;

  const payload = token.slice(0, i);
  const sig = token.slice(i + 1);

  let expected: string;
  try {
    expected = await sign(payload);
  } catch {
    return null;
  }
  if (!safeEqual(sig, expected)) return null;

  const j = payload.lastIndexOf(".");
  const username = payload.slice(0, j);
  const exp = Number(payload.slice(j + 1));
  if (!username || !Number.isFinite(exp) || exp < Date.now()) return null;

  // Kalau user sudah dihapus dari AUTH_USERS, sesinya ikut tidak berlaku
  if (!parseUsers().has(username)) return null;

  return username;
}