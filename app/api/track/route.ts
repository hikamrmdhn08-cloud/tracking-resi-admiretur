import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";

export async function POST(req: NextRequest) {
  const { awb, courier } = await req.json();

  if (!awb || !courier) {
    return NextResponse.json(
      { error: "Nomor resi dan kurir wajib diisi" },
      { status: 400 }
    );
  }

  const url = `https://api.binderbyte.com/v1/track?api_key=${process.env.TRACKING_API_KEY}&courier=${encodeURIComponent(
    courier
  )}&awb=${encodeURIComponent(awb)}`;

  const res = await fetch(url, { cache: "no-store" });
  const json = await res.json();

  if (json.status !== 200) {
    return NextResponse.json(
      { error: json.message ?? "Resi tidak ditemukan" },
      { status: 404 }
    );
  }

  const { summary, detail, history } = json.data;

  let aiSummary = "";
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
            history: (history ?? []).slice(0, 15),
          }),
        },
      ],
    });

    aiSummary = msg.content
      .flatMap((b) => (b.type === "text" ? [b.text] : []))
      .join("");
  } catch {
    aiSummary = "Ringkasan AI belum tersedia.";
  }

  return NextResponse.json({ summary, detail, history, aiSummary });
}