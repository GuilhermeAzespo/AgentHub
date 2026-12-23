// Barreira inicial (Edge): sem cookie de sessão, nada além do login e do health.
// A validação completa da sessão (banco) é feita em src/auth/guard.ts.
import { NextResponse, type NextRequest } from "next/server";

const SESSION_COOKIE = "ah_session";
// /api/preview: o preview roda num iframe isolado (origem opaca, sem cookies);
// o acesso é pela chave aleatória do workspace no caminho, não pela sessão.
// /mcp: servidor MCP; sem cookie, autenticado na rota por chave MCP (Authorization: Bearer).
const PUBLIC_PATHS = ["/login", "/api/health", "/api/auth/login", "/api/preview", "/mcp"];

export function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return NextResponse.next();
  if (req.cookies.get(SESSION_COOKIE)?.value) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
  }
  // Atrás de proxy (Easypanel) o nextUrl traz o host interno do container
  // (ex.: localhost:3000); usa o host público que o proxy repassa.
  const first = (v: string | null) => v?.split(",")[0]?.trim() || null;
  const host = first(req.headers.get("x-forwarded-host")) ?? first(req.headers.get("host")) ?? req.nextUrl.host;
  const proto = first(req.headers.get("x-forwarded-proto")) ?? req.nextUrl.protocol.replace(":", "");
  const target = new URL(pathname === "/" ? "/login" : `/login?next=${encodeURIComponent(pathname + search)}`, `${proto}://${host}`);
  return NextResponse.redirect(target);
}

export const config = {
  // Ignora arquivos estáticos e imagens da marca.
  matcher: ["/((?!_next/static|_next/image|brand/|favicon.ico|apple-icon.png|icon.png|robots.txt).*)"],
};
