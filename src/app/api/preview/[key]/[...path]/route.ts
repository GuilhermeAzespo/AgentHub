import { NextResponse } from "next/server";
import { prisma } from "@/persistence/db";
import { checkPath } from "@/code/paths";
import { WorkspaceFS } from "@/code/workspace";

export const dynamic = "force-dynamic";

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  txt: "text/plain; charset=utf-8",
  md: "text/plain; charset=utf-8",
};

/**
 * Preview da entrega. Servido com CSP "sandbox" (origem opaca): o código gerado
 * pelos agentes roda sem acesso aos cookies, à API do AgentHub ou à rede externa.
 * O acesso é pela chave aleatória do workspace (o iframe não envia cookies).
 */
export async function GET(_req: Request, { params }: { params: Promise<{ key: string; path: string[] }> }) {
  const { key, path } = await params;
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) return notFound();
  const ws = await prisma.missionWorkspace.findUnique({ where: { previewKey: key }, select: { id: true, status: true } });
  if (!ws || ws.status === "REJECTED") return notFound();
  const rel = path.map((p) => decodeURIComponent(p)).join("/");
  if (!checkPath(rel).ok) return notFound();
  const ext = rel.includes(".") ? rel.slice(rel.lastIndexOf(".") + 1).toLowerCase() : "";
  const type = TYPES[ext];
  if (!type) return notFound();
  const content = await new WorkspaceFS(ws.id).readCurrent(rel).catch(() => null);
  if (content === null) return notFound();
  return new NextResponse(content, {
    headers: {
      "Content-Type": type,
      "Content-Security-Policy":
        "sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' data: blob:; connect-src 'none'; frame-ancestors 'self'; form-action 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
      // módulos ES pedidos de uma origem opaca precisam de CORS
      "Access-Control-Allow-Origin": "*",
    },
  });
}

function notFound() {
  return new NextResponse("Não encontrado", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
