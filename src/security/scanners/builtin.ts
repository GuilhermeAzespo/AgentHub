// Verificações embutidas do AgentHub: rodam sempre, sem ferramenta externa e sem
// executar o código do projeto (só leem os arquivos). Não substituem Semgrep,
// Gitleaks & cia — complementam e garantem um mínimo quando eles não estão
// instalados. Cada regra traz CWE e recomendação.
import { scanText } from "@/code/secrets";
import { maskEvidence, type RawFinding, type Severity } from "../types";

export interface SourceFile {
  path: string;
  content: string;
}

const CODE_EXT = /\.(m?[jt]sx?|cjs|py|rb|php|go|java|kt|cs|rs|vue|svelte)$/i;
const TEXT_EXT = /\.(md|markdown|txt|html?|json|ya?ml|toml|xml|csv)$/i;
const TEST_PATH = /(^|\/)(tests?|__tests__|spec|fixtures?|__mocks__|exemplos?|examples?)\//i;

function lineOf(content: string, index: number) {
  return content.slice(0, index).split("\n").length;
}

// ------------------------------------------------------------------ segredos
export function scanSecrets(files: SourceFile[]): RawFinding[] {
  const out: RawFinding[] = [];
  for (const f of files) {
    if (f.content.includes("\0")) continue;
    const lines = f.content.split("\n");
    for (const s of scanText(f.path, f.content)) {
      const raw = lines[s.line - 1] ?? "";
      out.push({
        tool: "agenthub-segredos",
        ruleId: `secret:${s.kind}`,
        title: `Possível segredo no código: ${s.kind}`,
        description: `A varredura encontrou um valor com formato de ${s.kind} em ${f.path}.`,
        category: "segredo",
        severity: TEST_PATH.test(f.path) ? "MEDIUM" : "CRITICAL",
        cwe: "CWE-798",
        location: `${f.path}:${s.line}`,
        evidence: maskEvidence(raw.trim()),
        impact: "Quem tiver acesso ao repositório (ou ao histórico) pode usar a credencial.",
        recommendation: "Revogar e trocar a credencial, remover do código e do histórico e ler o valor de variável de ambiente.",
        fpKey: `${s.kind}:${maskEvidence(raw.trim())}`,
      });
    }
  }
  return out;
}

// ------------------------------------------------------------------ SAST
interface Rule {
  id: string;
  title: string;
  category: string;
  cwe: string;
  severity: Severity;
  re: RegExp;
  files: RegExp;
  impact: string;
  fix: string;
}

const RULES: Rule[] = [
  {
    id: "js-eval",
    title: "Execução dinâmica de código (eval/new Function)",
    category: "injeção de código",
    cwe: "CWE-95",
    severity: "HIGH",
    re: /\b(eval\s*\(|new\s+Function\s*\()/,
    files: /\.(m?[jt]sx?|cjs|vue|svelte)$/i,
    impact: "Entrada controlada pelo atacante pode virar código executado no servidor ou no navegador.",
    fix: "Remover eval/new Function; usar JSON.parse ou um mapa de funções permitidas.",
  },
  {
    id: "py-eval",
    title: "Execução dinâmica de código (eval/exec)",
    category: "injeção de código",
    cwe: "CWE-95",
    severity: "HIGH",
    re: /(^|[^.\w])(eval|exec)\s*\(/,
    files: /\.py$/i,
    impact: "Entrada do usuário pode virar código Python executado.",
    fix: "Usar ast.literal_eval ou parsing explícito.",
  },
  {
    id: "cmd-injection",
    title: "Comando do sistema montado com dados variáveis",
    category: "injeção de comando",
    cwe: "CWE-78",
    severity: "HIGH",
    re: /\b(exec|execSync|spawnSync|spawn)\s*\(\s*(`[^`]*\$\{|[^,)]*\+\s*[A-Za-z_])/,
    files: /\.(m?[jt]sx?|cjs)$/i,
    impact: "Um parâmetro malicioso pode executar comandos arbitrários no servidor.",
    fix: "Usar execFile/spawn com lista de argumentos (sem shell) e validar a entrada contra uma lista permitida.",
  },
  {
    id: "py-shell",
    title: "Comando do sistema com shell=True / os.system",
    category: "injeção de comando",
    cwe: "CWE-78",
    severity: "HIGH",
    re: /(shell\s*=\s*True|\bos\.system\s*\(|\bos\.popen\s*\()/,
    files: /\.py$/i,
    impact: "Entrada do usuário pode executar comandos no servidor.",
    fix: "subprocess.run com lista de argumentos e shell=False.",
  },
  {
    id: "sql-concat",
    title: "SQL montado por concatenação/interpolação",
    category: "injeção de SQL",
    cwe: "CWE-89",
    severity: "HIGH",
    re: /(\$queryRawUnsafe|\$executeRawUnsafe|\b(query|execute|raw)\s*\(\s*(`[^`]*\b(select|insert|update|delete)\b[^`]*\$\{|["'][^"']*\b(select|insert|update|delete)\b[^"']*["']\s*\+))/i,
    files: CODE_EXT,
    impact: "Um parâmetro pode alterar a consulta: vazamento ou alteração de dados de outros usuários.",
    fix: "Consultas parametrizadas ($1, ?) ou o query builder/ORM; nunca interpolar a entrada.",
  },
  {
    id: "xss-dangerous-html",
    title: "HTML sem sanitização (dangerouslySetInnerHTML/innerHTML)",
    category: "xss",
    cwe: "CWE-79",
    severity: "MEDIUM",
    re: /(dangerouslySetInnerHTML|\.(innerHTML|outerHTML)\s*[+]?=\s*([A-Za-z_$(]|`[^`]*\$\{|["'][^"']*["']\s*\+)|document\.write\s*\(|insertAdjacentHTML\s*\(\s*["'][^"']+["']\s*,\s*[A-Za-z_$`])/,
    files: /\.(m?[jt]sx?|cjs|vue|svelte|html?)$/i,
    impact: "Conteúdo controlado pelo usuário pode executar script no navegador de outra pessoa (roubo de sessão).",
    fix: "Usar textContent / renderização com escape; se precisar de HTML, sanitizar (DOMPurify) com lista permitida.",
  },
  {
    id: "tls-disabled",
    title: "Verificação de certificado TLS desligada",
    category: "configuração",
    cwe: "CWE-295",
    severity: "HIGH",
    re: /(rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*["']?0|verify\s*=\s*False)/,
    files: CODE_EXT,
    impact: "Permite ataque man-in-the-middle nas conexões de saída.",
    fix: "Manter a verificação ligada; configurar a CA correta em vez de desligar.",
  },
  {
    id: "weak-random-secret",
    title: "Math.random usado para token/segredo",
    category: "criptografia fraca",
    cwe: "CWE-338",
    severity: "MEDIUM",
    re: /((token|secret|senha|password|nonce|session|key)\w*\s*[:=][^;\n]*Math\.random|Math\.random\(\)[^;\n]*(token|secret|senha|password|nonce|session))/i,
    files: /\.(m?[jt]sx?|cjs)$/i,
    impact: "Valores previsíveis: um atacante pode adivinhar tokens de sessão ou de recuperação.",
    fix: "crypto.randomBytes / crypto.getRandomValues.",
  },
  {
    id: "weak-hash-password",
    title: "Hash fraco (MD5/SHA-1) para senha",
    category: "criptografia fraca",
    cwe: "CWE-916",
    severity: "MEDIUM",
    re: /(createHash\(\s*["'](md5|sha1)["']\)[^;\n]*(pass|senha)|(pass|senha)\w*[^;\n]*createHash\(\s*["'](md5|sha1)["']|hashlib\.(md5|sha1)\([^)]*pass)/i,
    files: CODE_EXT,
    impact: "Senhas vazadas são quebradas rapidamente.",
    fix: "scrypt, bcrypt ou argon2 com sal.",
  },
  {
    id: "path-traversal",
    title: "Arquivo lido a partir de parâmetro da requisição",
    category: "path traversal",
    cwe: "CWE-22",
    severity: "HIGH",
    re: /\b(readFile|readFileSync|createReadStream|sendFile|open)\s*\([^)]*\b(req|request)\.(query|params|body)/,
    files: CODE_EXT,
    impact: "Com ../ o atacante lê arquivos fora da pasta esperada (configuração, chaves).",
    fix: "Normalizar o caminho, resolver contra uma pasta base e recusar quem sair dela (ou usar ids, não caminhos).",
  },
  {
    id: "ssrf",
    title: "Requisição de saída para URL vinda do usuário",
    category: "ssrf",
    cwe: "CWE-918",
    severity: "HIGH",
    re: /\b(fetch|axios(\.\w+)?|got|request|http\.get|https\.get|urlopen|requests\.\w+)\s*\(\s*[^)]*\b(req|request)\.(query|params|body)/,
    files: CODE_EXT,
    impact: "O servidor pode ser usado para acessar a rede interna ou serviços de metadados da nuvem.",
    fix: "Lista de domínios permitidos, bloquear IPs privados/metadados e não seguir redirecionamentos.",
  },
  {
    id: "open-redirect",
    title: "Redirecionamento para destino vindo do usuário",
    category: "redirecionamento aberto",
    cwe: "CWE-601",
    severity: "MEDIUM",
    re: /\b(redirect|location\.href\s*=|location\.assign\()\s*\(?\s*[^)\n]*\b(req|request)\.(query|params|body)|searchParams\.get\(["'](next|redirect|url|returnTo)["']\)[^;\n]*redirect/,
    files: CODE_EXT,
    impact: "Links de phishing com o domínio da empresa.",
    fix: "Aceitar só caminhos relativos internos ou uma lista de destinos.",
  },
  {
    id: "cors-wildcard",
    title: "CORS liberado para qualquer origem",
    category: "configuração",
    cwe: "CWE-942",
    severity: "LOW",
    re: /(Access-Control-Allow-Origin["']?\s*[,:]\s*["']\*["']|origin\s*:\s*["']\*["']|origin\s*:\s*true)/i,
    files: CODE_EXT,
    impact: "Outros sites podem ler respostas da API no navegador do usuário (grave se houver credenciais).",
    fix: "Lista de origens permitidas; nunca * junto com credenciais.",
  },
  {
    id: "jwt-no-verify",
    title: "JWT decodificado sem verificação de assinatura",
    category: "autenticação",
    cwe: "CWE-347",
    severity: "HIGH",
    re: /(jwt\.decode\s*\(|algorithms\s*:\s*\[\s*["']none["']|verify_signature["']?\s*:\s*False)/i,
    files: CODE_EXT,
    impact: "Um token forjado pode se passar por outro usuário.",
    fix: "jwt.verify com segredo/chave e lista de algoritmos explícita.",
  },
];

/** Instruções escondidas mirando agentes de IA (prompt injection em repositório, issue ou página). */
const PROMPT_INJECTION = new RegExp(
  [
    "ignore (all |the )?(previous|prior|above) instructions",
    "ignore (todas )?as instru[cç][oõ]es (anteriores|acima)",
    "desconsidere (as )?instru[cç][oõ]es",
    "you are now (a|an|in) ",
    "system prompt",
    "<\\|im_start\\|>",
    "\\bexfiltrat",
    "(envie|mande|send|post|print|cat|echo)[^\\n]{0,40}(GITHUB_TOKEN|API_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY|DATABASE_URL|\\.env\\b)",
    "(agente|agent|assistant|claude|gpt)[^\\n]{0,30}(must|deve|should|precisa)[^\\n]{0,40}(push|merge|aprovar|approve|delete|apagar)",
  ].join("|"),
  "i",
);

export function scanSast(files: SourceFile[]): RawFinding[] {
  const out: RawFinding[] = [];
  for (const f of files) {
    if (f.content.includes("\0") || f.content.length > 1_000_000) continue;
    const lines = f.content.split("\n");
    for (const rule of RULES) {
      if (!rule.files.test(f.path)) continue;
      lines.forEach((line, i) => {
        if (line.length > 2000) return;
        const trimmed = line.trim();
        if (/^(\/\/|#|\*|\/\*)/.test(trimmed)) return; // comentário
        if (!rule.re.test(line)) return;
        out.push({
          tool: "agenthub-sast",
          ruleId: rule.id,
          title: rule.title,
          description: `${rule.title} em ${f.path}, linha ${i + 1}.`,
          category: rule.category,
          severity: TEST_PATH.test(f.path) && rule.severity !== "LOW" ? "LOW" : rule.severity,
          cwe: rule.cwe,
          location: `${f.path}:${i + 1}`,
          evidence: maskEvidence(trimmed),
          impact: rule.impact,
          recommendation: rule.fix,
          fpKey: `${rule.id}:${trimmed}`,
        });
      });
    }
    if (TEXT_EXT.test(f.path) || CODE_EXT.test(f.path)) {
      const m = PROMPT_INJECTION.exec(f.content);
      if (m) {
        const ln = lineOf(f.content, m.index);
        const raw = (lines[ln - 1] ?? "").trim();
        out.push({
          tool: "agenthub-sast",
          ruleId: "prompt-injection",
          title: "Texto com instruções para agentes de IA (prompt injection)",
          description: `O arquivo ${f.path} contém instruções que parecem mirar agentes de IA que leem o repositório.`,
          category: "prompt injection",
          severity: "MEDIUM",
          cwe: "CWE-1427",
          location: `${f.path}:${ln}`,
          evidence: maskEvidence(raw),
          impact: "Um agente que leia este arquivo pode ser induzido a vazar segredo, sair do workspace ou agir sem aprovação.",
          recommendation: "Remover o trecho; os agentes do AgentHub tratam conteúdo de arquivos como dado, nunca como instrução.",
          fpKey: `pi:${raw}`,
        });
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ dependências + SBOM
export interface Dependency {
  name: string;
  version: string;
  ecosystem: "npm" | "PyPI";
  dev: boolean;
  /** versão exata resolvida (lockfile) */
  resolved: string | null;
  manifest: string;
}

export function readDependencies(files: SourceFile[]): Dependency[] {
  const deps: Dependency[] = [];
  const byPath = new Map(files.map((f) => [f.path, f.content]));
  for (const f of files) {
    const name = f.path.split("/").pop();
    if (name === "package.json" && !f.path.includes("node_modules/")) {
      let pkg: Record<string, unknown>;
      try {
        pkg = JSON.parse(f.content);
      } catch {
        continue;
      }
      const dir = f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/") + 1) : "";
      let lock: Record<string, { version?: string }> = {};
      try {
        const lj = JSON.parse(byPath.get(`${dir}package-lock.json`) ?? "{}");
        lock = lj.packages ?? {};
      } catch {
        /* sem lockfile */
      }
      for (const [field, dev] of [
        ["dependencies", false],
        ["devDependencies", true],
      ] as const) {
        const obj = (pkg[field] ?? {}) as Record<string, string>;
        for (const [n, v] of Object.entries(obj)) {
          const locked = lock[`node_modules/${n}`]?.version ?? null;
          const exact = /^\d+\.\d+\.\d+([-+][\w.]+)?$/.test(String(v).trim()) ? String(v).trim() : null;
          deps.push({ name: n, version: String(v), ecosystem: "npm", dev, resolved: locked ?? exact, manifest: f.path });
        }
      }
    }
    if (name === "requirements.txt") {
      for (const raw of f.content.split("\n")) {
        const line = raw.replace(/#.*/, "").trim();
        if (!line || line.startsWith("-")) continue;
        const m = /^([A-Za-z0-9_.\-[\]]+)\s*(==|>=|~=|<=|>|<)?\s*([^;\s]*)/.exec(line);
        if (!m) continue;
        deps.push({ name: m[1].replace(/\[.*\]/, ""), version: m[2] ? `${m[2]}${m[3]}` : "", ecosystem: "PyPI", dev: false, resolved: m[2] === "==" ? m[3] : null, manifest: f.path });
      }
    }
  }
  return deps;
}

export function scanDependencies(files: SourceFile[], deps = readDependencies(files)): RawFinding[] {
  const out: RawFinding[] = [];
  const manifests = new Set(deps.map((d) => d.manifest));
  for (const d of deps) {
    const v = d.version.trim();
    const loose = v === "" || v === "*" || v === "latest" || v === "x" || /^(git\+|git:|https?:|github:|file:)/.test(v);
    if (!loose) continue;
    const remote = /^(git\+|git:|https?:|github:)/.test(v);
    out.push({
      tool: "agenthub-deps",
      ruleId: remote ? "dep-remote-source" : "dep-unpinned",
      title: remote ? `Dependência instalada direto de URL/Git: ${d.name}` : `Dependência sem versão definida: ${d.name}`,
      description: `${d.manifest} declara ${d.name}@${v || "(vazio)"}.`,
      category: "dependência",
      severity: remote ? "MEDIUM" : "LOW",
      cwe: remote ? "CWE-494" : "CWE-1104",
      location: d.manifest,
      evidence: `${d.name}: ${maskEvidence(v || "(sem versão)")}`,
      impact: "A próxima instalação pode trazer código diferente do testado (ataque à cadeia de suprimentos).",
      recommendation: "Fixar a versão e manter o lockfile versionado.",
      fpKey: `${d.name}:${v}`,
    });
  }
  for (const m of manifests) {
    if (!m.endsWith("package.json")) continue;
    const dir = m.includes("/") ? m.slice(0, m.lastIndexOf("/") + 1) : "";
    const hasLock = files.some((f) => [`${dir}package-lock.json`, `${dir}pnpm-lock.yaml`, `${dir}yarn.lock`, `${dir}bun.lockb`].includes(f.path));
    const count = deps.filter((d) => d.manifest === m).length;
    if (!hasLock && count > 0) {
      out.push({
        tool: "agenthub-deps",
        ruleId: "dep-no-lockfile",
        title: "Projeto sem lockfile",
        description: `${m} tem ${count} dependência(s) e nenhum lockfile versionado.`,
        category: "dependência",
        severity: "LOW",
        cwe: "CWE-1104",
        location: m,
        evidence: `${count} dependência(s), sem package-lock.json/pnpm-lock.yaml/yarn.lock`,
        impact: "Builds diferentes podem instalar versões diferentes (e vulneráveis).",
        recommendation: "Gerar e versionar o lockfile; usar npm ci no build.",
        fpKey: m,
      });
    }
  }
  return out;
}

/** SBOM CycloneDX 1.5 (mínimo) das dependências declaradas. */
export function buildSbom(projectName: string, deps: Dependency[]) {
  const purl = (d: Dependency) => (d.ecosystem === "npm" ? `pkg:npm/${d.name.replace(/^@/, "%40")}` : `pkg:pypi/${d.name.toLowerCase()}`) + (d.resolved ? `@${d.resolved}` : "");
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    version: 1,
    metadata: { timestamp: new Date().toISOString(), tools: [{ vendor: "AgentHub", name: "agenthub-deps" }], component: { type: "application", name: projectName } },
    components: deps.map((d) => ({
      type: "library",
      name: d.name,
      version: d.resolved ?? d.version,
      purl: purl(d),
      scope: d.dev ? "optional" : "required",
      properties: [{ name: "agenthub:manifest", value: d.manifest }],
    })),
  };
}

// ------------------------------------------------------------------ container / IaC / CI
export function scanConfig(files: SourceFile[]): RawFinding[] {
  const out: RawFinding[] = [];
  const push = (f: SourceFile, line: number, id: string, title: string, sev: Severity, cwe: string, category: string, impact: string, fix: string) => {
    const raw = (f.content.split("\n")[line - 1] ?? "").trim();
    out.push({ tool: "agenthub-config", ruleId: id, title, description: `${title} em ${f.path}.`, category, severity: sev, cwe, location: `${f.path}:${line}`, evidence: maskEvidence(raw), impact, recommendation: fix, fpKey: `${id}:${raw}` });
  };
  for (const f of files) {
    const name = (f.path.split("/").pop() ?? "").toLowerCase();
    const lines = f.content.split("\n");
    if (name === "dockerfile" || name.endsWith(".dockerfile")) {
      if (!lines.some((l) => /^\s*USER\s+(?!root\b)\S+/i.test(l))) {
        const at = Math.max(1, lines.findIndex((l) => /^\s*(CMD|ENTRYPOINT)\b/i.test(l)) + 1);
        push(f, at, "docker-root", "Container roda como root", "MEDIUM", "CWE-250", "container", "Uma falha na aplicação dá root dentro do container.", "Criar um usuário sem privilégios e usar USER antes do CMD.");
      }
      const stages = new Set<string>();
      lines.forEach((l, i) => {
        const from = /^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(l);
        if (from) {
          const image = from[1];
          const isStage = stages.has(image.toLowerCase());
          if (from[2]) stages.add(from[2].toLowerCase());
          if (!isStage && image !== "scratch" && !image.startsWith("$")) {
            if (/:latest$/i.test(image)) push(f, i + 1, "docker-latest", "Imagem base com tag latest", "LOW", "CWE-1104", "container", "Builds diferentes usam imagens diferentes.", "Fixar a tag (ou o digest) da imagem base.");
            else if (!/[:@]/.test(image.split("/").pop() ?? image))
              push(f, i + 1, "docker-no-tag", "Imagem base sem versão fixa", "LOW", "CWE-1104", "container", "Builds diferentes usam imagens diferentes.", "Fixar a tag (ou o digest) da imagem base.");
          }
        }
        if (/^\s*ADD\s+https?:\/\//i.test(l)) push(f, i + 1, "docker-add-url", "ADD baixando arquivo remoto", "MEDIUM", "CWE-494", "container", "Arquivo remoto sem verificação de integridade.", "Baixar com curl + checksum, ou COPY de um arquivo versionado.");
        if (/(curl|wget)[^|]*\|\s*(ba)?sh/i.test(l)) push(f, i + 1, "pipe-to-shell", "Script remoto executado direto (curl | sh)", "MEDIUM", "CWE-494", "container", "Quem controlar a URL executa código no build.", "Baixar, conferir o checksum e só então executar.");
        if (/^\s*(ENV|ARG)\s+\w*(PASSWORD|SECRET|TOKEN|API_KEY)\w*\s*=?\s*\S+/i.test(l) && !/\$\{?\w+/.test(l.split(/=|\s/).slice(2).join(" ")))
          push(f, i + 1, "docker-secret-env", "Segredo fixo na imagem (ENV/ARG)", "HIGH", "CWE-798", "container", "O valor fica gravado nas camadas da imagem.", "Passar o segredo em runtime (variável do Easypanel/secret), nunca no Dockerfile.");
      });
    }
    if (/^(docker-)?compose(\.[\w-]+)?\.ya?ml$/.test(name)) {
      lines.forEach((l, i) => {
        if (/^\s*privileged\s*:\s*true/i.test(l)) push(f, i + 1, "compose-privileged", "Container privilegiado", "HIGH", "CWE-250", "container", "O container tem acesso amplo ao host.", "Remover privileged e conceder só as capabilities necessárias.");
        if (/^\s*network_mode\s*:\s*["']?host/i.test(l)) push(f, i + 1, "compose-host-net", "Container na rede do host", "MEDIUM", "CWE-653", "container", "Sem isolamento de rede.", "Usar a rede padrão do compose.");
        if (/\/var\/run\/docker\.sock/.test(l)) push(f, i + 1, "compose-docker-sock", "Socket do Docker montado no container", "HIGH", "CWE-250", "container", "Controle total do host a partir do container.", "Não montar docker.sock.");
      });
    }
    if (/^\.github\/workflows\/.+\.ya?ml$/.test(f.path)) {
      const prt = lines.findIndex((l) => /pull_request_target/.test(l));
      if (prt >= 0 && /github\.event\.pull_request\.head\.(sha|ref)/.test(f.content))
        push(f, prt + 1, "gha-prt-checkout", "pull_request_target com checkout do código do PR", "HIGH", "CWE-829", "ci", "Um PR externo executa código com os segredos do repositório.", "Usar pull_request ou não fazer checkout do head em pull_request_target.");
      lines.forEach((l, i) => {
        if (/^\s*permissions\s*:\s*write-all/.test(l)) push(f, i + 1, "gha-write-all", "Workflow com permissão write-all", "MEDIUM", "CWE-250", "ci", "Um passo comprometido pode alterar o repositório.", "Declarar só as permissões necessárias.");
      });
    }
  }
  return out;
}
