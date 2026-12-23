import https from 'https';
import fs from 'fs';
import path from 'path';

/**
 * Cria um agente HTTPS com verificação de certificado habilitada.
 *
 * Por padrão, o Node.js já verifica certificados TLS. Esta função garante que
 * `rejectUnauthorized` esteja sempre `true` e permite a injeção de um certificado
 * de autoridade (CA) customizado via variável de ambiente `TLS_CA_CERT_PATH`.
 *
 * @param caPath Opcional. Caminho absoluto para o arquivo PEM da CA. Se não
 *               informado, será lido a partir da variável de ambiente
 *               `TLS_CA_CERT_PATH`. Caso a variável não esteja definida, o
 *               agente usará as CAs padrão do sistema.
 * @returns Instância de `https.Agent` configurada.
 */
export function createHttpsAgent(caPath?: string): https.Agent {
  // Garantir que a verificação de certificado esteja sempre ativa.
  const rejectUnauthorized = true;

  // Determinar o caminho da CA, se houver.
  const resolvedCaPath = caPath ?? process.env.TLS_CA_CERT_PATH;

  // Carregar o conteúdo da CA, se o caminho for fornecido.
  let ca: Buffer | undefined;
  if (resolvedCaPath) {
    try {
      const absolutePath = path.isAbsolute(resolvedCaPath)
        ? resolvedCaPath
        : path.resolve(process.cwd(), resolvedCaPath);
      ca = fs.readFileSync(absolutePath);
    } catch (err) {
      // Falha ao ler a CA personalizada: registra o erro e continua usando as CAs padrão.
      console.error(`Failed to load custom TLS CA from ${resolvedCaPath}:`, err);
    }
  }

  return new https.Agent({
    rejectUnauthorized,
    ca,
  });
}

/**
 * Helper para realizar requisições GET via HTTPS usando o agente criado por
 * `createHttpsAgent`. Facilita a reutilização e centraliza a configuração de TLS.
 *
 * @param url URL completa da requisição.
 * @param options Opções adicionais de requisição HTTPS.
 * @returns Promise que resolve com o corpo da resposta como string.
 */
export function httpsGet(
  url: string,
  options: https.RequestOptions = {}
): Promise<string> {
  return new Promise((resolve, reject) => {
    const agent = createHttpsAgent();
    const requestOptions: https.RequestOptions = {
      ...options,
      agent,
    };

    const req = https.get(url, requestOptions, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => resolve(data));
    });

    req.on('error', reject);
  });
}
