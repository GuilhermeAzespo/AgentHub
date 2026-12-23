import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import https from 'https';
import fs from 'fs';
import path from 'path';
import { createHttpsAgent } from '../../src/security/net';

describe('createHttpsAgent', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('deve habilitar a verificação de certificado por padrão', () => {
    const agent = createHttpsAgent();
    // @ts-ignore acesso interno para teste
    expect(agent.options.rejectUnauthorized).toBe(true);
  });

  it('deve usar a CA padrão quando TLS_CA_CERT_PATH não está definido', () => {
    delete process.env.TLS_CA_CERT_PATH;
    const agent = createHttpsAgent();
    // @ts-ignore acesso interno para teste
    expect(agent.options.ca).toBeUndefined();
  });

  it('deve carregar a CA personalizada quando TLS_CA_CERT_PATH está definido', () => {
    const fakeCaPath = '/tmp/fake-ca.pem';
    const fakeCaContent = Buffer.from('FAKE_CA_CONTENT');

    process.env.TLS_CA_CERT_PATH = fakeCaPath;

    vi.spyOn(fs, 'readFileSync').mockImplementation((p: any) => {
      // Garantir que o caminho resolvido seja o esperado
      expect(p).toBe(path.resolve(process.cwd(), fakeCaPath));
      return fakeCaContent;
    });

    const agent = createHttpsAgent();

    // @ts-ignore acesso interno para teste
    expect(agent.options.ca).toBe(fakeCaContent);
    // @ts-ignore acesso interno para teste
    expect(agent.options.rejectUnauthorized).toBe(true);
  });

  it('deve registrar erro e continuar quando a CA personalizada não pode ser lida', () => {
    const fakeCaPath = '/tmp/inexistente-ca.pem';
    process.env.TLS_CA_CERT_PATH = fakeCaPath;

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    vi.spyOn(fs, 'readFileSync').mockImplementation(() => {
      throw new Error('File not found');
    });

    const agent = createHttpsAgent();

    // @ts-ignore acesso interno para teste
    expect(agent.options.ca).toBeUndefined();
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      `Failed to load custom TLS CA from ${fakeCaPath}:`,
      expect.any(Error)
    );
  });
});
