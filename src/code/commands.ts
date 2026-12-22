// Comandos de teste/build: só os da lista do repositório (comparação exata),
// sem shell, com timeout, limite de saída e ambiente LIMPO (nenhuma variável do
// AgentHub chega ao código gerado pelos agentes).
import { spawn } from "node:child_process";

/** Executáveis aceitos no início de um comando permitido. */
const EXECUTABLES = new Set(["npm", "npx", "pnpm", "yarn", "node", "bun", "deno", "python", "python3", "pytest", "go", "cargo", "make"]);
const SAFE_ARG = /^[A-Za-z0-9_@./:=,+-]+$/;

export type CommandCheck = { ok: true; argv: string[] } | { ok: false; reason: string };

/** Valida um comando ao CADASTRAR a lista do repositório. */
export function parseAllowedCommand(cmd: string): CommandCheck {
  const c = cmd.trim();
  if (!c) return { ok: false, reason: "comando vazio" };
  if (c.length > 120) return { ok: false, reason: "comando longo demais" };
  const argv = c.split(/\s+/);
  if (!EXECUTABLES.has(argv[0])) return { ok: false, reason: `"${argv[0]}" não está entre os executáveis aceitos (${[...EXECUTABLES].join(", ")})` };
  for (const a of argv.slice(1)) {
    if (!SAFE_ARG.test(a) || a.includes("..")) return { ok: false, reason: `argumento não permitido: ${a}` };
  }
  return { ok: true, argv };
}

export function kindOfCommand(cmd: string): "lint" | "test" | "build" | "outro" {
  if (/\blint\b|eslint|ruff|vet\b|typecheck|tsc\b/i.test(cmd)) return "lint";
  if (/\btest\b|vitest|jest|pytest|mocha/i.test(cmd)) return "test";
  if (/\bbuild\b/i.test(cmd)) return "build";
  return "outro";
}

/** Executa só se o comando estiver na lista do repositório. */
export function isAllowed(cmd: string, allowed: string[]): boolean {
  return allowed.map((a) => a.trim()).includes(cmd.trim());
}

export interface CommandResult {
  status: "PASSED" | "FAILED" | "TIMEOUT";
  exitCode: number | null;
  durationMs: number;
  output: string;
  truncated: boolean;
}

export const OUTPUT_LIMIT = 200_000;

/** Ambiente mínimo: só o necessário para achar os executáveis. */
export function cleanEnv(base: NodeJS.ProcessEnv = process.env, home = "/tmp"): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: base.PATH ?? base.Path ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    CI: "1",
    NODE_ENV: "test",
    LANG: "C.UTF-8",
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
  };
  if (process.platform === "win32") {
    for (const k of ["SystemRoot", "ComSpec", "PATHEXT", "TEMP", "TMP"]) if (base[k]) env[k] = base[k];
  }
  return env;
}

export function runCommand(argv: string[], cwd: string, opts: { timeoutMs: number; env?: NodeJS.ProcessEnv }): Promise<CommandResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    const isWin = process.platform === "win32";
    // No Windows, npm/npx são .cmd e precisam de shell; os argumentos já foram validados (sem metacaracteres).
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env: opts.env ?? cleanEnv(),
      shell: isWin && argv[0] !== "node",
      windowsHide: true,
      detached: !isWin,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let truncated = false;
    const take = (b: Buffer) => {
      if (out.length >= OUTPUT_LIMIT) {
        truncated = true;
        return;
      }
      out += b.toString("utf8");
      if (out.length > OUTPUT_LIMIT) {
        out = out.slice(0, OUTPUT_LIMIT);
        truncated = true;
      }
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    let timedOut = false;
    // Encerra a árvore inteira (o comando pode ter criado subprocessos).
    const kill = () => {
      try {
        if (!child.pid) child.kill("SIGKILL");
        else if (isWin) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        else process.kill(-child.pid, "SIGKILL");
      } catch {
        /* já terminou */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, opts.timeoutMs);
    const finish = (code: number | null) => {
      clearTimeout(timer);
      resolve({
        status: timedOut ? "TIMEOUT" : code === 0 ? "PASSED" : "FAILED",
        exitCode: code,
        durationMs: Date.now() - started,
        output: out + (truncated ? "\n… saída truncada no limite do AgentHub." : ""),
        truncated,
      });
    };
    child.on("error", (e) => {
      out += `\nNão foi possível executar: ${e.message}`;
      finish(127);
    });
    child.on("close", (code) => finish(code));
  });
}

/** Resumo de poucas linhas para a tabela de testes. */
export function summarizeOutput(output: string, status: string): string {
  const lines = output.split("\n").map((l) => l.trimEnd()).filter(Boolean);
  const interesting = lines.filter((l) => /(pass|fail|error|erro|✓|✗|×|tests?|warn|built|compiled)/i.test(l));
  const pick = (interesting.length ? interesting : lines).slice(-4);
  return pick.join("\n").slice(0, 600) || (status === "PASSED" ? "Concluído sem saída." : "Sem saída.");
}
