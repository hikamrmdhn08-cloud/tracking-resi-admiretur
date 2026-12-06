"use client";

import { useState } from "react";

// Hanya terima alamat tujuan di dalam situs ini (cegah open redirect)
function safeNext(): string {
  const next = new URLSearchParams(window.location.search).get("next") ?? "/";
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) {
    return "/";
  }
  return next;
}

export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return;
    setError("");
    setLoading(true);

    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });

      if (res.ok) {
        // Muat ulang penuh supaya cookie sesi langsung dipakai
        window.location.href = safeNext();
        return;
      }

      const data = await res.json().catch(() => ({}));
      setError(data.error ?? "Gagal masuk. Coba lagi.");
    } catch {
      setError("Tidak bisa terhubung ke server. Coba lagi.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "24px",
        background: "#fce4f1",
        fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
      }}
    >
      <form
        onSubmit={handleSubmit}
        style={{
          width: "100%",
          maxWidth: 380,
          background: "#ffffff",
          borderRadius: 20,
          padding: 28,
          boxShadow: "0 10px 30px rgba(190, 24, 93, 0.15)",
        }}
      >
        <h1 style={{ margin: 0, fontSize: 22, color: "#6b0f3a" }}>
          Tracking Resi AdminRetur
        </h1>
        <p style={{ margin: "6px 0 20px", fontSize: 14, color: "#9d174d" }}>
          Masuk dulu untuk melanjutkan.
        </p>

        <label
          htmlFor="username"
          style={{ display: "block", fontSize: 14, color: "#374151", marginBottom: 6 }}
        >
          Username
        </label>
        <input
          id="username"
          type="text"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          style={{
            width: "100%",
            boxSizing: "border-box",
            padding: "10px 12px",
            fontSize: 16,
            border: "1px solid #f9a8d4",
            borderRadius: 10,
            marginBottom: 14,
            outline: "none",
          }}
        />

        <label
          htmlFor="password"
          style={{ display: "block", fontSize: 14, color: "#374151", marginBottom: 6 }}
        >
          Password
        </label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          style={{
            width: "100%",
            boxSizing: "border-box",
            padding: "10px 12px",
            fontSize: 16,
            border: "1px solid #f9a8d4",
            borderRadius: 10,
            marginBottom: 14,
            outline: "none",
          }}
        />

        {error && (
          <p
            role="alert"
            style={{
              margin: "0 0 14px",
              padding: "10px 12px",
              fontSize: 14,
              color: "#991b1b",
              background: "#fee2e2",
              borderRadius: 10,
            }}
          >
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={loading}
          style={{
            width: "100%",
            padding: "12px",
            fontSize: 16,
            fontWeight: 600,
            color: "#ffffff",
            background: loading ? "#f9a8d4" : "#ec4899",
            border: "none",
            borderRadius: 10,
            cursor: loading ? "default" : "pointer",
          }}
        >
          {loading ? "Memeriksa..." : "Masuk"}
        </button>
      </form>
    </main>
  );
}
