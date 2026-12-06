import { NextResponse } from "next/server";
import { verifyLogin, createSession, SESSION_COOKIE, SESSION_HOURS } from "@/lib/auth";

const attempts = new Map<string, { n: number; reset: number }>();
const MAX = 5;
const WINDOW = 15 * 60 * 1000;

export async function POST(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const now = Date.now();
  const rec = attempts.get(ip);
  if (rec && rec.reset > now && rec.n >= MAX) {
    return NextResponse.json({ error: "Terlalu banyak percobaan. Coba lagi 15 menit lagi." }, { status: 429 });
  }

  const body = await req.json().catch(() => ({}));
  const username = String(body.username ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");

  if (!(await verifyLogin(username, password))) {
    const r = rec && rec.reset > now ? rec : { n: 0, reset: now + WINDOW };
    r.n++;
    attempts.set(ip, r);
    return NextResponse.json({ error: "Username atau password salah." }, { status: 401 });
  }

  attempts.delete(ip);
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, await createSession(username), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_HOURS * 3600,
  });
  return res;
}