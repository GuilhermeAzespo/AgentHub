// .zip e leitura de .tar.gz sem dependências externas (só zlib do Node).
import { deflateRawSync, gunzipSync } from "node:zlib";

// ---------------------------------------------------------------
// ZIP
// ---------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

export function createZip(files: { path: string; content: string | Uint8Array }[], when = new Date()): Buffer {
  const { time, date } = dosDateTime(when);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.path, "utf8");
    const raw = typeof f.content === "string" ? Buffer.from(f.content, "utf8") : Buffer.from(f.content);
    const deflated = deflateRawSync(raw);
    const useDeflate = deflated.length < raw.length;
    const data = useDeflate ? deflated : raw;
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // versão
    local.writeUInt16LE(0x0800, 6); // nomes em UTF-8
    local.writeUInt16LE(useDeflate ? 8 : 0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(useDeflate ? 8 : 0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // permissões de arquivo comum
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + data.length;
  }
  const centralSize = centrals.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

/** Leitura mínima de zip (usada nos testes para conferir o arquivo gerado). */
export function readZipNames(zip: Buffer): string[] {
  const names: string[] = [];
  const i = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (i < 0) return names;
  const count = zip.readUInt16LE(i + 10);
  let p = zip.readUInt32LE(i + 16);
  for (let n = 0; n < count; n++) {
    const nameLen = zip.readUInt16LE(p + 28);
    const extra = zip.readUInt16LE(p + 30);
    const comment = zip.readUInt16LE(p + 32);
    names.push(zip.subarray(p + 46, p + 46 + nameLen).toString("utf8"));
    p += 46 + nameLen + extra + comment;
  }
  return names;
}

// ---------------------------------------------------------------
// TAR.GZ (tarball do GitHub)
// ---------------------------------------------------------------

export interface TarEntry {
  path: string;
  content: Buffer;
}

/**
 * Extrai arquivos comuns de um .tar.gz. Ignora links (simbólicos e físicos),
 * dispositivos e pastas. stripComponents=1 remove a pasta raiz do GitHub.
 */
export function extractTarGz(gz: Buffer, opts: { stripComponents?: number; maxBytes?: number } = {}): TarEntry[] {
  const tar = gunzipSync(gz, { maxOutputLength: opts.maxBytes ?? 200 * 1024 * 1024 });
  const strip = opts.stripComponents ?? 1;
  const out: TarEntry[] = [];
  let p = 0;
  let longName: string | null = null;
  let paxPath: string | null = null;
  while (p + 512 <= tar.length) {
    const header = tar.subarray(p, p + 512);
    if (header.every((b) => b === 0)) break;
    const str = (a: number, b: number) => header.subarray(a, b).toString("utf8").replace(/\0.*$/s, "");
    const size = parseInt(str(124, 136).trim() || "0", 8) || 0;
    const type = String.fromCharCode(header[156] || 48);
    const prefix = str(345, 500);
    let name = (prefix ? `${prefix}/` : "") + str(0, 100);
    const body = tar.subarray(p + 512, p + 512 + size);
    p += 512 + Math.ceil(size / 512) * 512;

    if (type === "L") {
      longName = body.toString("utf8").replace(/\0.*$/s, "");
      continue;
    }
    if (type === "x" || type === "g") {
      const m = /\d+ path=([^\n]*)\n/.exec(body.toString("utf8"));
      if (type === "x" && m) paxPath = m[1];
      continue;
    }
    if (paxPath) name = paxPath;
    else if (longName) name = longName;
    paxPath = null;
    longName = null;
    if (type !== "0" && type !== "\0" && type !== "7") continue; // só arquivos comuns
    const parts = name.split("/").filter(Boolean).slice(strip);
    if (parts.length === 0) continue;
    out.push({ path: parts.join("/"), content: Buffer.from(body) });
  }
  return out;
}
