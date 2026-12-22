import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { prisma } from "@/persistence/db";
import { GitHubClient, GitHubError } from "@/code/github";

export const dynamic = "force-dynamic";

/** Repositórios que o GITHUB_TOKEN enxerga, para escolher na tela Repositórios. O token nunca sai do servidor. */
export async function GET() {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const gh = GitHubClient.fromEnv();
  if (!gh) return NextResponse.json({ configured: false, repos: [] });
  try {
    const [repos, connected] = await Promise.all([
      gh.listRepos(),
      prisma.repository.findMany({ where: { kind: "GITHUB" }, select: { owner: true, repo: true } }),
    ]);
    const taken = new Set(connected.map((c) => `${c.owner}/${c.repo}`.toLowerCase()));
    return NextResponse.json({
      configured: true,
      repos: repos.map((r) => ({ ...r, connected: taken.has(r.fullName.toLowerCase()) })),
    });
  } catch (e) {
    // GitHubError já vem sem o token (redact); qualquer outro erro vira mensagem genérica.
    const message = e instanceof GitHubError ? e.message : "Não foi possível listar os repositórios do GitHub.";
    return NextResponse.json({ configured: true, repos: [], error: message }, { status: 502 });
  }
}
