// Código da ENTREGA SIMULADA (MockProvider). É um projeto pequeno porém real:
// landing page estática + validação testada com `node --test` + build sem
// dependências. Com WORKSPACE_EXEC_ENABLED=true os comandos rodam de verdade.
import { formatFileBlocks } from "./blocks";

export const DEMO_COMMANDS = ["npm run lint", "npm test", "npm run build"];

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Esqueleto de um projeto novo (vira a "branch base"). */
export function scaffoldFiles(projectName: string): { path: string; content: string }[] {
  return [
    {
      path: "README.md",
      content: `# ${projectName}\n\nProjeto criado pelo AgentHub.\n`,
    },
    {
      path: "package.json",
      content: JSON.stringify({ name: slug(projectName), version: "0.1.0", private: true, type: "module", scripts: {} }, null, 2) + "\n",
    },
    { path: ".gitignore", content: "node_modules\ndist\n.env\n" },
    {
      path: "index.html",
      content: `<!doctype html>\n<html lang="pt-BR">\n<head><meta charset="utf-8"><title>${esc(projectName)}</title></head>\n<body>\n  <p>Em construção.</p>\n  <script src="src/app.js"></script>\n</body>\n</html>\n`,
    },
    { path: "src/app.js", content: `console.log("olá");\n` },
  ];
}

function slug(s: string) {
  return (
    s
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "projeto"
  );
}

interface MockCodeInput {
  agentSlug: string;
  taskKey: string;
  taskTitle: string;
  missionTitle: string;
  objective: string;
  attempt: number;
  reviewNotes?: string | null;
}

/** Saída de execução de um agente numa missão com workspace (relatório + blocos de arquivo). */
export function mockCodeOutput(h: MockCodeInput): string {
  const title = h.missionTitle || "Projeto";
  const isFix = h.taskKey.startsWith("F");
  if (isFix) return fixOutput(h);
  switch (h.agentSlug) {
    case "leo":
      return report(
        "docs: referências e decisões de pesquisa",
        [
          {
            path: "docs/referencias.md",
            content: [
              `# Referências — ${title}`,
              "",
              "| Referência | O que aproveitar | Observação |",
              "|---|---|---|",
              "| Landing pages de SaaS com uma ação principal | Título curto + 1 botão | Menos opções = mais conversão |",
              "| Guia de acessibilidade WCAG 2.2 | Contraste AA, foco visível, rótulos | Obrigatório no formulário |",
              "| Core Web Vitals | Página estática, sem framework | LCP < 2,5 s em 4G |",
              "",
              "## Decisão",
              "HTML + CSS + JS sem dependências: carrega rápido e é fácil de revisar.",
              "",
            ].join("\n"),
          },
        ],
        [],
        `Leo reuniu 3 referências e registrou a decisão técnica em docs/referencias.md.`,
      );
    case "sofia":
      return report(
        "docs: plano técnico e critérios de pronto",
        [
          {
            path: "docs/plano-tecnico.md",
            content: [
              `# Plano técnico — ${title}`,
              "",
              "1. Estrutura da página (Kai)",
              "2. Validação do formulário com testes (Kai)",
              "3. Métricas de conversão (Mia)",
              "4. Scripts de lint, teste e build + preview (Otto)",
              "5. Revisão de código e testes (Vera)",
              "",
              "## Pronto quando",
              "- `npm run lint`, `npm test` e `npm run build` passam;",
              "- a página funciona sem JavaScript de terceiros;",
              "- nenhum segredo no repositório.",
              "",
            ].join("\n"),
          },
          {
            path: "README.md",
            content: `# ${title}\n\n${h.objective}\n\n## Como rodar\n\n\`\`\`bash\nnpm run lint\nnpm test\nnpm run build   # gera dist/\n\`\`\`\n\nPlano: [docs/plano-tecnico.md](docs/plano-tecnico.md)\n`,
          },
        ],
        [],
        "Sofia escreveu o plano técnico e atualizou o README com os comandos do projeto.",
      );
    case "kai": {
      const files = [
        { path: "index.html", content: indexHtml(title) },
        { path: "src/styles.css", content: stylesCss(false) },
        { path: "src/main.js", content: mainJs() },
        { path: "src/validate.mjs", content: validateMjs(h.attempt >= 2) },
      ];
      if (h.attempt >= 2) files.push({ path: "tests/validate.test.mjs", content: testsMjs() });
      return report(
        h.attempt >= 2 ? "feat(form): validação com testes e mensagens acessíveis" : "feat(site): landing page e formulário de interesse",
        files,
        h.attempt === 1 ? ["src/app.js"] : [],
        h.attempt >= 2
          ? `Kai aplicou a revisão: testes automatizados para a validação e mensagens de erro com aria-live.${h.reviewNotes ? ` (Revisão: ${h.reviewNotes})` : ""}`
          : "Kai criou a página, o estilo e o formulário; src/app.js foi substituído por src/main.js.",
      );
    }
    case "mia":
      return report(
        "feat(dados): script de métricas de conversão",
        [
          {
            path: "data/metricas.json",
            content: JSON.stringify({ visitas: 1840, cadastros: 97, meta_conversao: 0.05 }, null, 2) + "\n",
          },
          {
            path: "scripts/metricas.mjs",
            content: [
              'import { readFileSync } from "node:fs";',
              "",
              'const m = JSON.parse(readFileSync(new URL("../data/metricas.json", import.meta.url), "utf8"));',
              "const conversao = m.cadastros / m.visitas;",
              "console.log(`Conversão: ${(conversao * 100).toFixed(2)}% (meta ${(m.meta_conversao * 100).toFixed(0)}%)`);",
              "process.exitCode = 0;",
              "",
            ].join("\n"),
          },
        ],
        [],
        "Mia montou o arquivo de métricas e um script que calcula a conversão.",
      );
    case "otto":
      return report(
        "build: scripts de lint, teste, build e preview",
        [
          {
            path: "package.json",
            content:
              JSON.stringify(
                {
                  name: slug(title),
                  version: "0.1.0",
                  private: true,
                  type: "module",
                  scripts: {
                    lint: "node scripts/check.mjs",
                    test: "node --test",
                    build: "node scripts/build.mjs",
                    metricas: "node scripts/metricas.mjs",
                  },
                },
                null,
                2,
              ) + "\n",
          },
          {
            path: "scripts/check.mjs",
            content: [
              'import { readFileSync } from "node:fs";',
              "",
              "// Lint mínimo: sintaxe dos módulos e ausência de console.log esquecido.",
              'const files = ["src/main.js", "src/validate.mjs"];',
              "let problems = 0;",
              "for (const f of files) {",
              '  const src = readFileSync(f, "utf8");',
              '  if (/console\\.log\\(/.test(src)) { console.error(`${f}: console.log esquecido`); problems++; }',
              "}",
              'await import(new URL("../src/validate.mjs", import.meta.url));',
              "console.log(`lint: ${files.length} arquivos verificados, ${problems} problema(s)`);",
              "process.exitCode = problems ? 1 : 0;",
              "",
            ].join("\n"),
          },
          {
            path: "scripts/build.mjs",
            content: [
              'import { cpSync, mkdirSync, rmSync } from "node:fs";',
              "",
              'rmSync("dist", { recursive: true, force: true });',
              'mkdirSync("dist", { recursive: true });',
              'cpSync("index.html", "dist/index.html");',
              'cpSync("src", "dist/src", { recursive: true });',
              'console.log("build: dist/ gerado (index.html + src/)");',
              "",
            ].join("\n"),
          },
        ],
        [],
        "Otto configurou os scripts de lint, teste e build; o preview usa o index.html da raiz.",
      );
    default:
      return report("chore: ajustes", [], [], `${h.agentSlug} revisou a estrutura do projeto.`);
  }
}

function fixOutput(h: MockCodeInput): string {
  const note = (h.reviewNotes ?? "ajustes pedidos").replace(/\s+/g, " ").slice(0, 160);
  if (/\[seguran[çc]a\]/i.test(h.reviewNotes ?? "")) {
    if (h.agentSlug === "otto") {
      return report(
        "chore(security): headers de segurança no preview",
        [{ path: "docs/seguranca.md", content: "# Segurança\n\n- Preview servido com Content-Security-Policy, nosniff e frame-ancestors (configuração do servidor).\n" }],
        [],
        `Otto aplicou o hardening pedido pela Bia: ${note}`,
      );
    }
    return report(
      "fix(security): mensagem do formulário sem innerHTML (XSS) + teste de regressão",
      [
        { path: "src/main.js", content: mainJs(true) },
        { path: "tests/security.test.mjs", content: securityTestMjs() },
      ],
      [],
      `Kai corrigiu o achado de segurança e criou o teste de regressão pedido pela Bia: ${note}`,
    );
  }
  return report(
    "fix: ajustes pedidos na revisão",
    [
      { path: "src/styles.css", content: stylesCss(true) },
      { path: "CHANGELOG.md", content: `# Alterações\n\n- Ajuste pedido na revisão: ${note}\n- Contraste do botão reforçado e foco visível mais espesso.\n` },
    ],
    [],
    `Kai aplicou os ajustes pedidos: ${note}`,
  );
}

function report(commit: string, files: { path: string; content: string }[], deletes: string[], summary: string): string {
  return [`[SIMULADO] ${summary}`, `COMMIT: ${commit}`, formatFileBlocks(files, deletes)].join("\n");
}

function indexHtml(title: string): string {
  const t = esc(title);
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${t}</title>
  <link rel="stylesheet" href="src/styles.css">
</head>
<body>
  <header class="hero">
    <span class="tag">Lançamento</span>
    <h1>${t}</h1>
    <p>Entre na lista de espera e seja avisado no dia do lançamento.</p>
  </header>
  <main>
    <form id="interesse" novalidate>
      <label for="email">Seu e-mail</label>
      <div class="row">
        <input id="email" name="email" type="email" autocomplete="email" required placeholder="voce@empresa.com">
        <button type="submit">Quero ser avisado</button>
      </div>
      <p id="mensagem" role="status" aria-live="polite"></p>
    </form>
    <ul class="beneficios">
      <li><strong>Rápido</strong> página leve, sem dependências</li>
      <li><strong>Acessível</strong> contraste AA e navegação por teclado</li>
      <li><strong>Mensurável</strong> conversão acompanhada pela equipe de dados</li>
    </ul>
  </main>
  <script type="module" src="src/main.js"></script>
</body>
</html>
`;
}

function stylesCss(fixed: boolean): string {
  return `:root {
  --bg: #0b1020;
  --card: #121a33;
  --text: #e2e8f0;
  --muted: #94a3b8;
  --accent: ${fixed ? "#5eead4" : "#22d3ee"};
  --accent-2: #a78bfa;
}

* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  background: radial-gradient(circle at 20% 0%, #1e1b4b 0%, var(--bg) 55%);
  color: var(--text);
  min-height: 100vh;
}
.hero { max-width: 720px; margin: 0 auto; padding: 72px 24px 24px; }
.tag { color: var(--accent-2); font-size: 12px; letter-spacing: .12em; text-transform: uppercase; }
h1 { font-size: clamp(32px, 6vw, 52px); margin: 12px 0; }
.hero p { color: var(--muted); font-size: 18px; }
main { max-width: 720px; margin: 0 auto; padding: 0 24px 72px; }
form { background: var(--card); border: 1px solid #ffffff14; border-radius: 16px; padding: 20px; }
label { display: block; font-size: 13px; color: var(--muted); margin-bottom: 8px; }
.row { display: flex; gap: 8px; flex-wrap: wrap; }
input { flex: 1; min-width: 220px; padding: 12px 14px; border-radius: 10px; border: 1px solid #ffffff22; background: #0b1020; color: var(--text); }
button { padding: 12px 18px; border: 0; border-radius: 10px; font-weight: 700; color: #0b1020; background: linear-gradient(90deg, var(--accent), var(--accent-2)); cursor: pointer; }
button:focus-visible, input:focus-visible { outline: ${fixed ? 3 : 2}px solid var(--accent); outline-offset: 2px; }
#mensagem { min-height: 20px; margin: 12px 0 0; font-size: 14px; }
#mensagem.erro { color: #fda4af; }
#mensagem.ok { color: #6ee7b7; }
.beneficios { list-style: none; padding: 0; display: grid; gap: 12px; margin-top: 24px; color: var(--muted); }
.beneficios strong { color: var(--text); margin-right: 6px; }
`;
}

/**
 * Script da página. A 1ª versão (simulação) mostra o e-mail com innerHTML — um XSS
 * de verdade, que a análise estática e o Rex encontram no portão de segurança; a
 * correção do Kai troca por textContent (secure = true).
 */
export function mainJs(secure = false): string {
  const ok = secure
    ? `    msg.textContent = "Pronto, ";
    const strong = document.createElement("strong");
    strong.textContent = r.email;
    msg.append(strong, "! Você receberá um aviso no lançamento.");`
    : "    msg.innerHTML = `Pronto, <strong>${r.email}</strong>! Você receberá um aviso no lançamento.`;";
  return `import { validarEmail } from "./validate.mjs";

const form = document.getElementById("interesse");
const msg = document.getElementById("mensagem");

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const email = new FormData(form).get("email");
  const r = validarEmail(String(email ?? ""));
  if (r.ok) {
${ok}
  } else {
    msg.textContent = r.erro;
  }
  msg.className = r.ok ? "ok" : "erro";
  if (r.ok) form.reset();
});
`;
}

function securityTestMjs(): string {
  return `// Regressão de segurança (pedida pela Bia): a mensagem nunca interpreta HTML do usuário.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/main.js", import.meta.url), "utf8");

test("mensagem do formulário não usa innerHTML", () => {
  assert.equal(/innerHTML\\s*=/.test(src), false);
});

test("e-mail do usuário é inserido como texto", () => {
  assert.match(src, /strong\\.textContent = r\\.email/);
});
`;
}

function validateMjs(strict: boolean): string {
  return `// Validação do e-mail do formulário (testada em tests/validate.test.mjs).
const EMAIL = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}$/;

export function validarEmail(valor) {
  const email = valor.trim();
  if (!email) return { ok: false, erro: "Informe seu e-mail." };
${strict ? '  if (email.length > 254) return { ok: false, erro: "E-mail longo demais." };\n' : ""}  if (!EMAIL.test(email)) return { ok: false, erro: "E-mail inválido. Confira o endereço." };
  return { ok: true, email: email.toLowerCase() };
}
`;
}

function testsMjs(): string {
  return `import { test } from "node:test";
import assert from "node:assert/strict";
import { validarEmail } from "../src/validate.mjs";

test("aceita e-mail válido e normaliza", () => {
  assert.deepEqual(validarEmail("  Ana@Empresa.com "), { ok: true, email: "ana@empresa.com" });
});

test("recusa vazio", () => {
  assert.equal(validarEmail("   ").ok, false);
});

test("recusa formato inválido", () => {
  assert.equal(validarEmail("ana@empresa").ok, false);
  assert.equal(validarEmail("ana empresa.com").ok, false);
});

test("recusa e-mail longo demais", () => {
  assert.equal(validarEmail("a".repeat(250) + "@x.com").ok, false);
});
`;
}

// ---------------------------------------------------------------
// Testes e revisão simulados
// ---------------------------------------------------------------

export function mockTestRun(command: string, files: string[], testFileContents: string[]): { status: "PASSED"; durationMs: number; log: string } {
  const kind = /lint/.test(command) ? "lint" : /test/.test(command) ? "test" : "build";
  if (kind === "lint") {
    const n = files.filter((f) => /\.(m?js|ts)$/.test(f)).length;
    return { status: "PASSED", durationMs: 640, log: `> ${command}\n\nlint: ${n} arquivos verificados, 0 problema(s)\n` };
  }
  if (kind === "test") {
    const names = testFileContents.flatMap((c) => [...c.matchAll(/test\("([^"]+)"/g)].map((m) => m[1]));
    const lines = names.map((n) => `✔ ${n}`);
    return {
      status: "PASSED",
      durationMs: 1180,
      log: `> ${command}\n\n${lines.join("\n")}\nℹ tests ${names.length}\nℹ pass ${names.length}\nℹ fail 0\n`,
    };
  }
  return { status: "PASSED", durationMs: 920, log: `> ${command}\n\nbuild: dist/ gerado (index.html + src/)\n` };
}

export function mockCodeReview(h: { round: number; testsFailed: boolean; files: string[] }) {
  if (h.testsFailed) {
    return {
      approved: false,
      summary: "[SIMULADO] Testes falhando: a entrega volta para o Kai.",
      approvedPoints: [],
      risks: ["Há testes falhando no workspace."],
      requestedChanges: ["Corrigir os testes que falharam antes de nova revisão."],
    };
  }
  return {
    approved: true,
    summary: `[SIMULADO] Revisão ${h.round}: código legível, sem dependências, testes cobrindo a validação.`,
    approvedPoints: [
      "Validação isolada em módulo puro e coberta por testes",
      "Formulário acessível (label, aria-live, foco visível)",
      "Nenhum segredo ou arquivo sensível no diff",
      `${h.files.length} arquivos alterados, todos dentro do escopo da missão`,
    ],
    risks: ["Sem backend: os e-mails ainda não são gravados (próxima etapa)", "Métricas usam dados de exemplo"],
    requestedChanges: [],
  };
}
