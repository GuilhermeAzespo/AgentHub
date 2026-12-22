import { NextResponse } from "next/server";
import { z } from "zod";
import { isResponse, requireApiUser } from "@/auth/guard";
import { prisma } from "@/persistence/db";
import { parseAllowedCommand } from "@/code/commands";
import { GitHubClient, validBranchName, validRepoName } from "@/code/github";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("GITHUB"),
    owner: z.string().trim().min(1).max(39),
    repo: z.string().trim().min(1).max(100),
    defaultBranch: z.string().trim().max(200).optional(),
    commands: z.array(z.string()).max(10).default([]),
  }),
  z.object({
    kind: z.literal("NEW_PROJECT"),
    name: z.string().trim().min(2, "Nome muito curto").max(80),
    description: z.string().trim().max(500).default(""),
    commands: z.array(z.string()).max(10).default([]),
  }),
]);

export async function POST(req: Request) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues.map((i) => i.message).join("; ") }, { status: 400 });
  const input = parsed.data;

  const commands = input.commands.map((c) => c.trim()).filter(Boolean);
  for (const c of commands) {
    const check = parseAllowedCommand(c);
    if (!check.ok) return NextResponse.json({ error: `Comando "${c}" recusado: ${check.reason}` }, { status: 400 });
  }

  if (input.kind === "NEW_PROJECT") {
    const repo = await prisma.repository.create({
      data: { kind: "NEW_PROJECT", name: input.name, description: input.description, commands, defaultBranch: "main" },
    });
    return NextResponse.json({ id: repo.id }, { status: 201 });
  }

  if (!validRepoName(input.owner, input.repo)) return NextResponse.json({ error: "owner/repo inválido" }, { status: 400 });
  if (input.defaultBranch && !validBranchName(input.defaultBranch)) return NextResponse.json({ error: "Nome de branch inválido" }, { status: 400 });

  let defaultBranch = input.defaultBranch || "main";
  let warning: string | null = null;
  const gh = GitHubClient.fromEnv();
  if (gh) {
    try {
      const info = await gh.getRepo(input.owner, input.repo);
      defaultBranch = input.defaultBranch || info.defaultBranch;
      if (!info.canPush) warning = "O token não tem permissão de escrita neste repositório: branch, commits e PR vão falhar.";
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 400 });
    }
  } else {
    warning = "GitHub não configurado (GITHUB_TOKEN): o repositório foi salvo, mas branch, commits e PR ficam indisponíveis até configurar o token.";
  }
  const exists = await prisma.repository.findFirst({ where: { owner: input.owner, repo: input.repo } });
  if (exists) return NextResponse.json({ error: "Este repositório já está conectado." }, { status: 409 });
  const repo = await prisma.repository.create({
    data: { kind: "GITHUB", name: `${input.owner}/${input.repo}`, owner: input.owner, repo: input.repo, defaultBranch, commands },
  });
  return NextResponse.json({ id: repo.id, warning }, { status: 201 });
}
