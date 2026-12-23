// Bloco 4: simulação isolada (alvo real nunca é simulado; projeto de exemplo nunca
// testa alvo real), alvo atual com a mesma regra em todo lugar, nome do projeto a
// partir do host e o foco preso do diálogo.
import { describe, expect, it } from "vitest";
import { nextFocusIndex } from "@/components/dialog-focus";
import { dynamicMode, isReservedHost, pickCurrentTarget, projectNameForHost } from "@/security/target";

describe("simulação isolada", () => {
  it("só domínio reservado é alvo de exemplo", () => {
    for (const h of ["app.exemplo.test", "x.example", "a.invalid", "example.com"]) expect(isReservedHost(h), h).toBe(true);
    for (const h of ["financas.azespo.com.br", "exemplo.com.br", "test.com", "app.testes.io"]) expect(isReservedHost(h), h).toBe(false);
  });

  it("alvo de exemplo é sempre simulado, mesmo fora do modo simulação", () => {
    expect(dynamicMode({ simulate: false, host: "app.exemplo.test", targetIsDemo: true, repoIsDemo: true }).mode).toBe("simulate");
  });

  it("modo simulação nunca imita alvo real", () => {
    const r = dynamicMode({ simulate: true, host: "financas.azespo.com.br", targetIsDemo: false, repoIsDemo: false });
    expect(r.mode).toBe("blocked");
    expect(r.mode === "blocked" && r.reason).toMatch(/não é simulado nem testado/);
  });

  it("projeto de exemplo nunca testa alvo real; alvo 'de exemplo' com host real é bloqueado", () => {
    expect(dynamicMode({ simulate: false, host: "financas.azespo.com.br", targetIsDemo: false, repoIsDemo: true }).mode).toBe("blocked");
    expect(dynamicMode({ simulate: false, host: "financas.azespo.com.br", targetIsDemo: true, repoIsDemo: false }).mode).toBe("blocked");
  });

  it("alvo real fora da simulação: teste real", () => {
    expect(dynamicMode({ simulate: false, host: "financas.azespo.com.br", targetIsDemo: false, repoIsDemo: false }).mode).toBe("real");
  });
});

describe("projeto novo a partir do host", () => {
  it("financas.azespo.com.br → Finanças (Azespo)", () => {
    expect(projectNameForHost("financas.azespo.com.br")).toEqual({ project: "Finanças (Azespo)", company: "Azespo" });
  });
  it("sem subdomínio, www e TLD simples", () => {
    expect(projectNameForHost("azespo.com.br")).toEqual({ project: "Azespo", company: "Azespo" });
    expect(projectNameForHost("www.loja.io")).toEqual({ project: "Loja", company: "Loja" });
    expect(projectNameForHost("api.empresa.co.uk").project).toBe("Api (Empresa)");
    expect(projectNameForHost("8.8.8.8").project).toBe("Alvo 8.8.8.8");
  });
});

describe("alvo atual: a mesma regra no painel, no portão e nas agendas", () => {
  const day = 86_400_000;
  const t = (id: string, o: Record<string, unknown> = {}) => ({ id, enabled: true, archivedAt: null, createdAt: new Date(Date.now() - 10 * day), authorizedBy: "x", authorizedAt: new Date(Date.now() - day), authorizationExpiresAt: new Date(Date.now() + 30 * day), ...o });
  it("primeiro ativo e autorizado; sem autorização, o primeiro ativo (ou nenhum se exigir)", () => {
    const list = [t("velho-sem-aut", { authorizedBy: null, authorizedAt: null, authorizationExpiresAt: null, createdAt: new Date(Date.now() - 20 * day) }), t("autorizado"), t("arquivado", { archivedAt: new Date() })];
    expect(pickCurrentTarget(list)?.id).toBe("autorizado");
    const none = [list[0]];
    expect(pickCurrentTarget(none)?.id).toBe("velho-sem-aut");
    expect(pickCurrentTarget(none, { requireAuth: true })).toBeNull();
    expect(pickCurrentTarget([t("off", { enabled: false })])).toBeNull();
  });
});

describe("diálogo: foco preso", () => {
  it("Tab circula e Shift+Tab volta; foco fora entra pela ponta certa", () => {
    expect(nextFocusIndex(3, 0, false)).toBe(1);
    expect(nextFocusIndex(3, 2, false)).toBe(0);
    expect(nextFocusIndex(3, 0, true)).toBe(2);
    expect(nextFocusIndex(3, -1, false)).toBe(0);
    expect(nextFocusIndex(3, -1, true)).toBe(2);
    expect(nextFocusIndex(0, -1, false)).toBe(-1);
  });
});
