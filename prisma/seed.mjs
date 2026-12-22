// Seed idempotente: cria ou atualiza departamentos, ferramentas, agentes,
// permissões e memórias iniciais. Rodar várias vezes não duplica dados
// (tudo é upsert por slug/chave). JavaScript puro para rodar na imagem de
// produção sem TypeScript.
import { PrismaClient } from "@prisma/client";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { hashPassword, passwordPolicyError } from "./password.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(await readFile(path.join(here, "seed-data.json"), "utf8"));
const prisma = new PrismaClient();

async function main() {
  const deptIds = {};
  for (const d of data.departments) {
    const row = await prisma.department.upsert({
      where: { slug: d.slug },
      update: { name: d.name, description: d.description, color: d.color, order: d.order },
      create: d,
    });
    deptIds[d.slug] = row.id;
  }

  const toolIds = {};
  for (const t of data.tools) {
    const row = await prisma.tool.upsert({
      where: { slug: t.slug },
      update: { name: t.name, description: t.description, category: t.category, sensitive: t.sensitive },
      create: { ...t, isMock: true },
    });
    toolIds[t.slug] = row.id;
  }

  // 1ª passada: agentes sem hierarquia; 2ª: reportsTo (precisa dos ids).
  const agentIds = {};
  for (const a of data.agents) {
    const fields = {
      name: a.name,
      role: a.role,
      specialty: a.specialty,
      description: a.description,
      responsibilities: a.responsibilities,
      autonomy: a.autonomy,
      isOrchestrator: a.isOrchestrator,
      isReviewer: a.isReviewer,
      avatarColor: a.avatarColor,
      order: a.order,
      departmentId: deptIds[a.department],
    };
    const row = await prisma.agent.upsert({
      where: { slug: a.slug },
      update: fields,
      create: { slug: a.slug, ...fields },
    });
    agentIds[a.slug] = row.id;
  }
  for (const a of data.agents) {
    await prisma.agent.update({
      where: { id: agentIds[a.slug] },
      data: { reportsToId: a.reportsTo ? agentIds[a.reportsTo] : null },
    });
    for (const toolSlug of a.tools) {
      await prisma.agentToolPermission.upsert({
        where: { agentId_toolId: { agentId: agentIds[a.slug], toolId: toolIds[toolSlug] } },
        update: {},
        create: { agentId: agentIds[a.slug], toolId: toolIds[toolSlug] },
      });
    }
  }

  for (const m of data.memories) {
    const existing = await prisma.memory.findFirst({ where: { scope: "CORPORATE", key: m.key } });
    if (existing) {
      await prisma.memory.update({ where: { id: existing.id }, data: { content: m.content, tags: m.tags } });
    } else {
      await prisma.memory.create({ data: { scope: "CORPORATE", ...m } });
    }
  }

  console.log(
    `[seed] ok: ${data.departments.length} departamentos, ${data.agents.length} agentes, ${data.tools.length} ferramentas.`,
  );

  await seedAdmin();
}

// Admin inicial vindo do ambiente. Só cria se ainda não existir usuário com esse
// e-mail; nunca sobrescreve a senha de um usuário existente.
async function seedAdmin() {
  const email = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || "";
  const users = await prisma.user.count();

  if (!email || !password) {
    if (users === 0) {
      console.warn("[seed] ATENÇÃO: nenhum usuário cadastrado. Defina ADMIN_EMAIL e ADMIN_PASSWORD e rode o seed para conseguir entrar.");
    } else {
      console.log("[seed] admin: ADMIN_EMAIL/ADMIN_PASSWORD não definidos; usuários existentes mantidos.");
    }
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.error("[seed] admin: ADMIN_EMAIL inválido; usuário não criado.");
    return;
  }
  const policy = passwordPolicyError(password);
  if (policy) {
    console.error(`[seed] admin: ADMIN_PASSWORD fraca (${policy}); usuário não criado.`);
    return;
  }
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.log(`[seed] admin: usuário ${email} já existe; senha mantida.`);
    return;
  }
  await prisma.user.create({
    data: { email, name: process.env.ADMIN_NAME || "Administrador", passwordHash: await hashPassword(password), role: "ADMIN" },
  });
  console.log(`[seed] admin: usuário ${email} criado. Depois do primeiro acesso, remova ADMIN_PASSWORD do ambiente.`);
}

main()
  .catch((err) => {
    console.error("[seed] falhou:", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
