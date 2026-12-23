// Validação de entrada (API) do cadastro de alvos. A normalização de verdade
// (DNS/IP/URL, escopo, limites) fica em target.ts / targets.ts.
import { z } from "zod";

const str = (max: number) => z.string().trim().max(max);
const nullableNum = z.union([z.number(), z.string().trim().regex(/^\d+(\.\d+)?$/).transform(Number), z.literal("").transform(() => null), z.null()]).optional();

export const authorizationSchema = z.object({
  authorizedBy: str(160).min(3, "Informe quem autorizou."),
  authorizedAt: str(40).min(8, "Informe a data da autorização."),
  expiresAt: str(40).min(8, "Informe a validade da autorização."),
  note: str(1000).nullish(),
});

export const targetFields = {
  companyName: str(120).nullish(),
  kind: z.enum(["FQDN", "IP", "URL"]),
  value: str(500).min(1, "Informe o alvo."),
  protocol: z.enum(["https", "http"]).nullish(),
  port: nullableNum,
  basePath: str(300).nullish(),
  environment: z.enum(["PRODUCTION", "STAGING", "DEVELOPMENT", "INTERNAL"]),
  owner: str(160).nullish(),
  label: str(80).nullish(),
  allowedTests: z.array(z.enum(["passive", "dast_safe", "authenticated", "ports"])).max(4).optional(),
  includePaths: z.union([str(4000), z.array(str(300)).max(30)]).nullish(),
  excludePaths: z.union([str(4000), z.array(str(300)).max(30)]).nullish(),
  allowSubdomains: z.boolean().optional(),
  allowedPorts: z.union([str(400), z.array(z.number().int()).max(20)]).nullish(),
  maxRps: nullableNum,
  maxConcurrency: nullableNum,
  windowStart: str(5).nullish(),
  windowEnd: str(5).nullish(),
  maxDurationMin: nullableNum,
  credentialRef: str(80).nullish(),
};

export const createTargetSchema = z.object({
  repositoryId: z.string().min(1, "Escolha o projeto/sistema."),
  ...targetFields,
  authorization: authorizationSchema.nullish(),
  confirmInternal: z.boolean().optional(),
});

export const updateTargetSchema = z
  .object({ ...targetFields, enabled: z.boolean().optional() })
  .partial();
