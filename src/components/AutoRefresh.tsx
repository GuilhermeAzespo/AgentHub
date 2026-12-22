"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Recarrega os dados do server component periodicamente enquanto active=true. */
export function AutoRefresh({ active, intervalMs = 1500 }: { active: boolean; intervalMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => router.refresh(), intervalMs);
    return () => clearInterval(t);
  }, [active, intervalMs, router]);
  if (!active) return null;
  return (
    <span className="inline-flex items-center gap-2 text-xs text-cyan-300">
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan-400" /> ao vivo
    </span>
  );
}
