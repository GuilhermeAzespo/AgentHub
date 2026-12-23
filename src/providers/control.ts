// Controle de ritmo por provedor (requisições/minuto + concorrência),
// circuit breaker temporário, cache de respostas idênticas e corte de contexto.
// Estado em globalThis: todas as rotas/missões do processo compartilham a mesma fila.
import { createHash } from "node:crypto";
import { QuotaLedger } from "./budget";

type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

export const realSleep: Sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (ms <= 0) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason instanceof Error ? signal.reason : new Error("abortado"));
      },
      { once: true },
    );
  });

export class RateWaitTooLong extends Error {
  constructor(readonly waitMs: number) {
    super(`fila do provedor exigiria esperar ${Math.round(waitMs / 1000)} s`);
    this.name = "RateWaitTooLong";
  }
}

/** Ritmo de um provedor: janela deslizante de 60 s + semáforo de concorrência. */
export class RateGate {
  private stamps: number[] = [];
  private active = 0;
  private waiters: (() => void)[] = [];

  constructor(
    public rpm: number,
    public concurrency: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: Sleep = realSleep,
  ) {}

  private nextSlotIn(): number {
    const t = this.now();
    this.stamps = this.stamps.filter((s) => t - s < 60_000);
    if (this.stamps.length < this.rpm) return 0;
    return 60_000 - (t - this.stamps[0]) + 5;
  }

  /** Espera a vez (no máximo maxWaitMs) e devolve quanto esperou + a função de liberar. */
  async acquire(maxWaitMs: number, signal?: AbortSignal): Promise<{ waitMs: number; release: () => void }> {
    const start = this.now();
    if (this.active >= this.concurrency) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== go);
          reject(new RateWaitTooLong(maxWaitMs));
        }, maxWaitMs);
        const go = () => {
          clearTimeout(timer);
          resolve();
        };
        this.waiters.push(go);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          this.waiters = this.waiters.filter((w) => w !== go);
          reject(new Error("abortado"));
        }, { once: true });
      });
    }
    this.active++;
    try {
      const wait = this.nextSlotIn();
      const already = this.now() - start;
      if (wait > 0) {
        if (already + wait > maxWaitMs) throw new RateWaitTooLong(already + wait);
        await this.sleep(wait, signal);
      }
    } catch (e) {
      this.releaseSlot();
      throw e;
    }
    this.stamps.push(this.now());
    let released = false;
    return {
      waitMs: this.now() - start,
      release: () => {
        if (released) return;
        released = true;
        this.releaseSlot();
      },
    };
  }

  private releaseSlot() {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
}

export interface BreakerState {
  until: number;
  reason: string;
  kind: "quota" | "down" | "misconfigured";
  /** quando abriu (para a sincronização entre hosts saber se o "ok" do banco é mais novo) */
  since?: number;
}

/** Fila, breaker e cache compartilhados (um registro por processo). */
export class ProviderRegistry {
  private gates = new Map<string, RateGate>();
  readonly breakers = new Map<string, BreakerState>();
  readonly cache = new ResponseCache();
  /** chamadas do dia por provedor e tipo de trabalho (reserva da cota gratuita) */
  readonly ledger = new QuotaLedger();

  constructor(
    readonly now: () => number = Date.now,
    readonly sleep: Sleep = realSleep,
  ) {}

  gate(provider: string, rpm: number, concurrency: number): RateGate {
    let g = this.gates.get(provider);
    if (!g) {
      g = new RateGate(rpm, concurrency, this.now, this.sleep);
      this.gates.set(provider, g);
    }
    g.rpm = rpm;
    g.concurrency = concurrency;
    return g;
  }

  open(provider: string, ms: number, kind: BreakerState["kind"], reason: string) {
    this.breakers.set(provider, { until: kind === "misconfigured" ? Number.MAX_SAFE_INTEGER : this.now() + ms, reason, kind, since: this.now() });
  }

  state(provider: string): BreakerState | null {
    const b = this.breakers.get(provider);
    if (!b) return null;
    if (b.until <= this.now()) {
      this.breakers.delete(provider);
      return null;
    }
    return b;
  }

  /** Decisão do usuário / chave nova / teste ok: libera o provedor. */
  release(provider: string | null) {
    if (provider) this.breakers.delete(provider);
    else this.breakers.clear();
  }
}

const gr = globalThis as unknown as { __agenthubProviderRegistry?: ProviderRegistry };
export function sharedRegistry(): ProviderRegistry {
  return (gr.__agenthubProviderRegistry ??= new ProviderRegistry());
}

/** Cache LRU simples de respostas validadas (mesmo pedido → mesma resposta). */
export class ResponseCache {
  private map = new Map<string, { at: number; value: { text: string; model: string; provider: string; inputTokens: number; outputTokens: number } }>();
  constructor(
    private readonly max = 300,
    private readonly ttlMs = 60 * 60_000,
  ) {}

  static key(parts: unknown[]): string {
    return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  }

  get(key: string, now = Date.now()) {
    const hit = this.map.get(key);
    if (!hit) return null;
    if (now - hit.at > this.ttlMs) {
      this.map.delete(key);
      return null;
    }
    this.map.delete(key);
    this.map.set(key, hit);
    return hit.value;
  }

  set(key: string, value: { text: string; model: string; provider: string; inputTokens: number; outputTokens: number }, now = Date.now()) {
    this.map.set(key, { at: now, value });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }

  clear() {
    this.map.clear();
  }
}

/**
 * Economia de contexto: se o prompt passar do limite, corta o miolo dos
 * maiores blocos (código, saídas anteriores) mantendo começo e fim, e marca o
 * corte no texto. Devolve quantos caracteres saíram.
 */
export function trimContext(prompt: string, maxChars: number): { prompt: string; trimmed: number } {
  if (prompt.length <= maxChars) return { prompt, trimmed: 0 };
  // 1) blocos cercados (```...```) muito grandes primeiro
  let text = prompt;
  const blocks = [...text.matchAll(/```[\s\S]*?```/g)].map((m) => ({ start: m.index ?? 0, len: m[0].length })).sort((a, b) => b.len - a.len);
  for (const b of blocks) {
    if (text.length <= maxChars) break;
    const excess = text.length - maxChars;
    const block = text.slice(b.start, b.start + b.len);
    if (block.length < 1200) continue;
    const cut = Math.min(excess + 200, block.length - 800);
    if (cut <= 0) continue;
    const keepHead = Math.floor((block.length - cut) * 0.6);
    const keepTail = block.length - cut - keepHead;
    const marker = `\n[... ${cut} caracteres cortados para economizar contexto ...]\n`;
    const shortened = block.slice(0, keepHead) + marker + block.slice(block.length - keepTail);
    text = text.slice(0, b.start) + shortened + text.slice(b.start + b.len);
    // posições mudaram: recalcula na próxima chamada
    return finish(prompt, trimContextLoose(text, maxChars));
  }
  return finish(prompt, trimContextLoose(text, maxChars));
}

function trimContextLoose(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const marker = `\n\n[... trecho intermediário resumido: ${text.length - maxChars} caracteres cortados para economizar contexto ...]\n\n`;
  const budget = Math.max(0, maxChars - marker.length);
  const head = Math.floor(budget * 0.65);
  const tail = budget - head;
  return text.slice(0, head) + marker + text.slice(text.length - tail);
}

function finish(original: string, text: string) {
  return { prompt: text, trimmed: Math.max(0, original.length - text.length) };
}
