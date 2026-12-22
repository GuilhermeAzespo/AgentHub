import { describe, expect, it } from "vitest";
import { hashPassword, passwordPolicyError, verifyPassword } from "@/auth/password";
import { attemptKeys, lockedUntil, MAX_FAILURES, WINDOW_MS } from "@/auth/rate-limit";
import { safeNextPath } from "@/auth/redirect";

describe("hash de senha (scrypt)", () => {
  it("gera hash com salt e confere a senha certa", async () => {
    const h1 = await hashPassword("Senha-forte-123");
    const h2 = await hashPassword("Senha-forte-123");
    expect(h1).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(h1).not.toBe(h2); // salt diferente
    expect(h1).not.toContain("Senha-forte-123");
    expect(await verifyPassword("Senha-forte-123", h1)).toBe(true);
    expect(await verifyPassword("senha-forte-123", h1)).toBe(false);
  });

  it("hash malformado nunca autentica", async () => {
    expect(await verifyPassword("x", "")).toBe(false);
    expect(await verifyPassword("x", "plain-text")).toBe(false);
    expect(await verifyPassword("x", "scrypt$1$1$1$$")).toBe(false);
  });

  it("política mínima para a senha do admin inicial", () => {
    expect(passwordPolicyError("curta1")).not.toBeNull();
    expect(passwordPolicyError("semnumeroaqui")).not.toBeNull();
    expect(passwordPolicyError("abcdefghij1")).toBeNull();
  });
});

describe("limite de tentativas de login", () => {
  const now = new Date("2026-12-22T12:00:00Z");
  const ago = (min: number) => new Date(now.getTime() - min * 60_000);

  it("libera abaixo do limite", () => {
    expect(lockedUntil([ago(1), ago(2), ago(3), ago(4)], now)).toBeNull();
  });

  it(`bloqueia com ${MAX_FAILURES} falhas na janela e informa até quando`, () => {
    const fails = [ago(1), ago(2), ago(3), ago(4), ago(5)];
    const until = lockedUntil(fails, now)!;
    expect(until).not.toBeNull();
    // A 5ª falha mais recente (há 5 min) sai da janela em 10 min.
    expect(until.getTime()).toBe(ago(5).getTime() + WINDOW_MS);
  });

  it("falhas antigas (fora da janela) não contam", () => {
    expect(lockedUntil([ago(1), ago(2), ago(20), ago(30), ago(40)], now)).toBeNull();
  });

  it("chaves por e-mail (normalizado) e por IP", () => {
    expect(attemptKeys("  Admin@Empresa.com ", "10.0.0.1")).toEqual(["email:admin@empresa.com", "ip:10.0.0.1"]);
    expect(attemptKeys("a@b.co", null)).toEqual(["email:a@b.co"]);
  });
});

describe("redirecionamento após login", () => {
  it("aceita só caminhos internos", () => {
    expect(safeNextPath("/missoes/123")).toBe("/missoes/123");
    expect(safeNextPath(undefined)).toBe("/escritorio");
    expect(safeNextPath("https://evil.com")).toBe("/escritorio");
    expect(safeNextPath("//evil.com")).toBe("/escritorio");
    expect(safeNextPath("/\\evil.com")).toBe("/escritorio");
    expect(safeNextPath("/login")).toBe("/escritorio");
  });
});
