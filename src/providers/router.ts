// RouterProvider: implementa a mesma interface LLMProvider, mas escolhe o
// provedor/modelo pelo agente (tabela de roteamento), respeita a fila e o
// breaker de cada provedor, faz retry com backoff (Retry-After), repara saída
// inválida uma vez e só então tenta o próximo GRATUITO. Nunca cai para pago.
import { randomUUID } from "node:crypto";
import { createAdapter, type ChatAdapter, type FetchFn } from "./adapters";
import { PROVIDERS, type ProviderId, type RouteEntry } from "./catalog";
import { ProviderRegistry, RateWaitTooLong, ResponseCache, trimContext } from "./control";
import { quotaDayStart, workClassOf } from "./budget";
import { CAUSE_LABEL, DAILY_PROBE_MS, estimateRetry } from "./diagnosis";
import { priceFor, type LlmConfig, type Profile } from "./settings";
import {
  ProviderCallError,
  ProviderDecisionError,
  QuotaExhaustedError,
  type CallMeta,
  type LLMProvider,
  type LLMRequest,
  type LLMResponse,
} from "./types";

export interface LlmCallLog {
  callId: string;
  missionId: string | null;
  taskId: string | null;
  agentSlug: string | null;
  purpose: string;
  profile: string;
  provider: string;
  model: string;
  status: "SUCCESS" | "ERROR" | "BLOCKED" | "SKIPPED";
  errorKind?: string | null;
  errorCause?: string | null;
  httpStatus?: number | null;
  error?: string | null;
  isFallback: boolean;
  retryIndex: number;
  repair: boolean;
  cached: boolean;
  latencyMs: number;
  waitMs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  contextTrimmed: number;
  benchmarkId?: string | null;
}

export interface CallLogger {
  log(entry: LlmCallLog): void;
  health(provider: string, patch: HealthPatch): void;
}

export interface HealthPatch {
  status: string;
  error?: string | null;
  ok?: boolean;
  cooldownUntil?: Date | null;
  cause?: string | null;
  httpStatus?: number | null;
  model?: string | null;
  retryAt?: Date | null;
  retrySource?: "provider" | "estimate" | null;
  breakerKind?: string | null;
}

export const nullLogger: CallLogger = { log() {}, health() {} };

interface Candidate {
  provider: ProviderId;
  model: string;
  paid: boolean;
}

export interface RouterOptions {
  config: LlmConfig;
  profile: Exclude<Profile, "mock">;
  registry: ProviderRegistry;
  logger?: CallLogger;
  fetchFn?: FetchFn;
  /** adaptadores prontos (testes) */
  adapters?: Partial<Record<ProviderId, ChatAdapter>>;
  /** espera máxima para respeitar Retry-After no mesmo provedor antes de ir ao próximo */
  maxRetryWaitMs?: number;
  /** espera máxima na fila do provedor */
  maxQueueWaitMs?: number;
  maxRetries?: number;
  /** consumo pago já feito na missão (para o orçamento) */
  paidSpentUsd?: (missionId: string) => Promise<number>;
}

const DEFAULT_COOLDOWN_MS = 60_000;

export class RouterProvider implements LLMProvider {
  readonly isMock = false;
  readonly id: string;
  readonly defaultModel: string;
  private readonly cfg: LlmConfig;
  private readonly logger: CallLogger;
  private readonly maxRetryWaitMs: number;
  private readonly maxQueueWaitMs: number;
  private readonly maxRetries: number;

  constructor(private readonly o: RouterOptions) {
    this.cfg = o.config;
    this.id = o.profile;
    this.logger = o.logger ?? nullLogger;
    this.maxRetryWaitMs = o.maxRetryWaitMs ?? 8_000;
    this.maxQueueWaitMs = o.maxQueueWaitMs ?? 20_000;
    this.maxRetries = o.maxRetries ?? 2;
    const first = this.chainFor("default")[0];
    this.defaultModel = first ? this.cfg.models[first.provider][first.tier] : "sem-modelo";
  }

  release(provider: string | null) {
    this.o.registry.release(provider);
  }

  private adapter(provider: ProviderId): ChatAdapter | null {
    const ready = this.o.adapters?.[provider];
    if (ready) return ready;
    const key = this.cfg.keys[provider]?.value;
    if (!key) return null;
    return createAdapter(provider, key, this.o.fetchFn);
  }

  chainFor(agentSlug: string | undefined): RouteEntry[] {
    return this.cfg.routing[agentSlug ?? ""] ?? this.cfg.routing.default ?? [];
  }

  /** Candidatos em ordem: pago do agente (só no perfil paid) + cadeia gratuita. */
  private candidates(req: LLMRequest): Candidate[] {
    if (req.only) {
      const p = req.only.provider as ProviderId;
      return [{ provider: p, model: req.only.model, paid: PROVIDERS[p]?.kind === "paid" }];
    }
    const out: Candidate[] = [];
    const paid = this.cfg.paidRouting[req.agentSlug ?? ""];
    if (paid) out.push({ provider: paid.provider, model: paid.model, paid: true });
    for (const e of this.chainFor(req.agentSlug)) {
      const model = this.cfg.models[e.provider][e.tier];
      if (!out.some((c) => c.provider === e.provider && c.model === model)) out.push({ provider: e.provider, model, paid: false });
    }
    return out;
  }

  async complete(req: LLMRequest): Promise<LLMResponse> {
    const callId = randomUUID();
    const reg = this.o.registry;
    const base = {
      callId,
      missionId: req.missionId ?? null,
      taskId: req.taskId ?? null,
      agentSlug: req.agentSlug ?? null,
      purpose: req.purpose,
      profile: this.id,
      benchmarkId: req.benchmarkId ?? null,
    };
    const { prompt, trimmed } = trimContext(req.prompt, this.cfg.maxInputChars);
    const meta: CallMeta = { profile: this.id, provider: "", model: "", attempts: 0, retries: 0, fallbacks: 0, quotaWaitMs: 0, contextTrimmed: trimmed, cached: false, errorKind: null };
    const log = (c: Candidate, e: Partial<LlmCallLog> & Pick<LlmCallLog, "status">) =>
      this.logger.log({
        ...base,
        provider: c.provider,
        model: c.model,
        errorKind: null,
        httpStatus: null,
        error: null,
        isFallback: false,
        retryIndex: 0,
        repair: false,
        cached: false,
        latencyMs: 0,
        waitMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        contextTrimmed: trimmed,
        ...e,
      });

    const all = this.candidates(req);
    const workClass = workClassOf(req.purpose);
    // Cache: o mesmo pedido (sistema + prompt + cadeia) devolve a mesma resposta já validada.
    const cacheKey = req.only || req.purpose === "health" || req.benchmarkId ? null : ResponseCache.key([req.purpose, req.system, prompt, all.map((c) => `${c.provider}:${c.model}`)]);
    if (cacheKey) {
      const hit = reg.cache.get(cacheKey, reg.now());
      if (hit) {
        meta.provider = hit.provider;
        meta.model = hit.model;
        meta.cached = true;
        log({ provider: hit.provider as ProviderId, model: hit.model, paid: false }, { status: "SUCCESS", cached: true, inputTokens: 0, outputTokens: 0 });
        return { text: hit.text, model: hit.model, inputTokens: 0, outputTokens: 0, costUsd: 0, meta };
      }
    }

    let tried = 0; // provedores efetivamente chamados
    let anyKey = false;
    let sensitiveBlocked: Candidate | null = null;
    const retryAts: number[] = [];
    const failures: string[] = [];
    let lastInvalid: ProviderCallError | null = null;
    let lastBadRequest: ProviderCallError | null = null;

    for (const c of all) {
      const def = PROVIDERS[c.provider];
      // --- bloqueios antes de enviar qualquer coisa
      if (c.paid) {
        const why = await this.paidBlockReason(req);
        if (why) {
          log(c, { status: "BLOCKED", errorKind: "paid_blocked", error: why });
          if (req.only) throw new ProviderDecisionError("paid", `Modelo pago bloqueado: ${why}`, c.provider, meta);
          continue; // nunca é fallback de nada: só pula para os gratuitos
        }
      }
      const adapter = this.adapter(c.provider);
      if (!adapter) {
        log(c, { status: "SKIPPED", errorKind: "no_key", error: `${def.name} sem chave configurada.` });
        continue;
      }
      anyKey = true;
      if (!c.paid && def.dataUseOnFree && req.sensitive && !req.allowDataUse) {
        log(c, { status: "BLOCKED", errorKind: "sensitive_blocked", error: `Missão sensível: ${def.name} gratuito pode usar o conteúdo.` });
        sensitiveBlocked ??= c;
        continue;
      }
      const br = reg.state(c.provider);
      if (br) {
        log(c, { status: "SKIPPED", errorKind: br.kind === "misconfigured" ? "misconfigured" : "circuit_open", error: br.reason });
        if (br.kind !== "misconfigured") retryAts.push(br.until);
        failures.push(`${def.name}: ${br.reason}`);
        continue;
      }
      // Reserva: trabalho comum não come a cota guardada para segurança e aprovações.
      if (!c.paid && !req.only) {
        const b = reg.ledger.check(c.provider, workClass, this.cfg.dailyCalls?.[c.provider] ?? 0, this.cfg.reservePct ?? 30, reg.now());
        if (!b.allowed) {
          log(c, { status: "SKIPPED", errorKind: "reserved", error: `${def.name}: ${b.reason}` });
          retryAts.push(quotaDayStart(c.provider, reg.now()) + 86_400_000);
          failures.push(`${def.name}: cota restante reservada para segurança e aprovações`);
          continue;
        }
      }

      const isFallback = tried > 0;
      if (isFallback) meta.fallbacks++;
      tried++;
      const rate = this.cfg.rates[c.provider];
      const gate = reg.gate(c.provider, rate.rpm, rate.concurrency);
      let repairDone = false;
      let currentPrompt = prompt;

      for (let retry = 0; ; retry++) {
        let slot: { waitMs: number; release: () => void };
        try {
          slot = await gate.acquire(this.maxQueueWaitMs, req.signal);
        } catch (e) {
          if (e instanceof RateWaitTooLong) {
            log(c, { status: "SKIPPED", errorKind: "quota", error: `Fila do ${def.name} cheia (${Math.round(e.waitMs / 1000)} s).`, isFallback });
            retryAts.push(reg.now() + e.waitMs);
            failures.push(`${def.name}: fila cheia`);
            break;
          }
          throw e;
        }
        meta.quotaWaitMs += slot.waitMs;
        const t0 = reg.now();
        meta.attempts++;
        if (retry > 0) meta.retries++;
        if (!c.paid) reg.ledger.add(c.provider, workClass, 1, reg.now());
        try {
          const signal = req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(this.cfg.callTimeoutMs)]) : AbortSignal.timeout(this.cfg.callTimeoutMs);
          const r = await adapter.chat({ model: c.model, system: req.system, prompt: currentPrompt, maxTokens: req.maxTokens, signal });
          slot.release();
          const price = priceFor(this.cfg, c.provider, c.model) ?? { inputPerMTok: 0, outputPerMTok: 0 };
          const costUsd = (r.inputTokens * price.inputPerMTok + r.outputTokens * price.outputPerMTok) / 1_000_000;
          const latencyMs = reg.now() - t0;
          if (req.validate) {
            try {
              req.validate(r.text);
            } catch (ve) {
              const why = (ve as Error).message.slice(0, 300);
              log(c, { status: "ERROR", errorKind: "invalid", error: `Saída inválida: ${why}`, isFallback, retryIndex: retry, repair: repairDone, latencyMs, waitMs: slot.waitMs, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd, model: r.model });
              meta.errorKind = "invalid";
              if (!repairDone) {
                // Uma tentativa de reparo no mesmo provedor.
                repairDone = true;
                currentPrompt = `${prompt}\n\n---\nSua resposta anterior não seguiu o formato exigido (${why}). Responda de novo SOMENTE com a saída no formato pedido, sem texto extra.`;
                continue;
              }
              lastInvalid = new ProviderCallError("invalid", `${def.name}: saída inválida mesmo após reparo (${why}).`);
              failures.push(`${def.name}: saída inválida`);
              break; // fallback para o próximo gratuito
            }
          }
          log(c, { status: "SUCCESS", isFallback, retryIndex: retry, repair: repairDone, latencyMs, waitMs: slot.waitMs, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd, model: r.model });
          this.logger.health(c.provider, { status: "ok", ok: true, model: r.model });
          meta.provider = c.provider;
          meta.model = r.model;
          meta.errorKind = null;
          if (cacheKey) reg.cache.set(cacheKey, { text: r.text, model: r.model, provider: c.provider, inputTokens: r.inputTokens, outputTokens: r.outputTokens }, reg.now());
          return { text: r.text, model: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd, meta };
        } catch (err) {
          slot.release();
          if (req.signal?.aborted) throw err; // tempo da tarefa esgotou: o motor trata
          const e = err instanceof ProviderCallError ? err : new ProviderCallError("unavailable", (err as Error).message);
          const latencyMs = reg.now() - t0;
          log(c, { status: "ERROR", errorKind: e.kind, errorCause: e.cause, httpStatus: e.status, error: e.message.slice(0, 500), isFallback, retryIndex: retry, repair: repairDone, latencyMs, waitMs: slot.waitMs });
          const diag = { cause: e.cause, httpStatus: e.status, model: c.model };
          meta.errorKind = e.kind;

          if (e.kind === "auth" || e.kind === "model_not_found") {
            // Configuração errada: não tenta os outros em silêncio.
            reg.open(c.provider, 0, "misconfigured", e.message);
            this.logger.health(c.provider, { status: "misconfigured", error: e.message, ...diag, retryAt: null, retrySource: null, breakerKind: "misconfigured", cooldownUntil: null });
            throw new ProviderDecisionError("auth", e.message, c.provider, meta);
          }
          if (e.kind === "bad_request") {
            lastBadRequest = e;
            failures.push(e.message);
            break;
          }
          if (e.kind === "quota") {
            const wait = e.retryAfterMs ?? null;
            if (wait !== null && wait <= this.maxRetryWaitMs && retry < this.maxRetries) {
              meta.quotaWaitMs += wait;
              await reg.sleep(wait, req.signal);
              continue;
            }
            // Sem informação do provedor: estimativa (marcada como tal) e sonda periódica.
            const est = wait === null ? estimateRetry(c.provider, e.cause, reg.now()) : null;
            const cool = wait ?? (e.cause === "quota_daily" || e.cause === "credits_required" ? DAILY_PROBE_MS : DEFAULT_COOLDOWN_MS);
            const label = e.cause === "quota_daily" ? "cota diária esgotada" : e.cause === "credits_required" ? "provedor pede crédito" : "limite por minuto";
            reg.open(c.provider, cool, "quota", label);
            this.logger.health(c.provider, { status: "quota", error: e.message, ...diag, cooldownUntil: new Date(reg.now() + cool), retryAt: new Date(wait !== null ? reg.now() + wait : (est ?? reg.now() + cool)), retrySource: wait !== null ? "provider" : "estimate", breakerKind: "quota" });
            retryAts.push(reg.now() + cool);
            failures.push(`${def.name}: ${label}`);
            break;
          }
          // indisponível / timeout: backoff curto e depois o próximo
          if (e.kind === "unavailable" && retry < this.maxRetries) {
            const backoff = Math.min(this.maxRetryWaitMs, e.retryAfterMs ?? 1000 * 2 ** retry);
            await reg.sleep(backoff, req.signal);
            continue;
          }
          if (e.kind === "invalid" && !repairDone) {
            repairDone = true;
            continue;
          }
          const downWait = e.retryAfterMs ?? DEFAULT_COOLDOWN_MS;
          const why = CAUSE_LABEL[e.cause].toLowerCase();
          reg.open(c.provider, downWait, "down", why);
          this.logger.health(c.provider, { status: "down", error: e.message, ...diag, cooldownUntil: new Date(reg.now() + downWait), retryAt: new Date(reg.now() + downWait), retrySource: e.retryAfterMs !== null ? "provider" : "estimate", breakerKind: "down" });
          retryAts.push(reg.now() + downWait);
          failures.push(`${def.name}: ${why}`);
          break;
        }
      }
    }

    // --- nenhum provedor respondeu
    if (tried === 0 && sensitiveBlocked) {
      throw new ProviderDecisionError(
        "sensitive",
        `Missão sensível: o único provedor disponível para este agente (${PROVIDERS[sensitiveBlocked.provider].name}, tier gratuito) pode usar o conteúdo para melhorar os produtos dele. Nada foi enviado.`,
        sensitiveBlocked.provider,
        meta,
      );
    }
    if (!anyKey) {
      throw new ProviderDecisionError("config", "Nenhum provedor gratuito com chave configurada para este agente. Configure em Provedores de IA.", null, meta);
    }
    if (lastInvalid && retryAts.length === 0) throw lastInvalid;
    if (lastBadRequest && retryAts.length === 0) throw lastBadRequest;
    const retryAt = retryAts.length ? new Date(Math.min(...retryAts)) : null;
    throw new QuotaExhaustedError(`Provedores gratuitos sem resposta: ${failures.join("; ") || "sem cota"}.`, retryAt, meta);
  }

  private async paidBlockReason(req: LLMRequest): Promise<string | null> {
    if (this.id !== "paid") return "perfil atual não é o pago (ALLOW_PAID_MODELS, orçamento e aprovação são obrigatórios)";
    if (!this.cfg.allowPaid) return "ALLOW_PAID_MODELS=false";
    if (!(this.cfg.paidBudgetUsdPerMission > 0)) return "orçamento por missão é zero";
    if (!this.cfg.paidApproval) return "primeira ativação não aprovada";
    if (req.missionId && this.o.paidSpentUsd) {
      const spent = await this.o.paidSpentUsd(req.missionId);
      if (spent >= this.cfg.paidBudgetUsdPerMission) return `orçamento pago da missão esgotado (US$ ${spent.toFixed(4)} de ${this.cfg.paidBudgetUsdPerMission.toFixed(2)})`;
    }
    return null;
  }
}
