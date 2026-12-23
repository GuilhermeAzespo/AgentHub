// PDF do relatório de segurança no design aprovado
// (docs/relatorio-seguranca-red-blue-team-exemplo.pdf): capa escura AgentHub,
// identificação, distribuição por severidade, plano de ação, fichas de
// críticas/altas, entradas compactas de médias/baixas, conclusão e apêndice.
// Gerado no servidor com pdf-lib (JavaScript puro, sem navegador).
import { degrees, PDFDocument, PDFFont, PDFPage, rgb, StandardFonts, type RGB } from "pdf-lib";
import type { ReportData, ReportFinding } from "./report-data";
import { formatSP } from "./schedule";
import { SEVERITY_LABEL, type Severity } from "./types";

const W = 595.28;
const H = 841.89;
const M = 46;
const CW = W - M * 2;
const TOP = 92; // início do conteúdo nas páginas internas
const BOTTOM = H - 58; // limite inferior (acima do rodapé)

const hex = (h: string): RGB => {
  const n = parseInt(h.replace("#", ""), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

const C = {
  ink: hex("#0f1a2e"),
  navy: hex("#0c1d38"),
  body: hex("#1e293b"),
  slate: hex("#475569"),
  muted: hex("#64748b"),
  label: hex("#4a5d7a"),
  line: hex("#d8e2ef"),
  card: hex("#f2f6fc"),
  cardAlt: hex("#f7f9fc"),
  cyan: hex("#1497c4"),
  cyanLight: hex("#5ad8f5"),
  violet: hex("#7c5cff"),
  rose: hex("#be123c"),
  roseBg: hex("#fff1f3"),
  roseLine: hex("#f3b6c2"),
  green: hex("#047857"),
  greenBg: hex("#ecfdf5"),
  greenLine: hex("#a7e8cc"),
  amber: hex("#b45309"),
  amberBg: hex("#fffbeb"),
  amberLine: hex("#f4d78a"),
  teal: hex("#0e7490"),
  white: hex("#ffffff"),
  coverBg: hex("#071325"),
  coverCard: hex("#14213a"),
  coverLine: hex("#33425e"),
  coverText: hex("#c7d2e4"),
  coverMuted: hex("#93a3bd"),
  coverGold: hex("#f3c969"),
  codeBg: hex("#0d1b33"),
  codeText: hex("#9fe6f7"),
};

const SEV_COLOR: Record<Severity, RGB> = {
  CRITICAL: hex("#dc1f45"),
  HIGH: hex("#ea6a1a"),
  MEDIUM: hex("#cf9a06"),
  LOW: hex("#5b7896"),
  INFO: hex("#64748b"),
};
const SEV_BG: Record<Severity, RGB> = {
  CRITICAL: hex("#fff1f3"),
  HIGH: hex("#fff5ec"),
  MEDIUM: hex("#fffbea"),
  LOW: hex("#f4f8fc"),
  INFO: hex("#f6f7f9"),
};

// ------------------------------------------------------------------ texto

const WIN_EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");
const MAP: Record<string, string> = { "→": "->", "←": "<-", "≤": "<=", "≥": ">=", "✓": "OK", "✔": "OK", "✗": "x", "✘": "x", "−": "-", "\t": " ", "\u2009": " ", "\u202f": " ", "≈": "~" };

/** Só caracteres que a fonte padrão (WinAnsi) desenha; o resto é trocado ou removido. */
export function san(s: string): string {
  let out = "";
  for (const ch of String(s ?? "").replace(/\r\n?/g, "\n").normalize("NFC")) {
    const c = ch.codePointAt(0)!;
    if (ch === "\n") out += ch;
    else if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || WIN_EXTRA.has(ch)) out += ch;
    else if (MAP[ch] !== undefined) out += MAP[ch];
    else if (c >= 0x2600 || (c >= 0x2190 && c <= 0x23ff) || (c >= 0x2b00 && c <= 0x2bff)) out += ""; // símbolos/emoji
    else out += "?";
  }
  return out;
}

/** Igual a san(), para texto de uma linha só: a quebra vira espaço (a fonte não desenha "\n"). */
export function san1(s: string): string {
  return san(s).replace(/\n+/g, " ");
}

interface Fonts {
  reg: PDFFont;
  bold: PDFFont;
  mono: PDFFont;
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  for (const para of san(text).split("\n")) {
    const words = para.split(/ +/);
    let cur = "";
    for (let w of words) {
      // palavra maior que a linha: quebra por caractere
      while (font.widthOfTextAtSize(w, size) > width) {
        let i = w.length;
        while (i > 1 && font.widthOfTextAtSize(w.slice(0, i), size) > width) i--;
        if (cur) {
          lines.push(cur);
          cur = "";
        }
        lines.push(w.slice(0, i));
        w = w.slice(i);
      }
      const next = cur ? `${cur} ${w}` : w;
      if (font.widthOfTextAtSize(next, size) <= width) cur = next;
      else {
        lines.push(cur);
        cur = w;
      }
    }
    lines.push(cur);
  }
  return lines;
}

// ------------------------------------------------------------------ escritor

type Seg = { text: string; font?: "reg" | "bold" | "mono"; color?: RGB };

class Writer {
  page!: PDFPage;
  y = TOP;
  readonly pages: { page: PDFPage; cover: boolean; kicker?: { prefix: string; codes: string[] } }[] = [];
  section: { prefix: string } | null = null;

  constructor(
    readonly doc: PDFDocument,
    readonly f: Fonts,
    readonly data: ReportData,
  ) {}

  /** y "de cima para baixo" → coordenada do PDF. */
  Y(top: number) {
    return H - top;
  }

  newPage(cover = false) {
    this.page = this.doc.addPage([W, H]);
    this.pages.push({ page: this.page, cover, kicker: this.section ? { prefix: this.section.prefix, codes: [] } : undefined });
    // Páginas de falhas reservam a linha do rótulo "TODAS AS FALHAS POR ESCRITO · a–b DE N".
    this.y = cover ? 0 : this.section ? TOP + 16 : TOP;
    if (!cover) this.header();
  }

  ensure(h: number) {
    if (this.y + h > BOTTOM) {
      this.newPage();
      return true;
    }
    return false;
  }

  header() {
    const p = this.page;
    p.drawText(san("AGENTHUB · RELATÓRIO DE SEGURANÇA RED/BLUE TEAM"), { x: M, y: this.Y(52), size: 9.5, font: this.f.bold, color: C.navy });
    const right = this.data.simulated ? "CONFIDENCIAL — SIMULAÇÃO" : "CONFIDENCIAL";
    this.spaced(right, W - M - this.spacedWidth(right, this.f.bold, 8, 0.6), 52, this.f.bold, 8, C.rose, 0.6);
    p.drawLine({ start: { x: M, y: this.Y(62) }, end: { x: W - M, y: this.Y(62) }, thickness: 2, color: C.navy });
    if (this.data.simulated) this.watermark();
  }

  watermark() {
    const p = this.page;
    const t = "SIMULAÇÃO";
    const size = 92;
    const w = this.f.bold.widthOfTextAtSize(san(t), size);
    p.drawText(san(t), { x: W / 2 - (w / 2) * Math.cos(Math.PI / 5), y: H / 2 - (w / 2) * Math.sin(Math.PI / 5), size, font: this.f.bold, color: hex("#d97706"), opacity: 0.07, rotate: degrees(36) });
  }

  spacedWidth(s: string, font: PDFFont, size: number, spacing: number) {
    const t = san1(s);
    return font.widthOfTextAtSize(t, size) + spacing * (t.length - 1);
  }

  /** Texto com espaçamento entre letras (rótulos em caixa alta do design). */
  spaced(s: string, x: number, top: number, font: PDFFont, size: number, color: RGB, spacing = 0.9) {
    let cx = x;
    for (const ch of san1(s)) {
      this.page.drawText(ch, { x: cx, y: this.Y(top), size, font, color });
      cx += font.widthOfTextAtSize(ch, size) + spacing;
    }
    return cx - x;
  }

  text(s: string, x: number, top: number, o: { size?: number; font?: PDFFont; color?: RGB; width?: number; lh?: number; page?: PDFPage } = {}) {
    const size = o.size ?? 10;
    const font = o.font ?? this.f.reg;
    const lh = o.lh ?? size * 1.42;
    const lines = o.width ? wrap(s, font, size, o.width) : [san1(s)];
    const pg = o.page ?? this.page;
    lines.forEach((l, i) => pg.drawText(l, { x, y: this.Y(top + size + i * lh), size, font, color: o.color ?? C.body }));
    return lines.length * lh;
  }

  measure(s: string, width: number, size = 10, font: PDFFont = this.f.reg, lh?: number) {
    return wrap(s, font, size, width).length * (lh ?? size * 1.42);
  }

  /** Parágrafo com trechos em **negrito**. */
  rich(s: string, x: number, top: number, width: number, size = 10, color: RGB = C.body, lh = size * 1.5) {
    const segs: Seg[] = s.split(/(\*\*[^*]+\*\*)/).filter(Boolean).map((t) => (t.startsWith("**") ? { text: t.slice(2, -2), font: "bold" } : { text: t, font: "reg" }));
    return this.segments(segs, x, top, width, size, color, lh);
  }

  measureRich(s: string, width: number, size = 10, lh = size * 1.5) {
    const segs: Seg[] = s.split(/(\*\*[^*]+\*\*)/).filter(Boolean).map((t) => (t.startsWith("**") ? { text: t.slice(2, -2), font: "bold" } : { text: t, font: "reg" }));
    return this.segments(segs, 0, 0, width, size, C.body, lh, true);
  }

  /** Escreve trechos com fontes/cores diferentes na mesma linha, com quebra. */
  segments(segs: Seg[], x: number, top: number, width: number, size: number, color: RGB, lh: number, dry = false) {
    const words: { w: string; font: PDFFont; color: RGB }[] = [];
    for (const s of segs) {
      const font = s.font === "bold" ? this.f.bold : s.font === "mono" ? this.f.mono : this.f.reg;
      const parts = san(s.text).split(/(\s+)/);
      for (const p of parts) if (p) words.push({ w: p, font, color: s.color ?? color });
    }
    let line = 0;
    let cx = 0;
    // Junta palavras seguidas de mesma fonte/cor num único drawText (com os espaços),
    // para o texto copiado/pesquisado no PDF sair com espaços entre as palavras.
    let run: { text: string; x: number; font: PDFFont; color: RGB } | null = null;
    let pendingSpace = false;
    const flush = () => {
      if (run && !dry) this.page.drawText(run.text, { x: x + run.x, y: this.Y(top + size + line * lh), size, font: run.font, color: run.color });
      run = null;
    };
    for (const wd of words) {
      if (/^\s+$/.test(wd.w)) {
        if (cx > 0) pendingSpace = true;
        continue;
      }
      const space = pendingSpace ? wd.font.widthOfTextAtSize(" ", size) : 0;
      const ww = wd.font.widthOfTextAtSize(wd.w, size);
      pendingSpace = false;
      if (cx + space + ww > width && cx > 0) {
        flush();
        line++;
        cx = 0;
        run = { text: wd.w, x: 0, font: wd.font, color: wd.color };
        cx = ww;
        continue;
      }
      const r = run as { text: string; x: number; font: PDFFont; color: RGB } | null;
      if (r && r.font === wd.font && r.color === wd.color) r.text += (space ? " " : "") + wd.w;
      else {
        flush();
        run = { text: (space ? " " : "") + wd.w, x: cx, font: wd.font, color: wd.color };
      }
      cx += space + ww;
    }
    flush();
    return (line + 1) * lh;
  }

  roundRect(x: number, top: number, w: number, h: number, r: number, o: { fill?: RGB; stroke?: RGB; sw?: number; page?: PDFPage; opacity?: number }) {
    r = Math.min(r, w / 2, h / 2);
    const path = `M ${r} 0 L ${w - r} 0 Q ${w} 0 ${w} ${r} L ${w} ${h - r} Q ${w} ${h} ${w - r} ${h} L ${r} ${h} Q 0 ${h} 0 ${h - r} L 0 ${r} Q 0 0 ${r} 0 Z`;
    (o.page ?? this.page).drawSvgPath(path, {
      x,
      y: this.Y(top),
      color: o.fill,
      borderColor: o.stroke,
      borderWidth: o.stroke ? (o.sw ?? 0.8) : 0,
      opacity: o.opacity,
      borderOpacity: o.opacity,
    });
  }

  /** Cartão com borda esquerda colorida (como no modelo). */
  accentCard(x: number, top: number, w: number, h: number, accent: RGB, fill = C.card) {
    this.roundRect(x, top, w, h, 9, { fill: accent });
    this.roundRect(x + 3, top, w - 3, h, 9, { fill, stroke: C.line, sw: 0.6 });
    this.page.drawRectangle({ x: x + 3, y: this.Y(top + h - 1), width: 10, height: h - 2, color: fill });
  }

  badge(label: string, xRight: number, top: number, color: RGB, size = 8.5) {
    const t = san1(label);
    const w = this.f.bold.widthOfTextAtSize(t, size) + 18;
    this.roundRect(xRight - w, top, w, size + 10, (size + 10) / 2, { fill: color });
    this.page.drawText(t, { x: xRight - w + 9, y: this.Y(top + size + 3.4), size, font: this.f.bold, color: C.white });
    return w;
  }

  kicker(s: string, top = this.y) {
    this.spaced(s.toUpperCase(), M, top, this.f.bold, 8.5, C.cyan, 1);
  }

  h1(s: string) {
    this.y += this.text(s, M, this.y, { size: 20, font: this.f.bold, color: C.ink, lh: 24 }) + 10;
  }

  h2(s: string) {
    this.ensure(40);
    this.y += this.text(s, M, this.y, { size: 13, font: this.f.bold, color: C.ink, lh: 17 }) + 6;
  }

  bullets(items: string[], x = M, width = CW, size = 10) {
    for (const it of items) {
      const h = this.measureRich(it, width - 14, size, size * 1.45);
      this.ensure(h + 4);
      this.page.drawCircle({ x: x + 3.5, y: this.Y(this.y + size * 0.72), size: 1.9, color: C.body });
      this.rich(it, x + 14, this.y, width - 14, size, C.body, size * 1.45);
      this.y += h + 4;
    }
  }

  callout(s: string, tone: "rose" | "green" | "amber") {
    const bg = tone === "rose" ? C.roseBg : tone === "green" ? C.greenBg : C.amberBg;
    const ln = tone === "rose" ? C.roseLine : tone === "green" ? C.greenLine : C.amberLine;
    const h = this.measureRich(s, CW - 40, 10) + 26;
    this.ensure(h + 8);
    this.roundRect(M, this.y, CW, h, 9, { fill: bg, stroke: ln, sw: 0.8 });
    this.rich(s, M + 20, this.y + 13, CW - 40, 10, C.body);
    this.y += h + 14;
  }

  /** Tabela com cabeçalho azul-marinho e linhas alternadas; repete o cabeçalho ao quebrar página. */
  table(cols: { title: string; w: number; bold?: boolean }[], rows: string[][], o: { size?: number; boldLast?: boolean } = {}) {
    const size = o.size ?? 9.5;
    const pad = 9;
    const drawHead = () => {
      const hh = Math.max(...cols.map((c) => this.measure(c.title, c.w - pad * 2, size, this.f.bold))) + pad * 2;
      this.page.drawRectangle({ x: M, y: this.Y(this.y + hh), width: CW, height: hh, color: C.navy });
      let cx = M;
      for (const c of cols) {
        this.text(c.title, cx + pad, this.y + pad - 1, { size, font: this.f.bold, color: C.white, width: c.w - pad * 2 });
        cx += c.w;
      }
      this.y += hh;
    };
    this.ensure(60);
    drawHead();
    rows.forEach((r, ri) => {
      const isLast = o.boldLast && ri === rows.length - 1;
      const rh = Math.max(...cols.map((c, i) => this.measure(r[i] ?? "", c.w - pad * 2, size, c.bold || isLast ? this.f.bold : this.f.reg))) + pad * 2;
      if (this.ensure(rh)) drawHead();
      if (ri % 2 === 0) this.page.drawRectangle({ x: M, y: this.Y(this.y + rh), width: CW, height: rh, color: C.cardAlt });
      let cx = M;
      cols.forEach((c, i) => {
        this.text(r[i] ?? "", cx + pad, this.y + pad - 1, { size, font: c.bold || isLast ? this.f.bold : this.f.reg, color: C.body, width: c.w - pad * 2 });
        cx += c.w;
      });
      this.y += rh;
      this.page.drawLine({ start: { x: M, y: this.Y(this.y) }, end: { x: W - M, y: this.Y(this.y) }, thickness: 0.6, color: C.line });
    });
    this.y += 14;
  }

  markCode(code: string) {
    const k = this.pages[this.pages.length - 1].kicker;
    if (k) k.codes.push(code);
  }
}

// ------------------------------------------------------------------ páginas

function cover(w: Writer) {
  const d = w.data;
  w.newPage(true);
  const p = w.page;
  p.drawRectangle({ x: 0, y: 0, width: W, height: H, color: C.coverBg });
  // brilhos (violeta no alto à direita, ciano embaixo à esquerda)
  for (let i = 0; i < 18; i++) p.drawCircle({ x: W - 90, y: H - 60, size: 320 - i * 16, color: hex("#3b2fa0"), opacity: 0.035 });
  for (let i = 0; i < 16; i++) p.drawCircle({ x: 30, y: 40, size: 260 - i * 15, color: hex("#0b6a82"), opacity: 0.04 });

  w.spaced("AGENT", M, 62, w.f.bold, 11, C.white, 2.4);
  w.spaced("HUB", M + w.spacedWidth("AGENT", w.f.bold, 11, 2.4) + 2.4, 62, w.f.bold, 11, C.cyanLight, 2.4);
  const pill = d.simulated ? "SIMULAÇÃO · DADOS DE EXEMPLO" : "CONFIDENCIAL";
  const pw = w.spacedWidth(pill, w.f.bold, 8, 1.1) + 30;
  w.roundRect(W - M - pw, 50, pw, 24, 12, { stroke: d.simulated ? C.coverGold : hex("#e06c8a"), sw: 1 });
  w.spaced(pill, W - M - pw + 15, 58, w.f.bold, 8, d.simulated ? C.coverGold : hex("#f7a3b7"), 1.1);

  w.text("Relatório de", M, 150, { size: 42, font: w.f.bold, color: C.white });
  w.text("Segurança", M, 200, { size: 42, font: w.f.bold, color: C.white });
  w.segments(
    [
      { text: "Red Team", font: "bold", color: hex("#ff7a93") },
      { text: " + ", color: C.coverText },
      { text: "Blue Team", font: "bold", color: C.cyanLight },
      { text: "  ·  Rex ataca, Bia defende e valida", color: C.coverText },
    ],
    M,
    266,
    CW,
    15,
    C.coverText,
    20,
  );

  // score + status
  const top = 318;
  const blocked = d.status === "BLOCKED";
  // Sem a análise do Rex/Bia nunca sai verde na capa.
  const ok = d.status === "PASSED" && !d.aiNotice;
  const tone = blocked ? hex("#ff7a93") : ok ? hex("#5ee0a8") : C.coverGold;
  w.roundRect(M, top, 118, 112, 12, { fill: C.coverCard, stroke: C.coverLine, sw: 0.8 });
  const sl = "SCORE";
  w.text(sl, M + 59 - w.f.reg.widthOfTextAtSize(sl, 8.5) / 2, top + 22, { size: 8.5, color: C.coverMuted });
  const sc = String(d.score);
  w.text(sc, M + 59 - w.f.bold.widthOfTextAtSize(sc, 40) / 2, top + 36, { size: 40, font: w.f.bold, color: tone });
  w.text("/ 100", M + 59 - w.f.reg.widthOfTextAtSize("/ 100", 10) / 2, top + 84, { size: 10, color: C.coverText });
  const bx = M + 132;
  const bw = CW - 132;
  w.roundRect(bx, top, bw, 112, 12, { fill: blocked ? hex("#2a1b33") : ok ? hex("#0f2a2a") : hex("#2a2617"), stroke: blocked ? hex("#b3405e") : ok ? hex("#2f8f6d") : hex("#9c7b2c"), sw: 0.8 });
  w.text(d.statusTitle, bx + 20, top + 22, { size: d.statusTitle.length > 30 ? 11.5 : 14, font: w.f.bold, color: tone });
  w.text(d.statusText, bx + 20, top + 46, { size: 10, color: C.coverText, width: bw - 40, lh: 15 });

  // identificação
  const fields: [string, string][] = [
    ["Empresa", d.company],
    ["Data da checagem", formatSP(d.startedAt).replace(", ", " às ")],
    ["Site/Sistema checado", d.system],
    ["Tipo de checagem", `${d.kindLabel} · perfil ${d.profileLabel.toLowerCase()}`],
    ["Alvo testado", d.target ? `${d.target.value ?? d.target.url} (${d.target.kindLabel ?? "alvo"})` : "nenhum (checagem só de código)"],
    ["URL final", d.target?.url ?? "—"],
    ["IPs resolvidos", d.target?.ips?.length ? d.target.ips.join(", ") : "—"],
    ["Ambiente", d.target?.environmentLabel ?? "—"],
    ["Total de vulnerabilidades", `${d.total}`],
    ["Responsáveis", "Rex (Red Team) · Bia (Blue Team)"],
    ["Versão do relatório", d.version > 1 ? `v${d.version} (as anteriores ficam no histórico da execução)` : "v1"],
  ];
  let y = top + 140;
  const colW = (CW - 24) / 2;
  for (let i = 0; i < fields.length; i += 2) {
    let rowH = 0;
    for (let j = 0; j < 2; j++) {
      const f = fields[i + j];
      if (!f) continue;
      const x = M + j * (colW + 24);
      w.text(f[0], x, y, { size: 9.5, color: C.coverMuted });
      const h = w.text(f[1], x, y + 15, { size: 10.5, font: w.f.bold, color: C.white, width: colW, lh: 14 });
      rowH = Math.max(rowH, 15 + h);
    }
    y += rowH + 12;
  }
  y += 6;
  if (d.aiNotice) {
    // Aviso de análise de IA pendente/não feita: na capa, antes de qualquer leitura.
    const txt = `**${d.aiStatus === "pending" ? "ANÁLISE DE IA PENDENTE" : "SEM ANÁLISE DE IA"}.** ${d.aiNotice}`;
    const h = w.measureRich(txt, CW - 32, 9.5, 14) + 20;
    w.roundRect(M, y, CW, h, 10, { fill: hex("#2a2617"), stroke: C.coverGold, sw: 1 });
    w.rich(txt, M + 16, y + 10, CW - 32, 9.5, C.coverGold, 14);
    y += h + 12;
  }
  const cls = d.simulated
    ? "**Execução de SIMULAÇÃO — dados de exemplo, não é resultado de uma checagem real.** Nenhuma requisição foi feita a um alvo real."
    : `**Classificação: CONFIDENCIAL.** Uso interno de ${d.company}. Contém detalhes de vulnerabilidades: não distribuir fora da equipe responsável.`;
  w.rich(cls, M, y, CW, 9.5, d.simulated ? C.coverGold : C.coverText, 14);
}

function identification(w: Writer) {
  const d = w.data;
  w.newPage();
  w.kicker("Identificação");
  w.y += 16;
  w.h1("Resumo da checagem");
  const half = (CW - 16) / 2;

  const card = (x: number, top: number, width: number, label: string, value: string, sub: string | null, accent: RGB) => {
    const h = 30 + w.measure(value, width - 44, 12.5, w.f.bold, 16) + (sub ? w.measure(sub, width - 44, 8.5, w.f.reg, 12) + 4 : 0) + 14;
    return {
      h,
      draw: (hh: number) => {
        w.accentCard(x, top, width, hh, accent);
        w.spaced(label.toUpperCase(), x + 22, top + 16, w.f.bold, 7.5, C.label, 0.9);
        const vh = w.text(value, x + 22, top + 30, { size: 12.5, font: w.f.bold, color: C.ink, width: width - 44, lh: 16 });
        if (sub) w.text(sub, x + 22, top + 30 + vh + 4, { size: 8.5, color: C.slate, width: width - 44, lh: 12 });
      },
    };
  };
  const breakdown = `${d.counts.CRITICAL} crítica(s) · ${d.counts.HIGH} alta(s) · ${d.counts.MEDIUM} média(s) · ${d.counts.LOW} baixa(s)${d.counts.INFO ? ` · ${d.counts.INFO} informativa(s)` : ""}`;
  const a = card(M, w.y, half, "Empresa", d.company, d.companyMissing ? "Defina a empresa do projeto em Segurança → Alvos." : null, C.cyan);
  const b = card(M + half + 16, w.y, half, "Total de vulnerabilidades", String(d.total), breakdown, C.cyan);
  const hh = Math.max(a.h, b.h);
  a.draw(hh);
  b.draw(hh);
  w.y += hh + 12;

  const t = d.target;
  const sub = t
    ? `Alvo testado (${t.kindLabel ?? "alvo"}): ${t.value ?? t.url} · URL final: ${t.url} · IPs: ${t.ips?.length ? t.ips.join(", ") : "não resolvidos"} · Ambiente: ${t.environmentLabel ?? "—"}${d.dynamicTested ? "" : ` · teste dinâmico não feito (${d.codeOnlyReason})`}`
    : "Checagem só de código/repositório: nenhum alvo (DNS/FQDN, IP ou URL) foi testado.";
  const c = card(M, w.y, CW, "Site / Sistema checado", d.system, sub, C.cyan);
  c.draw(c.h);
  w.y += c.h + 12;

  const meta = card(M, w.y, CW, "Checagem", `${d.kindLabel} · perfil ${d.profileLabel.toLowerCase()} · ${formatSP(d.startedAt)}`, `Duração ${d.durationS} s · responsáveis Rex (Red Team) e Bia (Blue Team)${d.requestedBy ? ` · pedida por ${d.requestedBy}` : ""} · execução ${d.scanId}`, C.cyan);
  meta.draw(meta.h);
  w.y += meta.h + 12;

  // recomendações prioritárias
  const recH = 34 + d.recommendations.reduce((s, r) => s + w.measureRich(`**${r.when}:** ${r.text}`, CW - 58, 10, 14.5) + 5, 0) + 8;
  w.ensure(recH + 10);
  w.accentCard(M, w.y, CW, recH, C.violet);
  w.spaced("RECOMENDAÇÕES PRIORITÁRIAS", M + 22, w.y + 16, w.f.bold, 7.5, C.label, 0.9);
  let ry = w.y + 34;
  for (const r of d.recommendations) {
    w.page.drawCircle({ x: M + 26, y: w.Y(ry + 7.3), size: 1.9, color: C.body });
    ry += w.rich(`**${r.when}:** ${r.text}`, M + 36, ry, CW - 58, 10, C.body, 14.5) + 5;
  }
  w.y += recH + 14;

  if (d.aiNotice) w.callout(`**${d.aiStatus === "pending" ? "Análise de IA pendente" : "Sem análise de IA"} — este resultado não é uma aprovação.** ${d.aiNotice}`, "amber");
  const statusLine =
    d.status === "BLOCKED"
      ? `**Status: Bloqueado — ${d.blockingCount} achado(s) crítico(s)/alto(s).** Score: **${d.score}/100**. Checagem ${d.kindLabel.toLowerCase()} em ${formatSP(d.startedAt)}, por Rex (Red Team) e Bia (Blue Team).`
      : d.status === "PASSED" && d.aiNotice
        ? `**Status: ${d.statusTitle.toLowerCase()}.** ${d.statusText} Score parcial: **${d.score}/100**.`
        : d.status === "PASSED"
        ? `**Status: Liberado — nenhum crítico/alto aberto.** Score: **${d.score}/100**. Checagem ${d.kindLabel.toLowerCase()} em ${formatSP(d.startedAt)}, por Rex (Red Team) e Bia (Blue Team).`
        : `**Status: ${d.statusTitle.toLowerCase()}.** ${d.statusText} Score parcial: **${d.score}/100**.`;
  w.callout(statusLine, d.status === "PASSED" && !d.aiNotice ? "green" : d.status === "BLOCKED" ? "rose" : "amber");

  w.h2("Resumo executivo, em linguagem simples");
  for (const para of d.summary) {
    const h = w.measureRich(para, CW, 10.5, 15.5);
    w.ensure(h + 8);
    w.rich(para, M, w.y, CW, 10.5, C.body, 15.5);
    w.y += h + 8;
  }
}

function distribution(w: Writer) {
  const d = w.data;
  w.newPage();
  w.kicker("Resultado");
  w.y += 16;
  w.h1("Distribuição por severidade");
  const sevs: Severity[] = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];
  const bw = (CW - 3 * 12) / 4;
  sevs.forEach((s, i) => {
    const x = M + i * (bw + 12);
    w.roundRect(x, w.y, bw, 78, 12, { fill: C.cardAlt, stroke: C.line, sw: 0.8 });
    const n = String(d.counts[s]);
    w.text(n, x + bw / 2 - w.f.bold.widthOfTextAtSize(n, 28) / 2, w.y + 14, { size: 28, font: w.f.bold, color: SEV_COLOR[s] });
    const lbl = SEVERITY_LABEL[s].toUpperCase();
    const lw = w.spacedWidth(lbl, w.f.bold, 8, 1);
    w.spaced(lbl, x + bw / 2 - lw / 2, w.y + 54, w.f.bold, 8, C.label, 1);
  });
  w.y += 96;
  const max = Math.max(1, ...sevs.map((s) => d.counts[s]));
  const labels: Record<Severity, string> = { CRITICAL: "Críticas", HIGH: "Altas", MEDIUM: "Médias", LOW: "Baixas", INFO: "Informativas" };
  const trackX = M + 92;
  const trackW = CW - 92 - 30;
  for (const s of sevs) {
    w.text(labels[s], M, w.y, { size: 10, color: C.body });
    w.roundRect(trackX, w.y + 1, trackW, 11, 5.5, { fill: hex("#e6edf6") });
    const fw = d.counts[s] ? Math.max(11, (trackW * d.counts[s]) / max) : 0;
    if (fw) w.roundRect(trackX, w.y + 1, fw, 11, 5.5, { fill: SEV_COLOR[s] });
    w.text(String(d.counts[s]), trackX + trackW + 10, w.y, { size: 10, font: w.f.bold, color: C.ink });
    w.y += 21;
  }
  if (d.counts.INFO) {
    w.text(`+ ${d.counts.INFO} informativa(s), sem prazo de correção (listadas uma a uma no fim das falhas).`, M, w.y, { size: 8.5, color: C.muted });
    w.y += 14;
  }
  w.y += 10;
  w.table(
    [
      { title: "Severidade", w: 92, bold: true },
      { title: "Quantidade", w: 80 },
      { title: "Significado prático", w: CW - 92 - 80 - 90 },
      { title: "Prazo-alvo", w: 90 },
    ],
    [
      ["Crítica", String(d.counts.CRITICAL), "Bloqueia entrega; risco imediato", "24 horas"],
      ["Alta", String(d.counts.HIGH), "Bloqueia entrega; corrigir na mesma rodada", "7 dias"],
      ["Média", String(d.counts.MEDIUM), "Endurece a defesa; entra no plano do mês", "30 dias"],
      ["Baixa", String(d.counts.LOW), "Higiene e redução de exposição", "30 dias"],
      ["Total", String(d.counts.CRITICAL + d.counts.HIGH + d.counts.MEDIUM + d.counts.LOW), `Score ${d.score}/100${d.blockingCount ? " enquanto houver crítico/alto aberto" : ""}`, ""],
    ],
    { boldLast: true },
  );

  w.h2("Escopo e método");
  const colW = (CW - 24) / 2;
  const startY = w.y;
  const col = (title: string, items: string[], x: number) => {
    let y = startY;
    y += w.text(title, x, y, { size: 10.5, font: w.f.bold, color: C.ink }) + 3;
    for (const it of items) {
      const h = w.measure(it, colW - 14, 9.5, w.f.reg, 13.5);
      if (y + h > BOTTOM) break;
      w.page.drawCircle({ x: x + 3.5, y: w.Y(y + 7), size: 1.8, color: C.body });
      w.text(it, x + 14, y, { size: 9.5, color: C.body, width: colW - 14, lh: 13.5 });
      y += h + 4;
    }
    return y;
  };
  const y1 = col(d.target && d.dynamicTested ? "O que foi checado" : "O que foi checado (só código)", d.scopeChecked, M);
  const y2 = col("Regras e limitações", d.scopeRules, M + colW + 24);
  w.y = Math.max(y1, y2) + 10;
}

function actionPlan(w: Writer) {
  const d = w.data;
  w.newPage();
  w.kicker("Plano de ação");
  w.y += 16;
  w.h1("O que fazer, em que ordem");
  w.table(
    [
      { title: "Quando", w: 78, bold: true },
      { title: "Ações", w: CW - 78 - 105 - 140 },
      { title: "Responsável sugerido", w: 105 },
      { title: "Critério de reteste", w: 140 },
    ],
    d.plan.map((r) => [r.when, r.actions, r.owners, r.retest]),
  );
  w.h2("Como um achado é fechado");
  w.bullets([
    "**Corrigido** não é o mesmo que **fechado**: quem corrige não fecha o próprio achado.",
    "A Bia retesta seguindo o critério escrito na ficha de cada falha e registra o resultado.",
    "Se o reteste falhar, o achado volta para a fila com a mesma severidade e o bloqueio continua.",
    "Aceite de risco só com registro, justificativa, responsável e data de expiração (ver conclusão).",
  ]);
  w.y += 8;
  w.callout("**Regra do portão:** enquanto existir achado crítico ou alto aberto, o AgentHub não entrega, não faz merge e não sobe release. Sem exceção silenciosa.", "rose");
}

function detailCard(w: Writer, f: ReportFinding) {
  const pad = 20;
  const labelW = 100;
  const valW = CW - pad * 2 - labelW;
  const rows: [string, string, boolean?][] = [
    ["Onde", f.where],
    ["Descrição", f.description || f.title],
    ["Impacto", f.impact || "—"],
    ["Evidência", f.evidence || "—", true],
    ["Recomendação", f.recommendation],
    ["Responsável", f.owner],
    ["Reteste (Bia)", f.retest],
    ["Situação", `${f.status}${f.due ? ` · prazo ${f.due}` : ""}${f.earlier ? ` · ${f.earlier}` : ""}${f.riskAccepted ? ` · risco aceito por ${f.riskAccepted.by} até ${f.riskAccepted.until}: ${f.riskAccepted.justification}` : ""}`],
  ];
  if (f.triageNote) rows.push(["Triagem da Bia", f.triageNote]);
  const rowH = (r: [string, string, boolean?]) => (r[2] ? w.measure(r[1], valW - 12, 8.3, w.f.mono, 11.5) + 8 : w.measure(r[1], valW, 9.5, w.f.reg, 13.5)) + 6;
  const titleH = w.measure(f.title, CW - pad * 2 - 80, 12.5, w.f.bold, 16);
  const h = 24 + 12 + titleH + 12 + rows.reduce((s, r) => s + rowH(r), 0) + 12;
  w.ensure(h + 14);
  w.markCode(f.code);
  const top = w.y;
  w.roundRect(M, top, CW, h, 12, { fill: C.white, stroke: C.line, sw: 0.9 });
  w.spaced(`${f.code} · ${f.category}`.toUpperCase(), M + pad, top + 22, w.f.bold, 7.5, C.label, 0.9);
  w.badge(SEVERITY_LABEL[f.severity], W - M - pad, top + 20, SEV_COLOR[f.severity]);
  w.text(f.title, M + pad, top + 34, { size: 12.5, font: w.f.bold, color: C.ink, width: CW - pad * 2 - 80, lh: 16 });
  let y = top + 34 + titleH + 8;
  w.page.drawLine({ start: { x: M + pad, y: w.Y(y) }, end: { x: W - M - pad, y: w.Y(y) }, thickness: 0.7, color: C.line });
  y += 9;
  for (const r of rows) {
    const rh = rowH(r);
    w.text(r[0], M + pad, y, { size: 9.5, font: w.f.bold, color: C.label });
    if (r[2]) {
      const eh = w.measure(r[1], valW - 12, 8.3, w.f.mono, 11.5) + 6;
      w.roundRect(M + pad + labelW, y - 1, Math.min(valW, Math.max(0, ...san(r[1]).split("\n").map((l) => w.f.mono.widthOfTextAtSize(l, 8.3))) + 14), eh, 5, { fill: C.codeBg });
      w.text(r[1], M + pad + labelW + 6, y + 2, { size: 8.3, font: w.f.mono, color: C.codeText, width: valW - 12, lh: 11.5 });
    } else {
      w.text(r[1], M + pad + labelW, y, { size: 9.5, color: C.body, width: valW, lh: 13.5 });
    }
    y += rh;
  }
  w.y = top + h + 16;
}

function compactEntry(w: Writer, f: ReportFinding) {
  const pad = 18;
  const width = CW - pad * 2;
  const head = `${f.code} · ${f.title}`;
  const badgeW = w.f.bold.widthOfTextAtSize(san1(SEVERITY_LABEL[f.severity]), 8.5) + 18;
  const headLines = wrap(head, w.f.bold, 10.5, width - badgeW - 8);
  const where = `Onde: ${f.where}`;
  const desc = f.description || f.title;
  const rec = `**Recomendação:** ${f.recommendation}`;
  const extra = f.earlier || f.riskAccepted ? `${f.earlier ? `Origem: ${f.earlier}.` : ""}${f.riskAccepted ? ` Risco aceito por ${f.riskAccepted.by} até ${f.riskAccepted.until}: ${f.riskAccepted.justification}` : ""}` : "";
  const h =
    12 + headLines.length * 15 + 3 + w.measure(desc, width, 9.5, w.f.reg, 13.5) + 3 + w.measureRich(rec, width, 9.5, 13.5) + 3 + w.measure(where, width, 8, w.f.reg, 11) + (extra ? w.measure(extra, width, 8, w.f.reg, 11) + 2 : 0) + 12;
  w.ensure(h + 10);
  w.markCode(f.code);
  const top = w.y;
  w.roundRect(M, top, CW, h, 8, { fill: SEV_BG[f.severity] });
  w.page.drawRectangle({ x: M, y: w.Y(top + h), width: 3, height: h, color: SEV_COLOR[f.severity] });
  let y = top + 12;
  headLines.forEach((l, i) => {
    w.page.drawText(l, { x: M + pad, y: w.Y(y + 10.5 + i * 15), size: 10.5, font: w.f.bold, color: C.ink });
  });
  const lastW = w.f.bold.widthOfTextAtSize(headLines[headLines.length - 1], 10.5);
  w.badge(SEVERITY_LABEL[f.severity], M + pad + lastW + 8 + badgeW, y + (headLines.length - 1) * 15 - 2, SEV_COLOR[f.severity]);
  y += headLines.length * 15 + 3;
  y += w.text(desc, M + pad, y, { size: 9.5, color: C.body, width, lh: 13.5 }) + 3;
  y += w.segments([{ text: "Recomendação:", font: "bold", color: C.teal }, { text: ` ${f.recommendation}` }], M + pad, y, width, 9.5, C.body, 13.5) + 3;
  y += w.text(where, M + pad, y, { size: 8, color: C.muted, width, lh: 11 });
  if (extra) w.text(extra, M + pad, y + 2, { size: 8, color: C.amber, width, lh: 11 });
  w.y = top + h + 10;
}

function findingsSection(w: Writer, title: string, list: ReportFinding[], detailed: boolean, footnote?: string) {
  if (!list.length) return;
  w.section = { prefix: "Todas as falhas por escrito" };
  w.newPage();
  w.h1(title);
  for (const f of list) {
    if (detailed) detailCard(w, f);
    else compactEntry(w, f);
  }
  if (footnote) {
    w.ensure(20);
    w.y += w.text(footnote, M, w.y, { size: 8.5, color: C.muted, width: CW, lh: 12 }) + 6;
  }
  w.section = null;
}

function conclusion(w: Writer) {
  const d = w.data;
  w.ensure(160);
  w.h2("Conclusão e parecer do Blue Team");
  const [first, ...rest] = d.verdict.split("\n\n");
  const p1 = `**Parecer da Bia${d.simulated ? " (simulação)" : ""}:** ${first}`;
  let h = w.measureRich(p1, CW, 10.5, 15.5);
  w.ensure(h + 8);
  w.rich(p1, M, w.y, CW, 10.5, C.body, 15.5);
  w.y += h + 8;
  for (const para of rest) {
    h = w.measure(para, CW, 10, w.f.reg, 14.5);
    w.ensure(h + 8);
    w.text(para, M, w.y, { size: 10, color: C.slate, width: CW, lh: 14.5 });
    w.y += h + 8;
  }
  const acc = "Aceite de risco é exceção formal: exige justificativa escrita, responsável nomeado, medida compensatória e data de expiração. Vencido o prazo sem correção, o achado volta a bloquear automaticamente.";
  h = w.measure(acc, CW, 10.5, w.f.reg, 15.5);
  w.ensure(h + 8);
  w.text(acc, M, w.y, { size: 10.5, color: C.body, width: CW, lh: 15.5 });
  w.y += h + 10;
  const accepted = d.findings.filter((f) => f.riskAccepted);
  if (accepted.length) {
    w.h2("Riscos aceitos vigentes");
    w.bullets(accepted.map((f) => `**${f.code} · ${f.title}** — aceito por ${f.riskAccepted!.by} até ${f.riskAccepted!.until}. Justificativa: ${f.riskAccepted!.justification}`));
  }
  if (d.fixed.length) {
    w.h2("Corrigidos com reteste nesta execução");
    w.bullets(d.fixed.map((f) => `[${SEVERITY_LABEL[f.severity]}] ${f.title}`));
  }
  if (d.falsePositives.length) {
    w.h2("Falsos positivos justificados (não contam)");
    w.bullets(d.falsePositives.map((f) => `**${f.title}** — ${f.justification} (${f.origin})`));
  }
  if (d.reconciliation.length) {
    w.h2("Como os números foram contados");
    w.bullets(d.reconciliation);
  }
}

function appendix(w: Writer) {
  const d = w.data;
  w.newPage();
  w.kicker("Apêndice");
  w.y += 16;
  w.h1("Rotina de testes regulares");
  w.y += w.text("Horários de Brasília, conforme a agenda do AgentHub. Cada execução gera um relatório neste mesmo formato, comparando com a checagem anterior.", M, w.y, { size: 10, color: C.body, width: CW, lh: 14.5 }) + 12;
  w.table(
    [
      { title: "Frequência", w: 82, bold: true },
      { title: "Horário", w: 92 },
      { title: "O que roda", w: CW - 82 - 92 - 100 - 96 },
      { title: "Alvo", w: 100 },
      { title: "Próxima", w: 96 },
    ],
    d.schedules.map((s) => [s.frequency, s.when, `${s.what}${s.state !== "ativo" ? ` (${s.state})` : ""}`, s.target, s.next]),
    { size: 9 },
  );

  if (d.target) {
    w.h2("Alvo autorizado para teste dinâmico");
    const t = d.target;
    const a = t.authorization;
    w.bullets([
      `**Alvo:** ${t.value ?? t.url} (${t.kindLabel ?? "alvo"}) → ${t.url}${t.label ? ` · ${t.label}` : ""}`,
      `**IPs resolvidos nesta execução:** ${t.ips?.length ? t.ips.join(", ") : "não resolvidos"}${t.pinnedIp ? ` · conexões fixadas em ${t.pinnedIp}` : ""}`,
      `**Ambiente:** ${t.environmentLabel ?? "—"}${t.owner ? ` · responsável técnico: ${t.owner}` : ""}`,
      `**Autorização:** ${a?.by ? `${a.by}, em ${a.at ? formatSP(new Date(a.at)) : "—"}, válida até ${a.expiresAt ? formatSP(new Date(a.expiresAt)) : "—"}` : "não registrada"}${a?.note ? ` · ${a.note}` : ""}`,
      `**Credencial de teste:** ${t.credential ?? "nenhuma (área autenticada não testada)"}`,
    ]);
    w.y += 6;
  }

  w.h2("Histórico resumido da execução");
  w.table(
    [
      { title: "Fase", w: 170, bold: true },
      { title: "Situação", w: 80 },
      { title: "Detalhe", w: CW - 170 - 80 - 70 },
      { title: "Horário", w: 70 },
    ],
    d.phases.length
      ? d.phases.map((p) => [p.label, { pending: "não rodou", running: "em andamento", done: "concluída", skipped: "pulada", error: "erro", stopped: "interrompida" }[p.status] ?? p.status, p.note ?? "", p.startedAt ? formatSP(new Date(p.startedAt)).split(" ")[1] ?? "" : "—"])
      : [["Execução anterior ao registro de fases", "—", "veja ferramentas abaixo", "—"]],
    { size: 9 },
  );
  if (d.tools.length) {
    w.table(
      [
        { title: "Ferramenta", w: 130, bold: true },
        { title: "Situação", w: 80 },
        { title: "Achados", w: 55 },
        { title: "Observação", w: CW - 130 - 80 - 55 },
      ],
      d.tools.map((t) => [t.name, { ran: "rodou", simulated: "simulada", unavailable: "indisponível", skipped: "pulada", error: "erro" }[t.status] ?? t.status, String(t.findings), t.note ?? ""]),
      { size: 8.5 },
    );
  }

  w.h2("Limitações: o que não foi testado");
  w.bullets(d.limitations);
  w.y += 10;

  w.ensure(70);
  const half = (CW - 24) / 2;
  for (const [i, who, role] of [
    [0, "Rex", "Red Team — achados e cenários de teste"],
    [1, "Bia", "Blue Team — classificação, correção e reteste"],
  ] as const) {
    const x = M + i * (half + 24);
    w.page.drawLine({ start: { x, y: w.Y(w.y) }, end: { x: x + half, y: w.Y(w.y) }, thickness: 1.2, color: C.ink });
    w.text(who, x, w.y + 10, { size: 10.5, font: w.f.bold, color: C.ink });
    w.text(role, x, w.y + 26, { size: 8.5, color: C.muted });
  }
  w.y += 52;
  w.text(
    `Relatório gerado pelo AgentHub em ${formatSP(d.generatedAt)} a partir dos dados salvos da execução ${d.scanId}${d.simulated ? " (SIMULAÇÃO)" : ""}. Evidências mascaradas.`,
    M,
    w.y,
    { size: 8, color: C.muted, width: CW, lh: 11 },
  );
}

function footers(w: Writer) {
  const d = w.data;
  const n = w.pages.length;
  const left = d.simulated
    ? "SIMULAÇÃO — dados de exemplo, não é resultado de uma checagem real"
    : `${d.company} · ${d.target?.value ?? d.system} · confidencial · gerado em ${formatSP(d.generatedAt)}`;
  w.pages.forEach((pg, i) => {
    const p = pg.page;
    const dark = pg.cover;
    const top = H - 40;
    p.drawLine({ start: { x: M, y: H - top }, end: { x: W - M, y: H - top }, thickness: 0.6, color: dark ? C.coverLine : C.line });
    const txt = san1(left.length > 110 ? `${left.slice(0, 109)}…` : left);
    p.drawText(txt, { x: M, y: H - top - 14, size: 7.8, font: d.simulated ? w.f.bold : w.f.reg, color: dark ? (d.simulated ? C.coverGold : C.coverMuted) : d.simulated ? C.amber : C.muted });
    const num = `${i + 1} / ${n}`;
    p.drawText(num, { x: W - M - w.f.reg.widthOfTextAtSize(num, 7.8), y: H - top - 14, size: 7.8, font: w.f.reg, color: dark ? C.coverMuted : C.muted });
    // kicker das páginas de falhas: "TODAS AS FALHAS POR ESCRITO · 1–2 DE 35"
    if (pg.kicker && pg.kicker.codes.length) {
      const nums = pg.kicker.codes.map((c) => Number(c.replace(/\D/g, "")));
      const a = Math.min(...nums);
      const b = Math.max(...nums);
      const s = `${pg.kicker.prefix} · ${a === b ? a : `${a}–${b}`} de ${d.total}`.toUpperCase();
      w.page = p;
      w.spaced(s, M, TOP, w.f.bold, 8.5, C.cyan, 1);
    }
  });
}

/** Gera o PDF do relatório. Determinístico a partir de ReportData. */
export async function renderSecurityPdf(data: ReportData): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const f: Fonts = {
    reg: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    mono: await doc.embedFont(StandardFonts.Courier),
  };
  doc.setTitle(san(`Relatório de Segurança — Red Team + Blue Team · ${data.company} · ${data.target?.value ?? data.system}${data.simulated ? " (SIMULAÇÃO)" : ""}`));
  doc.setAuthor("AgentHub (Rex e Bia)");
  doc.setSubject(san(`Execução ${data.scanId}`));
  doc.setCreator("AgentHub");
  doc.setProducer("AgentHub / pdf-lib");
  doc.setKeywords(["seguranca", "red team", "blue team", data.simulated ? "simulacao" : "confidencial"]);
  doc.setCreationDate(data.generatedAt);
  doc.setModificationDate(data.generatedAt);
  const w = new Writer(doc, f, data);

  cover(w);
  identification(w);
  distribution(w);
  actionPlan(w);
  const by = (s: Severity) => data.findings.filter((x) => x.severity === s);
  findingsSection(w, "Falhas críticas — fichas detalhadas", by("CRITICAL"), true);
  findingsSection(w, "Falhas altas — fichas detalhadas", by("HIGH"), true);
  findingsSection(w, "Falhas médias", by("MEDIUM"), false, "Prazo-alvo: 30 dias. Reteste da Bia por nova checagem completa e conferência das configurações alteradas.");
  findingsSection(w, "Falhas baixas", by("LOW"), false, "Prazo-alvo: 30 dias. Higiene e redução de exposição.");
  findingsSection(w, "Informativas", by("INFO"), false, "Sem prazo obrigatório: registradas para transparência e redução de exposição.");
  if (!data.findings.length) {
    w.newPage();
    w.kicker("Todas as falhas por escrito");
    w.y += 16;
    w.h1("Nenhuma falha aberta");
    w.y += w.text("Esta checagem não deixou nenhuma vulnerabilidade aberta dentro do escopo testado. Veja as limitações no apêndice.", M, w.y, { size: 10.5, color: C.body, width: CW, lh: 15 }) + 10;
  }
  conclusion(w);
  appendix(w);
  footers(w);
  return doc.save();
}
