import https from 'https';
import fs from 'fs';
import path from 'path';

/**
 * Cria um agente HTTPS configurado para validar certificados TLS.
 *
 * Por padrão, a verificação de certificado está habilitada (comportamento padrão do Node).
 * Caso a variável de ambiente `TLS_CA_CERT_PATH` seja definida, o certificado da CA
 * será carregado a partir do caminho informado e usado para validar a cadeia de confiança.
 *
 * Essa abordagem evita a prática insegura de desabilitar a verificação (`rejectUnauthorized: false`)
 * e permite que a aplicação utilize uma CA personalizada quando necessário (por exemplo,
 * ambientes de teste com certificados auto‑assinados).
 */
export function createHttpsAgent(): https.Agent {
  // Se o caminho da CA for informado, tenta carregá‑la.
  const caPath = process.env.TLS_CA_CERT_PATH;

  if (caPath) {
    try {
      // Resolve caminho relativo ao diretório de trabalho atual.
      const resolvedPath = path.resolve(caPath);
      const caContent = fs.readFileSync(resolvedPath, 'utf8');

      // Cria agente com a CA customizada. O Node já valida o certificado por padrão.
      return new https.Agent({
        ca: caContent,
        // Não desabilitamos a verificação; `rejectUnauthorized` permanece true (padrão).
      });
    } catch (err) {
      // Em caso de falha ao ler o certificado, registra o erro e continua com o agente padrão.
      console.error(`Erro ao carregar CA TLS a partir de "${caPath}":`, err);
      // Fallback para agente padrão (verificação habilitada).
    }
  }

  // Agente padrão – validação TLS habilitada.
  return new https.Agent();
}

/**
 * Função utilitária para realizar requisições HTTPS usando o agente configurado.
 * Mantém a API anterior (caso existisse) mas garante que a verificação TLS nunca seja desativada.
 *
 * @param url URL completa da requisição.
 * @param options Opções adicionais do https.request.
 * @returns Promise que resolve com o corpo da resposta como string.
 */
export function httpsGet(url: string, options: https.RequestOptions = {}): Promise<string> {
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
