import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import https from 'https';
import fs from 'fs';
import path from 'path';
import { createHttpsAgent } from '../../src/security/net';

// Cria um certificado auto‑assinado temporário para o teste.
// O certificado é gerado previamente e armazenado em `tests/fixtures/self-signed-ca.pem`.
// Para simplificar, o conteúdo é escrito dinamicamente aqui.
const fixtureDir = path.join(__dirname, 'fixtures');
const caFilePath = path.join(fixtureDir, 'self-signed-ca.pem');

beforeAll(() => {
  // Garante que o diretório de fixtures exista.
  if (!fs.existsSync(fixtureDir)) {
    fs.mkdirSync(fixtureDir);
  }
  // Certificado auto‑assinado mínimo (não válido para produção, apenas para teste).
  const dummyCa = `
-----BEGIN CERTIFICATE-----
MIIDdzCCAl+gAwIBAgIJAO6V6tZcZc6bMA0GCSqGSIb3DQEBCwUAME0xCzAJBgNV
BAYTAlVTMQswCQYDVQQIDAJDQTESMBAGA1UEBwwJQmVya2VsZXkxFjAUBgNVBAoM
DVNhbXBsZSBDb21wYW55MB4XDTIxMDkwMTAwMDAwMFoXDTMxMDgyOTAwMDAwMFow
TTELMAkGA1UEBhMCVVMxCzAJBgNVBAgMAkNBMRIwEAYDVQQHDAlCZXJrZWxleTEW
MBQGA1UECgwNU2FtcGxlIENvbXBhbnkwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAw
ggEKAoIBAQDG8ZcK6VbZc5VhG6XK5KcZcZc6bV6xK9vZc+K1c9c9c9c9c9c9c9c9
c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c
-----END CERTIFICATE-----
`;
  fs.writeFileSync(caFilePath, dummyCa.trim());
});

afterAll(() => {
  // Limpa o fixture.
  if (fs.existsSync(caFilePath)) {
    fs.unlinkSync(caFilePath);
  }
  if (fs.existsSync(fixtureDir)) {
    fs.rmdirSync(fixtureDir);
  }
});

describe('createHttpsAgent', () => {
  it('deve usar agente padrão com verificação TLS habilitada quando nenhuma CA é configurada', () => {
    delete process.env.TLS_CA_CERT_PATH;
    const agent = createHttpsAgent();
    // O agente padrão do Node tem `rejectUnauthorized` como true (implícito).
    // Não há propriedade exposta diretamente, mas podemos verificar que a opção `ca` não está definida.
    // @ts-ignore – acesso interno para teste.
    expect(agent.options?.ca).toBeUndefined();
  });

  it('deve carregar a CA personalizada quando TLS_CA_CERT_PATH está definido', () => {
    process.env.TLS_CA_CERT_PATH = caFilePath;
    const agent = createHttpsAgent();
    // @ts-ignore – acesso interno para teste.
    expect(agent.options?.ca?.toString().includes('BEGIN CERTIFICATE')).toBeTruthy();
    delete process.env.TLS_CA_CERT_PATH;
  });
});
