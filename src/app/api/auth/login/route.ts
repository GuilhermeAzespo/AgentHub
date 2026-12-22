import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/persistence/db";
import { hashPassword, verifyPassword } from "@/auth/password";
import { attemptKeys, lockedUntil, minutesUntil, WINDOW_MS } from "@/auth/rate-limit";
import { clientIp, createSession, isHttps, SESSION_COOKIE } from "@/auth/session";
import { safeNextPath } from "@/auth/redirect";

export const dynamic = "force-dynamic";

const schema = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(1).max(500),
  remember: z.boolean().default(false),
  next: z.string().max(500).optional(),
});

// Mensagem única: não revela se o e-mail existe.
const INVALID = "E-mail ou senha incorretos.";

// Hash "de fachada" para gastar o mesmo tempo quando o e-mail não existe.
let dummyHash: Promise<string> | null = null;

export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Informe um e-mail válido e a senha." }, { status: 400 });
  const { email, password, remember } = parsed.data;

  const ip = clientIp(req);
  const keys = attemptKeys(email, ip);
  const now = new Date();

  const failures = await prisma.loginAttempt.findMany({
    where: { key: { in: keys }, success: false, createdAt: { gte: new Date(now.getTime() - WINDOW_MS) } },
    select: { key: true, createdAt: true },
  });
  const lock = keys
    .map((k) => lockedUntil(failures.filter((f) => f.key === k).map((f) => f.createdAt), now))
    .filter((d): d is Date => d !== null)
    .sort((a, b) => b.getTime() - a.getTime())[0];
  if (lock) {
    const minutes = minutesUntil(lock, now);
    return NextResponse.json(
      { error: `Muitas tentativas de login. Aguarde ${minutes} minuto${minutes > 1 ? "s" : ""} e tente novamente.` },
      { status: 429, headers: { "Retry-After": String(Math.ceil((lock.getTime() - now.getTime()) / 1000)) } },
    );
  }

  const user = await prisma.user.findUnique({ where: { email } });
  let ok = false;
  if (user && user.isActive) {
    ok = await verifyPassword(password, user.passwordHash);
  } else {
    dummyHash ??= hashPassword("agenthub-dummy-password-0");
    await verifyPassword(password, await dummyHash);
  }

  await prisma.loginAttempt.createMany({ data: keys.map((key) => ({ key, success: ok })) });
  // Limpeza oportunista de tentativas antigas (> 1 dia).
  void prisma.loginAttempt.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 86_400_000) } } }).catch(() => undefined);

  if (!ok || !user) return NextResponse.json({ error: INVALID }, { status: 401 });

  await prisma.loginAttempt.deleteMany({ where: { key: keys[0], success: false } });
  const { token, expiresAt } = await createSession(user.id, { remember, userAgent: req.headers.get("user-agent"), ip });
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: now } });

  const res = NextResponse.json({ ok: true, redirect: safeNextPath(parsed.data.next) });
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps(req),
    path: "/",
    // Sem "lembrar de mim": cookie de sessão do navegador (some ao fechar); o banco expira em 12h.
    ...(remember ? { expires: expiresAt } : {}),
  });
  return res;
}
