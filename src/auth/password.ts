// Reexporta o hash de senha compartilhado com o seed (fonte única: prisma/password.mjs).
export { hashPassword, verifyPassword, passwordPolicyError } from "../../prisma/password.mjs";
