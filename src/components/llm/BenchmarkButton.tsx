"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

/** Inicia o benchmark depois de avisar quanto vai consumir; atualiza a tela enquanto roda. */
export function BenchmarkButton({ targets, profile, running }: { targets: string[]; profile: string; running: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const calls = targets.length * 3;

  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(t);
  }, [running, router]);

  async function start() {
    const warn =
      profile === "mock"
        ? "Rodar o benchmark em modo simulação (MockProvider, sem consumir cota)?"
        : `O benchmark faz cerca de ${calls} chamada(s) (até o dobro com reparo/retry) em: ${targets.join(", ")}. Isso consome cota gratuita. Continuar?`;
    if (!confirm(warn)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/llm/benchmark", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `Erro ${res.status}`);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button className="btn-primary" disabled={busy || running || targets.length === 0} onClick={start}>
        {running ? "Benchmark rodando…" : busy ? "Iniciando…" : "Rodar benchmark"}
      </button>
      {error && <span className="text-xs text-rose-300">{error}</span>}
    </span>
  );
}
