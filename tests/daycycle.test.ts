import { describe, expect, it } from "vitest";
import { formatHHMM, lightAt, MAX_GRADE, mixHex, parseHora, phaseAt } from "@/office/daycycle";
import { assignRooms } from "@/office/geometry";
import { bubbleSize, deskRects, layoutLabels, overlapArea, plaqueSize, showsBubble, spriteRect } from "@/office/labels";
import seed from "../prisma/seed-data.json";

const hm = (h: number, m = 0) => h * 60 + m;
const channel = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
const dist = (a: string, b: string) => Math.max(...[0, 1, 2].map((i) => Math.abs(channel(a, i) - channel(b, i))));

describe("ciclo do dia: fases", () => {
  it("fases nos horários de referência", () => {
    expect(phaseAt(hm(5, 29))).toBe("night");
    expect(phaseAt(hm(5, 30))).toBe("dawn");
    expect(phaseAt(hm(8))).toBe("morning");
    expect(phaseAt(hm(15, 30))).toBe("afternoon");
    expect(phaseAt(hm(18, 15))).toBe("dusk");
    expect(phaseAt(hm(19))).toBe("night");
    expect(phaseAt(hm(23, 59))).toBe("night");
    expect(phaseAt(hm(2))).toBe("night");
  });

  it("noite mantém o visual original: sem luz ambiente, estrelas, janelas e luminárias acesas", () => {
    const n = lightAt(hm(22));
    expect(n.tintA).toBe(0);
    expect(n.stars).toBe(1);
    expect(n.windows).toBe(1);
    expect(n.lamps).toBe(1);
    expect(n.sun).toBeNull();
    expect(n.moon).not.toBeNull();
  });

  it("dia: céu claro, luminárias apagadas, sem estrelas, sol alto ao meio-dia", () => {
    const d = lightAt(hm(12));
    expect(d.lamps).toBe(0);
    expect(d.stars).toBe(0);
    expect(d.windows).toBe(0);
    expect(d.sun).not.toBeNull();
    expect(d.sunAltitude).toBeGreaterThan(0.95);
    expect(channel(d.skyTop, 2)).toBeGreaterThan(150); // azul
  });

  it("tarde é mais quente que a manhã; sombras mais longas", () => {
    const m = lightAt(hm(9));
    const t = lightAt(hm(16, 30));
    expect(channel(t.tint, 0) - channel(t.tint, 2)).toBeGreaterThan(channel(m.tint, 0) - channel(m.tint, 2));
    expect(t.sunAltitude).toBeLessThan(lightAt(hm(12)).sunAltitude);
  });

  it("entardecer: luminárias acendendo, céu laranja no horizonte e violeta no topo", () => {
    const e = lightAt(hm(18, 15));
    expect(e.lamps).toBeGreaterThan(0.5);
    expect(channel(e.skyHorizon, 0)).toBeGreaterThan(200);
    expect(channel(e.skyTop, 2)).toBeGreaterThan(channel(e.skyTop, 1));
  });

  it("transição contínua: um minuto nunca muda muito as cores nem as intensidades", () => {
    for (let m = 0; m < 1440; m++) {
      const a = lightAt(m);
      const b = lightAt(m + 1);
      for (const k of ["skyTop", "skyMid", "skyHorizon", "tint", "cloudColor"] as const) expect(dist(a[k], b[k])).toBeLessThanOrEqual(8);
      for (const k of ["tintA", "stars", "windows", "lamps", "clouds", "daylight"] as const) expect(Math.abs(a[k] - b[k])).toBeLessThan(0.05);
    }
  });

  it("sol e lua em arco: o sol nasce a leste e se põe a oeste", () => {
    expect(lightAt(hm(6)).sun!).toBeLessThan(0.1);
    expect(lightAt(hm(18, 30)).sun!).toBeGreaterThan(0.9);
    expect(lightAt(hm(0)).moon).toBeCloseTo(0.5, 0);
  });

  it("?hora= aceita HH:MM e rejeita lixo", () => {
    expect(parseHora("08:00")).toBe(480);
    expect(parseHora("18:15")).toBe(1095);
    expect(parseHora("7")).toBe(420);
    expect(parseHora("22h30")).toBe(1350);
    expect(parseHora("24:00")).toBeNull();
    expect(parseHora("12:60")).toBeNull();
    expect(parseHora("abc")).toBeNull();
    expect(parseHora(null)).toBeNull();
    expect(formatHHMM(hm(9, 5))).toBe("09:05");
    expect(mixHex("#000000", "#ffffff", 0.5)).toBe("#808080");
  });
});

describe("iluminação sem névoa", () => {
  it(`o ajuste de cor global nunca passa de ${MAX_GRADE * 100}% (o dia não lava a cena)`, () => {
    for (let m = 0; m < 1440; m += 5) expect(lightAt(m).tintA).toBeLessThanOrEqual(MAX_GRADE + 1e-9);
  });
});

describe("balões só quando há algo relevante", () => {
  it("ocioso/aguardando não mostra balão; trabalho, alerta e conclusão mostram", () => {
    for (const v of ["idle", "queued", "waiting_review", "offline"] as const) expect(showsBubble(v)).toBe(false);
    for (const v of ["working", "reviewing", "awaiting_approval", "error", "done"] as const) expect(showsBubble(v)).toBe(true);
  });
});

describe("etiquetas sem sobreposição", () => {
  const agents = seed.agents.map((a) => ({ id: a.slug, name: a.name, isOrchestrator: a.isOrchestrator, departmentSlug: a.department }));
  const { rooms } = assignRooms(agents);
  const nameOf = (id: string) => agents.find((a) => a.id === id)!.name;

  const check = (scale: number, withBubble: (id: string) => { progress: boolean; link: boolean } | null) => {
    const placed = layoutLabels(
      rooms.map((room) => {
        const b = withBubble(room.agentId);
        return { room, plaque: plaqueSize(scale, nameOf(room.agentId)), bubble: b ? bubbleSize(scale, b.progress, b.link) : null };
      }),
      scale,
    );
    const rects = [...placed.values()].flatMap((p) => (p.bubble ? [p.bubble, p.plaque] : [p.plaque]));
    const obstacles = rooms.flatMap((r) => [spriteRect(r, scale), ...deskRects(r, scale)]);
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) expect(overlapArea(rects[i], rects[j]), `etiquetas ${i} x ${j}`).toBe(0);
      for (const o of obstacles) expect(overlapArea(rects[i], o), `etiqueta ${i} x personagem/mesa`).toBe(0);
    }
    return placed;
  };

  for (const scale of [2, 3, 4]) {
    it(`escala ${scale}: equipe ociosa só tem as pílulas de nome`, () => {
      const placed = check(scale, () => null);
      expect([...placed.values()].every((p) => p.bubble === null)).toBe(true);
    });
    it(`escala ${scale}: missão ativa (trabalhando, revisando, aprovação, concluídos) sem sobreposição`, () => {
      const state: Record<string, { progress: boolean; link: boolean } | null> = {
        atlas: { progress: true, link: false },
        kai: { progress: true, link: false },
        vera: { progress: true, link: false },
        otto: { progress: true, link: true },
        leo: { progress: true, link: false },
        mia: { progress: true, link: false },
        sofia: null,
      };
      check(scale, (id) => state[id] ?? null);
    });
    it(`escala ${scale}: pior caso — todos com balão, barra e link`, () => {
      check(scale, () => ({ progress: true, link: true }));
    });
  }
});
