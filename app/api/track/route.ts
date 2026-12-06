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

// ---------- Tipe Biteship ----------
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

// ---------- Tipe Komerce (RajaOngkir) ----------
type KomerceManifest = {
  manifest_code?: string;
  manifest_description?: string;
  manifest_date?: string;
  manifest_time?: string;
  city_name?: string;
};

type KomerceResponse = {
  meta?: { message?: string; code?: number; status?: string };
  data?: {
    delivered?: boolean;
    summary?: {
      courier_name?: string;
      waybill_number?: string;
      service_code?: string;
      shipper_name?: string;
      receiver_name?: string;
      origin?: string;
      destination?: string;
      status?: string;
    };
    details?: {
      weight?: string | number;
      origin?: string;
      destination?: string;
      shipper_name?: string;
      receiver_name?: string;
    };
    manifest?: KomerceManifest[];
  } | null;
};

// ---------- Format seragam untuk halaman ----------
type Normalized = {
  summary: {
    awb: string;
    courier: string;
    service: string;
    status: string;
    date: string;
    desc: string;
    amount: string;
    weight: string;
  };
  detail: {
    origin: string;
    destination: string;
    shipper: string;
    receiver: string;
  };
  history: { date: string; desc: string; location: string }[];
};

type Outcome =
  | { ok: true; data: Normalized }
  | { ok: false; kind: "notfound" | "transient" | "config"; message: string };

// ---------- Komerce: khusus J&T ----------
async function fetchKomerce(awb: string): Promise<Outcome> {
  const apiKey = process.env.KOMERCE_API_KEY?.trim();
  if (!apiKey) {
    return {
      ok: false,
      kind: "config",
      message: "KOMERCE_API_KEY belum diisi di server",
    };
  }

  const params = new URLSearchParams({ awb, courier: "jnt" });

  let res: Response;
  let json: KomerceResponse;
  try {
    res = await fetch(
      `https://rajaongkir.komerce.id/api/v1/track/waybill?${params}`,
      { method: "POST", headers: { key: apiKey }, cache: "no-store" }
    );
    json = (await res.json()) as KomerceResponse;
  } catch {
    return {
      ok: false,
      kind: "transient",
      message: "Gagal menghubungi layanan tracking",
    };
  }

  const code = json.meta?.code ?? res.status;
  const message = json.meta?.message ?? "Resi tidak ditemukan";

  // Resi memang tidak ada di J&T: dianggap tidak ditemukan
  if (code === 404) {
    return { ok: false, kind: "notfound", message };
  }

  // Selain sukses (key salah, kuota, gangguan, dll): bukan salah resi
  if (!res.ok || code !== 200 || !json.data) {
    return { ok: false, kind: "transient", message };
  }

  const d = json.data;

  // Manifest Komerce urut lama -> baru, halaman butuh baru -> lama.
  // Kalau urutan di halaman terbalik, hapus ".reverse()" di bawah ini.
  const history = [...(d.manifest ?? [])].reverse().map((m) => ({
    date: [m.manifest_date, m.manifest_time].filter(Boolean).join(" "),
    desc: m.manifest_description ?? "",
    location: m.city_name ?? "",
  }));

  const status = d.delivered
    ? "DELIVERED"
    : String(d.summary?.status ?? "").replace(/_/g, " ").toUpperCase();

  return {
    ok: true,
    data: {
      summary: {
        awb: d.summary?.waybill_number ?? awb,
        courier: d.summary?.courier_name ?? "J&T",
        service: d.summary?.service_code ?? "",
        status,
        date: history[0]?.date ?? "",
        desc: history[0]?.desc ?? "",
        amount: "",
        weight: String(d.details?.weight ?? ""),
      },
      detail: {
        origin: d.details?.origin ?? d.summary?.origin ?? "",
        destination: d.details?.destination ?? d.summary?.destination ?? "",
        shipper: d.details?.shipper_name ?? d.summary?.shipper_name ?? "",
        receiver: d.details?.receiver_name ?? d.summary?.receiver_name ?? "",
      },
      history,
    },
  };
}

// ---------- Biteship: semua kurir (dan cadangan J&T) ----------
async function fetchBiteship(awb: string, courier: string): Promise<Outcome> {
  const trackingKey = process.env.TRACKING_API_KEY?.trim();
  if (!trackingKey) {
    return {
      ok: false,
      kind: "config",
      message: "TRACKING_API_KEY belum diisi di server",
    };
  }

  const url = `https://api.biteship.com/v1/trackings/${encodeURIComponent(
    awb
  )}/couriers/${encodeURIComponent(courier.toLowerCase())}`;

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
    return {
      ok: false,
      kind: "transient",
      message: "Gagal menghubungi layanan tracking",
    };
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
      return { ok: false, kind: "transient", message };
    }
    return { ok: false, kind: "notfound", message };
  }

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

  return {
    ok: true,
    data: {
      summary: {
        awb: json.waybill_id ?? awb,
        courier: json.courier?.company ?? courier,
        service: json.history?.find((h) => h.service_type)?.service_type ?? "",
        status: String(json.status ?? "").replace(/_/g, " ").toUpperCase(),
        date: history[0]?.date ?? "",
        desc: history[0]?.desc ?? "",
        amount: "",
        weight: "",
      },
      detail: {
        origin: json.origin?.address ?? "",
        destination: json.destination?.address ?? "",
        shipper: json.origin?.contact_name ?? "",
        receiver: json.destination?.contact_name ?? "",
      },
      history,
    },
  };
}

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

  // 1) Cek cache dulu: kalau ada, tidak memanggil API tracking
  const key = makeKey(String(courier), String(awb));
  const cached = getCached(key) as CachedPayload | null;
  if (cached) {
    if ("notFound" in cached) {
      return NextResponse.json({ error: cached.error }, { status: 404 });
    }
    return NextResponse.json(cached);
  }

  // 2) Cache kosong atau kedaluwarsa: panggil API tracking
  //    J&T -> Komerce (cadangan Biteship kalau Komerce bermasalah)
  //    Kurir lain -> Biteship
  const awbStr = String(awb);
  const courierStr = String(courier);

  let outcome: Outcome;
  if (courierStr.toLowerCase() === "jnt") {
    outcome = await fetchKomerce(awbStr);
    if (!outcome.ok && outcome.kind !== "notfound") {
      outcome = await fetchBiteship(awbStr, courierStr);
    }
  } else {
    outcome = await fetchBiteship(awbStr, courierStr);
  }

  if (!outcome.ok) {
    if (outcome.kind === "config") {
      return NextResponse.json({ error: outcome.message }, { status: 500 });
    }
    if (outcome.kind === "transient") {
      return NextResponse.json({ error: outcome.message }, { status: 502 });
    }
    // Resi tidak ditemukan: cache 30 menit agar tidak dicek berulang
    setNotFound(key, { notFound: true, error: outcome.message });
    return NextResponse.json({ error: outcome.message }, { status: 404 });
  }

  const { summary, detail, history } = outcome.data;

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