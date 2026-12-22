import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { GitHubClient, GitHubError, validRepoName } from "@/code/github";

export const dynamic = "force-dynamic";

/** Branches de um repositório, para escolher a branch base. */
export async function GET(req: Request) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const url = new URL(req.url);
  const owner = url.searchParams.get("owner") ?? "";
  const repo = url.searchParams.get("repo") ?? "";
  if (!validRepoName(owner, repo)) return NextResponse.json({ error: "owner/repo inválido" }, { status: 400 });
  const gh = GitHubClient.fromEnv();
  if (!gh) return NextResponse.json({ branches: [] });
  try {
    return NextResponse.json({ branches: await gh.listBranches(owner, repo) });
  } catch (e) {
    const message = e instanceof GitHubError ? e.message : "Não foi possível listar as branches.";
    return NextResponse.json({ branches: [], error: message }, { status: 502 });
  }
}
