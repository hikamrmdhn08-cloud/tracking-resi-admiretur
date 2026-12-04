"use client";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";

const COURIERS = [
  { code: "gtl", name: "GTL" },
  { code: "jne", name: "JNE" },
  { code: "jnt", name: "J&T" },
  { code: "sicepat", name: "SiCepat" },
  { code: "anteraja", name: "AnterAja" },
  { code: "ninja", name: "Ninja Xpress" },
  { code: "pos", name: "POS Indonesia" },
  { code: "tiki", name: "TIKI" },
];

const MAX_BULK = 50;
const CONCURRENCY = 4;
const REQUEST_TIMEOUT_MS = 15000;

const RUNNING_TEXT_ITEMS = [
  "Semangat Admin Retur! Satu per satu resi dilacak biar paket retur cepat beres dan rapi 💪✨",
  "Teliti cek status & riwayat perjalanan paket — tidak ada retur yang terlewat hari ini 📦🔎",
  "Fokus, tetap ceria, dan rekap CSV siap diunduh kapan saja untuk laporan tim 🌸📊",
];

type HistoryItem = { date: string; desc: string; location?: string };

type TrackItemResult = {
  awb: string;
  courier: string;
  courierName: string;
  ok: boolean;
  status: string;
  lastUpdate: string;
  lastDesc: string;
  aiSummary: string;
  history: HistoryItem[];
  error?: string;
};

function parseAwbs(raw: string): string[] {
  const parts = raw
    .split(/[\n,;\t\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return Array.from(new Set(parts));
}

export default function Home() {
  const [rawAwbs, setRawAwbs] = useState("");
  const [courier, setCourier] = useState("gtl");
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [results, setResults] = useState<TrackItemResult[]>([]);
  const [filterStatus, setFilterStatus] = useState<string>("ALL");
  const [expandedAwb, setExpandedAwb] = useState<string | null>(null);
  const [limitWarning, setLimitWarning] = useState("");
  const [pausedTicker, setPausedTicker] = useState(false);

  const runIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      runIdRef.current += 1;
      abortControllerRef.current?.abort();
    };
  }, []);

  const parsedAwbs = useMemo(() => parseAwbs(rawAwbs), [rawAwbs]);
  const isOverLimit = parsedAwbs.length > MAX_BULK;

  async function trackSingle(
    awb: string,
    courierCode: string,
    signal: AbortSignal
  ): Promise<TrackItemResult> {
    const courierName =
      COURIERS.find((c) => c.code === courierCode)?.name ?? courierCode.toUpperCase();

    const timeoutId = window.setTimeout(() => {
      abortControllerRef.current?.abort();
    }, REQUEST_TIMEOUT_MS);

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal.addEventListener("abort", onAbort);

    const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    window.clearTimeout(timeoutId);

    try {
      const res = await fetch("/api/track", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ awb, courier: courierCode }),
        signal: controller.signal,
      });

      const json = await res.json();
      if (!res.ok) {
        return {
          awb,
          courier: courierCode,
          courierName,
          ok: false,
          status: "GAGAL / NOT FOUND",
          lastUpdate: "-",
          lastDesc: json.error || "Data tidak ditemukan",
          aiSummary: "",
          history: [],
          error: json.error || "Data tidak ditemukan",
        };
      }

      const history: HistoryItem[] = Array.isArray(json.history) ? json.history : [];
      const latest = history[0];

      return {
        awb,
        courier: courierCode,
        courierName,
        ok: true,
        status: json.summary?.status || "UNKNOWN",
        lastUpdate: latest?.date || "-",
        lastDesc: latest?.desc || "-",
        aiSummary: json.aiSummary || "",
        history,
      };
    } catch (e: unknown) {
      const isAbort = e instanceof DOMException && e.name === "AbortError";
      const msg = isAbort
        ? "Waktu habis / dibatalkan"
        : e instanceof Error
        ? e.message
        : "Kesalahan jaringan";
      return {
        awb,
        courier: courierCode,
        courierName,
        ok: false,
        status: isAbort ? "TIMEOUT / DIBATALKAN" : "ERROR",
        lastUpdate: "-",
        lastDesc: msg,
        aiSummary: "",
        history: [],
        error: msg,
      };
    } finally {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }

  async function handleBulkTrack() {
    const list = parsedAwbs.slice(0, MAX_BULK);
    if (list.length === 0) return;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const currentRunId = ++runIdRef.current;

    if (parsedAwbs.length > MAX_BULK) {
      setLimitWarning(
        `Terdeteksi ${parsedAwbs.length} resi. Hanya ${MAX_BULK} resi pertama yang diproses.`
      );
    } else {
      setLimitWarning("");
    }

    setLoading(true);
    setResults([]);
    setExpandedAwb(null);
    setFilterStatus("ALL");
    setProgress({ done: 0, total: list.length });

    let cursor = 0;
    let doneCount = 0;

    async function worker() {
      while (cursor < list.length) {
        if (currentRunId !== runIdRef.current || controller.signal.aborted) {
          return;
        }
        const index = cursor++;
        const itemResult = await trackSingle(list[index], courier, controller.signal);
        if (currentRunId !== runIdRef.current || controller.signal.aborted) {
          return;
        }

        doneCount += 1;
        setProgress({ done: doneCount, total: list.length });
        setResults((prev) => {
          const next = [...prev];
          next[index] = itemResult;
          return next;
        });
      }
    }

    const workers = Array.from({ length: Math.min(CONCURRENCY, list.length) }, () =>
      worker()
    );
    await Promise.all(workers);

    if (currentRunId === runIdRef.current) {
      setLoading(false);
    }
  }

  function handleReset() {
    runIdRef.current += 1;
    abortControllerRef.current?.abort();
    setLoading(false);
    setProgress({ done: 0, total: 0 });
    setRawAwbs("");
    setResults([]);
    setExpandedAwb(null);
    setLimitWarning("");
  }

  function handleExportCsv() {
    const compactResults = results.filter(Boolean);
    if (compactResults.length === 0) return;
    const header = ["No", "Kurir", "Nomor Resi", "Status", "Update Terakhir", "Keterangan Terakhir"];
    const rows = compactResults.map((r, idx) => [
      String(idx + 1),
      r.courierName,
      r.awb,
      r.status,
      r.lastUpdate,
      r.lastDesc.replace(/[\r\n]+/g, " "),
    ]);

    const csv = [header, ...rows]
      .map((cols) => cols.map((v) => `"${v.replace(/"/g, '""')}"`).join(","))
      .join("\n");

    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `hasil-cek-resi-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const compactResults = useMemo(() => results.filter(Boolean), [results]);

  const summaryCounts = useMemo(() => {
    let delivered = 0;
    let inTransit = 0;
    let failed = 0;
    for (const r of compactResults) {
      if (!r.ok) failed++;
      else if (r.status.toUpperCase().includes("DELIVERED")) delivered++;
      else inTransit++;
    }
    return { delivered, inTransit, failed };
  }, [compactResults]);

  const filteredResults = useMemo(() => {
    if (filterStatus === "ALL") return compactResults;
    if (filterStatus === "DELIVERED") {
      return compactResults.filter((r) => r.ok && r.status.toUpperCase().includes("DELIVERED"));
    }
    if (filterStatus === "PROCESS") {
      return compactResults.filter((r) => r.ok && !r.status.toUpperCase().includes("DELIVERED"));
    }
    return compactResults.filter((r) => !r.ok);
  }, [compactResults, filterStatus]);

  return (
    <main className="min-h-screen bg-pink-100 px-4 py-10 text-gray-900">
      <style>{`
        @keyframes adhireturMarquee {
          0% { transform: translateX(0%); }
          100% { transform: translateX(-50%); }
        }
        .adhiretur-marquee-track {
          display: flex;
          width: max-content;
          animation: adhireturMarquee 26s linear infinite;
        }
        .adhiretur-marquee-track.paused {
          animation-play-state: paused;
        }
      `}</style>

      <h1 className="mb-2 text-center text-3xl font-bold text-pink-950">
        Tracking Resi AdminRetur{" "}
        <span className="mt-1 inline-block rounded-full bg-pink-200 px-3 py-0.5 text-sm font-semibold text-pink-900 align-middle">
          Batas {MAX_BULK} resi per proses
        </span>
      </h1>
      <p className="mb-4 text-center text-pink-800">
        Tempel daftar nomor resi dari Excel/Sheets (1 baris 1 resi atau pisahkan koma)
      </p>

      <div className="mx-auto mb-8 flex max-w-4xl items-center gap-2 overflow-hidden rounded-full border border-pink-200 bg-white/90 px-4 py-2 shadow-sm">
        <span className="shrink-0 rounded-full bg-pink-600 px-2.5 py-0.5 text-xs font-bold text-white">
          LIVE 🌸
        </span>
        <div
          className="min-w-0 flex-1 overflow-hidden"
          onMouseEnter={() => setPausedTicker(true)}
          onMouseLeave={() => setPausedTicker(false)}
        >
          <div className={`adhiretur-marquee-track ${pausedTicker ? "paused" : ""}`}>
            {[0, 1].map((dup) => (
              <div
                key={dup}
                className="flex shrink-0 items-center gap-8 pr-8 text-xs font-medium text-pink-900 sm:text-sm"
              >
                {RUNNING_TEXT_ITEMS.map((text, idx) => (
                  <span key={`${dup}-${idx}`} className="whitespace-nowrap">
                    {text}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
        <button
          type="button"
          onClick={() => setPausedTicker((prev) => !prev)}
          className="shrink-0 rounded-full border border-pink-200 bg-pink-50 px-2.5 py-0.5 text-xs font-semibold text-pink-800 hover:bg-pink-100"
          title={pausedTicker ? "Lanjutkan teks berjalan" : "Jeda teks berjalan"}
        >
          {pausedTicker ? "▶ Jalan" : "⏸ Jeda"}
        </button>
      </div>

      <div className="mx-auto max-w-4xl rounded-2xl border border-pink-200 bg-white p-6 shadow-xl">
        <div className="mb-4 grid gap-4 md:grid-cols-3">
          <div>
            <label className="mb-1 block text-sm font-medium">Kurir</label>
            <select
              value={courier}
              onChange={(e) => setCourier(e.target.value)}
              disabled={loading}
              className="w-full rounded-lg border border-pink-200 p-3"
            >
              {COURIERS.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <div className="mb-1 flex items-center justify-between">
              <label className="text-sm font-medium">
                Daftar Nomor Resi (otomatis hapus duplikat)
              </label>
              <span
                className={`text-xs font-semibold ${
                  isOverLimit ? "text-red-600" : "text-gray-600"
                }`}
              >
                {parsedAwbs.length} terinput · Batas {MAX_BULK} resi per proses
              </span>
            </div>
            <textarea
              rows={5}
              value={rawAwbs}
              onChange={(e) => setRawAwbs(e.target.value)}
              disabled={loading}
              placeholder={"GTL7300242411\nTKP8034106206\n..."}
              className="w-full rounded-lg border border-pink-200 p-3 font-mono text-sm"
            />
          </div>
        </div>

        {isOverLimit && (
          <p className="mb-3 text-xs text-amber-700">
            Jumlah resi melebihi batas {MAX_BULK} resi per proses. Sistem hanya akan memproses{" "}
            {MAX_BULK} resi pertama.
          </p>
        )}

        {limitWarning && (
          <p className="mb-3 text-xs font-medium text-amber-700">{limitWarning}</p>
        )}

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={handleBulkTrack}
            disabled={loading || parsedAwbs.length === 0}
            className="flex-1 rounded-lg bg-pink-600 p-3 font-semibold text-white hover:bg-pink-700 disabled:opacity-50"
          >
            {loading
              ? `Melacak (${progress.done}/${progress.total})...`
              : `Lacak ${Math.min(parsedAwbs.length, MAX_BULK)} Resi`}
          </button>

          <button
            type="button"
            onClick={handleReset}
            className="rounded-lg border border-pink-200 px-4 py-3 text-sm font-medium text-gray-700 hover:bg-pink-50"
          >
            Reset
          </button>
        </div>

        {loading && progress.total > 0 && (
          <div className="mt-4">
            <div className="h-2 w-full overflow-hidden rounded-full bg-pink-100">
              <div
                className="h-full bg-pink-600 transition-all"
                style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {compactResults.length > 0 && (
        <div className="mx-auto mt-6 max-w-4xl rounded-2xl border border-pink-200 bg-white p-6 shadow-xl">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setFilterStatus("ALL")}
                className={`rounded-full px-3 py-1.5 ${
                  filterStatus === "ALL"
                    ? "bg-pink-600 text-white"
                    : "bg-gray-100 text-gray-700"
                }`}
              >
                Semua ({compactResults.length})
              </button>
              <button
                type="button"
                onClick={() => setFilterStatus("DELIVERED")}
                className={`rounded-full px-3 py-1.5 ${
                  filterStatus === "DELIVERED"
                    ? "bg-green-600 text-white"
                    : "bg-green-50 text-green-700"
                }`}
              >
                Delivered ({summaryCounts.delivered})
              </button>
              <button
                type="button"
                onClick={() => setFilterStatus("PROCESS")}
                className={`rounded-full px-3 py-1.5 ${
                  filterStatus === "PROCESS"
                    ? "bg-amber-600 text-white"
                    : "bg-amber-50 text-amber-700"
                }`}
              >
                Dalam Proses ({summaryCounts.inTransit})
              </button>
              <button
                type="button"
                onClick={() => setFilterStatus("FAILED")}
                className={`rounded-full px-3 py-1.5 ${
                  filterStatus === "FAILED"
                    ? "bg-red-600 text-white"
                    : "bg-red-50 text-red-700"
                }`}
              >
                Not Found / Error ({summaryCounts.failed})
              </button>
            </div>

            <button
              type="button"
              onClick={handleExportCsv}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              Download CSV
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b bg-pink-50 text-xs uppercase text-gray-600">
                  <th className="p-3">No</th>
                  <th className="p-3">Resi</th>
                  <th className="p-3">Status</th>
                  <th className="p-3">Update Terakhir</th>
                  <th className="p-3">Keterangan</th>
                  <th className="p-3">Detail</th>
                </tr>
              </thead>
              <tbody>
                {filteredResults.map((item, idx) => {
                  const isOpen = expandedAwb === item.awb;
                  return (
                    <Fragment key={`${item.awb}-${idx}`}>
                      <tr className="border-b hover:bg-pink-50/40">
                        <td className="p-3 text-gray-500">{idx + 1}</td>
                        <td className="p-3 font-mono font-semibold">{item.awb}</td>
                        <td className="p-3">
                          <span
                            className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                              !item.ok
                                ? "bg-red-100 text-red-700"
                                : item.status.toUpperCase().includes("DELIVERED")
                                ? "bg-green-100 text-green-700"
                                : "bg-amber-100 text-amber-700"
                            }`}
                          >
                            {item.status}
                          </span>
                        </td>
                        <td className="p-3 text-xs text-gray-500">{item.lastUpdate}</td>
                        <td className="p-3 text-xs text-gray-700">{item.lastDesc}</td>
                        <td className="p-3">
                          {item.history.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setExpandedAwb(isOpen ? null : item.awb)}
                              className="text-xs font-semibold text-pink-700 hover:underline"
                            >
                              {isOpen ? "Tutup" : `Riwayat (${item.history.length})`}
                            </button>
                          )}
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="border-b bg-pink-50/60">
                          <td colSpan={6} className="p-4">
                            {item.aiSummary && (
                              <p className="mb-3 rounded bg-white p-2.5 text-xs text-gray-700">
                                <strong>Ringkasan AI:</strong> {item.aiSummary}
                              </p>
                            )}
                            <ul className="space-y-2 border-l-2 border-pink-300 pl-3">
                              {item.history.map((h, hIdx) => (
                                <li key={hIdx}>
                                  <p className="text-xs text-gray-500">{h.date}</p>
                                  <p className="text-xs text-gray-800">{h.desc}</p>
                                </li>
                              ))}
                            </ul>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <img
        src="/teddy-bear.jpg"
        alt="Karakter Teddy Bear Pink"
        className="pointer-events-none fixed bottom-4 right-4 z-10 w-32 rounded-2xl object-cover shadow-lg md:w-40"
      />
    </main>
  );
}