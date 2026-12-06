import fs from "fs";
import os from "os";
import path from "path";

type Entry = { savedAt: number; delivered: boolean; data: unknown };

// Di Vercel folder project read-only, jadi pakai folder sementara (/tmp).
// Di komputer sendiri tetap pakai folder data/ di project.
const FILE = process.env.VERCEL
  ? path.join(os.tmpdir(), "track-cache.json")
  : path.join(process.cwd(), "data", "track-cache.json");

const IN_PROGRESS_TTL_MS = 3 * 60 * 60 * 1000; // cek ulang tiap 3 jam
const NOT_FOUND_TTL_MS = 30 * 60 * 1000;       // resi tidak ditemukan: 30 menit

function load(): Record<string, Entry> {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch {
    return {};
  }
}

function save(db: Record<string, Entry>) {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(db));
  } catch {
    // Gagal menyimpan cache tidak boleh menggagalkan hasil pelacakan
  }
}

export const makeKey = (courier: string, awb: string) =>
  `${courier.toLowerCase()}:${awb.trim().toUpperCase()}`;

export function getCached(key: string): unknown | null {
  const e = load()[key];
  if (!e) return null;
  if (e.delivered) return e.data; // Delivered: permanen, tidak dicek ulang
  return Date.now() - e.savedAt < IN_PROGRESS_TTL_MS ? e.data : null;
}

export function setCached(key: string, data: unknown, delivered: boolean) {
  const db = load();
  db[key] = { savedAt: Date.now(), delivered, data };
  save(db);
}

export function setNotFound(key: string, data: unknown) {
  const db = load();
  db[key] = {
    savedAt: Date.now() - (IN_PROGRESS_TTL_MS - NOT_FOUND_TTL_MS),
    delivered: false,
    data,
  };
  save(db);
}

// Hapus duplikat + buang resi yang jelas salah formatnya
export function cleanAwbs(list: string[]): string[] {
  const seen = new Set<string>();
  for (const raw of list) {
    const awb = raw.trim().toUpperCase();
    if (/^[A-Z0-9]{8,20}$/.test(awb)) seen.add(awb);
  }
  return [...seen];
}

// Daftar semua resi yang pernah dicek (untuk halaman riwayat nanti)
export function listAll() {
  const db = load();
  return Object.entries(db)
    .filter(([, e]) => !(e.data as { notFound?: boolean })?.notFound)
    .map(([key, e]) => {
      const i = key.indexOf(":");
      return {
        courier: key.slice(0, i),
        awb: key.slice(i + 1),
        savedAt: e.savedAt,
        delivered: e.delivered,
        data: e.data,
      };
    })
    .sort((a, b) => b.savedAt - a.savedAt);
}