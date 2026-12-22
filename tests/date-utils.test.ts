import { describe, expect, it } from "vitest";
import {
  addDays,
  addMonths,
  formatBR,
  isOutOfRange,
  maskBR,
  monthGrid,
  parseBR,
  parseISO,
  todayISO,
} from "@/components/form/date-utils";

describe("datas do DatePicker", () => {
  it("formata e interpreta dd/mm/aaaa", () => {
    expect(formatBR("2026-12-25")).toBe("25/12/2026");
    expect(parseBR("25/12/2026")).toBe("2026-12-25");
    expect(parseBR("5/1/2027")).toBe("2027-01-05");
    expect(formatBR(null)).toBe("");
  });

  it("rejeita datas inexistentes", () => {
    expect(parseBR("31/02/2026")).toBeNull();
    expect(parseBR("29/02/2027")).toBeNull();
    expect(parseBR("29/02/2028")).toBe("2028-02-29");
    expect(parseISO("2026-13-01")).toBeNull();
    expect(parseBR("abc")).toBeNull();
  });

  it("aplica a máscara enquanto digita", () => {
    expect(maskBR("2")).toBe("2");
    expect(maskBR("251")).toBe("25/1");
    expect(maskBR("25122026")).toBe("25/12/2026");
    expect(maskBR("25/12/20269999")).toBe("25/12/2026");
  });

  it("grade do mês tem 6 semanas começando no domingo, com dias de fora marcados", () => {
    const g = monthGrid(2026, 11); // dezembro/2026 começa numa terça
    expect(g).toHaveLength(42);
    expect(g[0].iso).toBe("2026-11-29");
    expect(g[0].inMonth).toBe(false);
    expect(g[2]).toMatchObject({ iso: "2026-12-01", day: 1, inMonth: true });
    expect(g.filter((c) => c.inMonth)).toHaveLength(31);
  });

  it("navega meses e dias atravessando o ano", () => {
    expect(addMonths(2026, 11, 1)).toEqual({ year: 2027, month0: 0 });
    expect(addMonths(2026, 0, -1)).toEqual({ year: 2025, month0: 11 });
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("respeita data mínima e máxima", () => {
    expect(isOutOfRange("2026-12-21", "2026-12-22")).toBe(true);
    expect(isOutOfRange("2026-12-22", "2026-12-22")).toBe(false);
    expect(isOutOfRange("2027-01-02", null, "2027-01-01")).toBe(true);
  });

  it("calcula hoje no fuso informado", () => {
    const instant = new Date("2026-12-23T01:30:00Z"); // 22h30 do dia 22 em São Paulo
    expect(todayISO("America/Sao_Paulo", instant)).toBe("2026-12-22");
    expect(todayISO("UTC", instant)).toBe("2026-12-23");
  });
});
