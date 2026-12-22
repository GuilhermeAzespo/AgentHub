// Adaptadores HTTP por provedor. Todos falam a mesma língua (chat completions);
// o Anthropic (pago, preparado para o futuro) tem o seu formato próprio.
// As chaves só existem aqui, no servidor, e nunca entram em mensagens de erro.
import { PROVIDERS, type ProviderId } from "./catalog";
import { ProviderCallError } from "./types";

export type FetchFn = typeof fetch;

export interface ChatRequest {
  model: string;
  system: string;
  prompt: string;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface ChatResult {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface ChatAdapter {
  readonly provider: ProviderId;
  chat(req: ChatRequest): Promise<ChatResult>;
  /** Modelos disponíveis na conta (não consome cota de geração). */
  listModels(signal?: AbortSignal): Promise<string[]>;
}

const approx = (s: string) => Math.max(1, Math.ceil(s.length / 4));

/** Converte Retry-After (segundos ou data HTTP) e retryDelay do Gemini ("30s") em ms. */
export function parseRetryAfter(header: string | null, body: string, now = Date.now()): number | null {
  if (header) {
    const secs = Number(header);
    if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
    const at = Date.parse(header);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body) ?? /try again in (\d+(?:\.\d+)?)\s*(ms|s|m)\b/i.exec(body);
  if (m) {
    const v = Number(m[1]);
    const unit = (m[2] ?? "s").toLowerCase();
    return Math.round(unit === "ms" ? v : unit === "m" ? v * 60_000 : v * 1000);
  }
  return null;
}

/** Tira qualquer coisa parecida com chave de uma mensagem antes de registrar. */
export function scrubSecrets(text: string): string {
  return text
    .replace(/(sk-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9]{8,}|AIza[0-9A-Za-z_-]{20,}|sk-or-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,})/g, "****")
    .replace(/(key=)[^&\s"]+/gi, "$1****")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1****");
}

async function classify(res: Response, provider: string): Promise<ProviderCallError> {
  const body = await res.text().catch(() => "");
  const short = scrubSecrets(body.replace(/\s+/g, " ").slice(0, 300));
  const status = res.status;
  const name = PROVIDERS[provider as ProviderId]?.name ?? provider;
  if (status === 429) {
    return new ProviderCallError("quota", `${name}: limite/cota atingido (429). ${short}`.trim(), status, parseRetryAfter(res.headers.get("retry-after"), body));
  }
  if (status === 401 || status === 403) return new ProviderCallError("auth", `${name} recusou a chave (${status}). Confira a chave em Provedores de IA.`, status);
  if (status === 404) return new ProviderCallError("model_not_found", `${name}: modelo ou endpoint não encontrado (404). Confira o nome do modelo em Provedores de IA. ${short}`.trim(), status);
  if (status === 408 || status === 504) return new ProviderCallError("timeout", `${name}: tempo esgotado no provedor (${status}).`, status);
  if (status >= 500) return new ProviderCallError("unavailable", `${name} indisponível (${status}). ${short}`.trim(), status, parseRetryAfter(res.headers.get("retry-after"), body));
  // Alguns provedores devolvem 400/413 para cota diária ou contexto grande demais.
  if (/quota|rate.?limit|resource.?exhausted/i.test(body)) return new ProviderCallError("quota", `${name}: cota esgotada (${status}). ${short}`.trim(), status, parseRetryAfter(res.headers.get("retry-after"), body));
  return new ProviderCallError("bad_request", `${name} recusou o pedido (${status}). ${short}`.trim(), status);
}

function networkError(e: unknown, provider: string): ProviderCallError {
  const err = e as Error;
  const name = PROVIDERS[provider as ProviderId]?.name ?? provider;
  if (err?.name === "AbortError" || err?.name === "TimeoutError") return new ProviderCallError("timeout", `${name}: tempo esgotado.`);
  return new ProviderCallError("unavailable", `${name}: falha de rede (${scrubSecrets(err?.message ?? String(e)).slice(0, 160)}).`);
}

/** Gemini (endpoint compatível), Groq, OpenRouter e OpenAI. */
export class OpenAICompatAdapter implements ChatAdapter {
  constructor(
    readonly provider: ProviderId,
    private readonly apiKey: string,
    private readonly baseUrl: string = PROVIDERS[provider].baseUrl,
    private readonly fetchFn: FetchFn = fetch,
  ) {}

  private url(path: string) {
    return this.baseUrl.replace(/\/+$/, "") + "/" + path.replace(/^\/+/, "");
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` };
    if (this.provider === "openrouter") {
      h["x-title"] = "AgentHub";
      if (process.env.NEXT_PUBLIC_APP_URL) h["http-referer"] = process.env.NEXT_PUBLIC_APP_URL;
    }
    return h;
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    let res: Response;
    try {
      res = await this.fetchFn(this.url("chat/completions"), {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({
          model: req.model,
          messages: [
            { role: "system", content: req.system },
            { role: "user", content: req.prompt },
          ],
          max_tokens: req.maxTokens ?? 4000,
          temperature: 0.2,
        }),
        signal: req.signal,
      });
    } catch (e) {
      throw networkError(e, this.provider);
    }
    if (!res.ok) throw await classify(res, this.provider);
    let data: {
      model?: string;
      choices?: { message?: { content?: string | null } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      error?: { message?: string; code?: number };
    };
    try {
      data = await res.json();
    } catch {
      throw new ProviderCallError("invalid", `${PROVIDERS[this.provider].name}: resposta não é JSON.`, res.status);
    }
    if (data.error) {
      const msg = scrubSecrets(String(data.error.message ?? "erro"));
      const kind = data.error.code === 429 || /rate|quota/i.test(msg) ? "quota" : "unavailable";
      throw new ProviderCallError(kind, `${PROVIDERS[this.provider].name}: ${msg.slice(0, 200)}`, data.error.code ?? res.status);
    }
    const text = data.choices?.[0]?.message?.content ?? "";
    if (!text.trim()) throw new ProviderCallError("invalid", `${PROVIDERS[this.provider].name}: resposta vazia.`, res.status);
    return {
      text,
      model: data.model || req.model,
      inputTokens: data.usage?.prompt_tokens ?? approx(req.system + req.prompt),
      outputTokens: data.usage?.completion_tokens ?? approx(text),
    };
  }

  async listModels(signal?: AbortSignal): Promise<string[]> {
    let res: Response;
    try {
      res = await this.fetchFn(this.url("models"), { headers: this.headers(), signal });
    } catch (e) {
      throw networkError(e, this.provider);
    }
    if (!res.ok) throw await classify(res, this.provider);
    const data = (await res.json().catch(() => ({}))) as { data?: { id?: string; name?: string }[]; models?: { name?: string }[] };
    const list = data.data ?? data.models ?? [];
    return list.map((m) => String((m as { id?: string }).id ?? (m as { name?: string }).name ?? "").replace(/^models\//, "")).filter(Boolean);
  }
}

/** Anthropic Messages API (perfil pago; preparado, desligado por padrão). */
export class AnthropicAdapter implements ChatAdapter {
  readonly provider = "anthropic" as const;
  constructor(
    private readonly apiKey: string,
    private readonly baseUrl: string = PROVIDERS.anthropic.baseUrl,
    private readonly fetchFn: FetchFn = fetch,
  ) {}

  private headers() {
    return { "content-type": "application/json", "x-api-key": this.apiKey, "anthropic-version": "2023-06-01" };
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl.replace(/\/+$/, "")}/messages`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ model: req.model, system: req.system, max_tokens: req.maxTokens ?? 4000, messages: [{ role: "user", content: req.prompt }] }),
        signal: req.signal,
      });
    } catch (e) {
      throw networkError(e, this.provider);
    }
    if (!res.ok) throw await classify(res, this.provider);
    const data = (await res.json()) as { model?: string; content?: { type: string; text?: string }[]; usage?: { input_tokens?: number; output_tokens?: number } };
    const text = (data.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
    if (!text.trim()) throw new ProviderCallError("invalid", "Anthropic: resposta vazia.", res.status);
    return { text, model: data.model || req.model, inputTokens: data.usage?.input_tokens ?? approx(req.prompt), outputTokens: data.usage?.output_tokens ?? approx(text) };
  }

  async listModels(signal?: AbortSignal): Promise<string[]> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl.replace(/\/+$/, "")}/models`, { headers: this.headers(), signal });
    } catch (e) {
      throw networkError(e, this.provider);
    }
    if (!res.ok) throw await classify(res, this.provider);
    const data = (await res.json().catch(() => ({}))) as { data?: { id?: string }[] };
    return (data.data ?? []).map((m) => m.id ?? "").filter(Boolean);
  }
}

export function createAdapter(provider: ProviderId, apiKey: string, fetchFn: FetchFn = fetch): ChatAdapter {
  return PROVIDERS[provider].api === "anthropic" ? new AnthropicAdapter(apiKey, undefined, fetchFn) : new OpenAICompatAdapter(provider, apiKey, undefined, fetchFn);
}
