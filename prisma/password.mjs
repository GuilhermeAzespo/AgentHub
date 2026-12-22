// Hash de senha com scrypt (node:crypto), sem dependências externas.
// Arquivo único usado pelo seed (JS puro, roda na imagem) e pelo app (via src/auth/password.ts).
// Formato salvo: scrypt$N$r$p$saltBase64$hashBase64
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";

const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 64;

function scrypt(password, salt, keylen, opts) {
  return new Promise((resolve, reject) =>
    scryptCb(password, salt, keylen, { ...opts, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

/** Gera o hash de uma senha. */
export async function hashPassword(password) {
  if (typeof password !== "string" || password.length === 0) throw new Error("Senha vazia");
  const salt = randomBytes(16);
  const key = await scrypt(password.normalize("NFKC"), salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
}

/** Confere a senha contra o hash, em tempo constante. Hash malformado → false. */
export async function verifyPassword(password, stored) {
  try {
    const [alg, n, r, p, saltB64, hashB64] = String(stored).split("$");
    if (alg !== "scrypt") return false;
    const expected = Buffer.from(hashB64, "base64");
    const key = await scrypt(String(password).normalize("NFKC"), Buffer.from(saltB64, "base64"), expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
    });
    return key.length === expected.length && timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

/** Regras mínimas para a senha do admin inicial. Retorna mensagem de erro ou null. */
export function passwordPolicyError(password) {
  if (typeof password !== "string" || password.length < 10) return "a senha precisa ter pelo menos 10 caracteres";
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) return "a senha precisa ter letras e números";
  return null;
}
