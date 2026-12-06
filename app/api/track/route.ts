import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import {
  cleanAwbs,
  getCached,
  makeKey,
  setCached,
  setNotFound,
} from "@/lib/trackCache";

type CachedPayload =
  | { notFound: true; error: string }
  | { summary: unknown; detail: unknown; history: unknown; aiSummary: string };

type BiteshipHistory = {
  note?: string;
  updated_at?: string;
  status?: string;
  service_type?: string;
};

type BiteshipParty = {
  contact_name?: string;
  address?: string;
};

type BiteshipResponse = {
  success?: boolean;
  error?: string;
  message?: string;
  code?: number;
  waybill_id?: string;
  courier?: { company?: string };
  origin?: BiteshipParty;
  destination?: BiteshipParty;
  history?: BiteshipHistory[];
  status?: string;
  link?: string | null;
};

export async function POST(req: NextRequest) {
  const { awb, courier } = await req.json();

  if (!awb || !courier) {
    return NextResponse.json(
      { error: "Nomor resi dan kurir wajib diisi" },
      { status: 400 }
    );
  }

  // Validasi format: resi yang jelas salah tidak dikirim ke API (hemat kuota)
  if (cleanAwbs([String(awb)]).length === 0) {
    return NextResponse.json(
      { error: "Format nomor resi tidak valid" },
      { status: 400 }
    );
  }

  // 1) Cek cache dulu: kalau ada, tidak memanggil Biteship
  const key = makeKey(String(courier), String(awb));
  const cached = getCached(key) as CachedPayload | null;
  if (cached) {
    if ("notFound" in cached) {
      return NextResponse.json({ error: cached.error }, { status: 404 });
    }
    return NextResponse.json(cached);
  }

  // 2) Cache kosong atau kedaluwarsa: baru panggil Biteship
  const trackingKey = process.env.TRACKING_API_KEY?.trim();
  if (!trackingKey) {
    return NextResponse.json(
      { error: "TRACKING_API_KEY belum diisi di server" },
      { status: 500 }
    );
  }

  const url = `https://api.biteship.com/v1/trackings/${encodeURIComponent(
    String(awb)
  )}/couriers/${encodeURIComponent(String(courier).toLowerCase())}`;

  let res: Response;
  let json: BiteshipResponse;
  try {
    res = await fetch(url, {
      // Kalau muncul error autentikasi, coba: `Bearer ${trackingKey}`
      headers: { Authorization: trackingKey },
      cache: "no-store",
    });
    json = (await res.json()) as BiteshipResponse;
  } catch {
    return NextResponse.json(
      { error: "Gagal menghubungi layanan tracking" },
      { status: 502 }
    );
  }

  if (!res.ok || json.success === false) {
    const message: string =
      json.error ?? json.message ?? "Resi tidak ditemukan";

    // Error key / kuota / gangguan server: JANGAN di-cache,
    // supaya setelah diperbaiki langsung jalan
    const code = String(json.code ?? "");
    const isAuthOrServerError =
      res.status === 401 ||
      res.status === 403 ||
      res.status === 429 ||
      res.status >= 500 ||
      code.startsWith("401") ||
      code.startsWith("403") ||
      code === "40000001" ||
      /credit|saldo|balance|api key|authori[sz]/i.test(message);

    if (isAuthOrServerError) {
      return NextResponse.json({ error: message }, { status: 502 });
    }

    // Resi tidak ditemukan: cache 30 menit agar tidak dicek berulang
    setNotFound(key, { notFound: true, error: message });
    return NextResponse.json({ error: message }, { status: 404 });
  }

  // Ubah format Biteship ke format yang dipakai halaman (summary, detail, history)
  const history = [...(json.history ?? [])]
    .sort(
      (a, b) =>
        new Date(b.updated_at ?? 0).getTime() -
        new Date(a.updated_at ?? 0).getTime()
    )
    .map((h) => ({
      date: h.updated_at ?? "",
      desc: h.note ?? "",
      location: "",
    }));

  const summary = {
    awb: json.waybill_id ?? String(awb),
    courier: json.courier?.company ?? String(courier),
    service: json.history?.find((h) => h.service_type)?.service_type ?? "",
    status: String(json.status ?? "").replace(/_/g, " ").toUpperCase(),
    date: history[0]?.date ?? "",
    desc: history[0]?.desc ?? "",
    amount: "",
    weight: "",
  };

  const detail = {
    origin: json.origin?.address ?? "",
    destination: json.destination?.address ?? "",
    shipper: json.origin?.contact_name ?? "",
    receiver: json.destination?.contact_name ?? "",
  };

  let aiSummary = "";
  let aiOk = false;
  try {
    const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
    if (!apiKey) {
      throw new Error("ANTHROPIC_API_KEY belum diisi");
    }

    const anthropic = new Anthropic({ apiKey });
    const msg = await anthropic.messages.create({
      model: "claude-haiku-5-5",
      max_tokens: 500,
      system:
        "Kamu asisten pelacak paket. Jelaskan status paket dalam bahasa Indonesia yang singkat dan ramah (maksimal 4 kalimat): posisi terakhir, apakah paket normal atau ada kendala (misalnya tertahan, gagal kirim, retur), dan saran tindakan jika perlu. Jangan mengarang informasi di luar data.",
      messages: [
        {
          role: "user",
          content: JSON.stringify({
            summary,
            detail,
            history: history.slice(0, 15),
          }),
        },
      ],
    });

    aiSummary = msg.content
      .flatMap((b) => (b.type === "text" ? [b.text] : []))
      .join("");
    aiOk = true;
  } catch {
    aiSummary = "Ringkasan AI belum tersedia.";
  }

  const payload = { summary, detail, history, aiSummary };

  // 3) Simpan ke cache.
  // Delivered = permanen, kalau ringkasan AI berhasil dibuat ATAU kunci AI
  // memang belum diisi. Kalau kunci ada tapi AI gagal (gangguan sementara),
  // tidak disimpan permanen supaya pesan "belum tersedia" tidak menempel.
  const aiKeyMissing = !process.env.ANTHROPIC_API_KEY?.trim();
  const delivered =
    (aiOk || aiKeyMissing) &&
    /^delivered$/i.test(String(summary.status).trim());
  setCached(key, payload, delivered);

  return NextResponse.json(payload);
}