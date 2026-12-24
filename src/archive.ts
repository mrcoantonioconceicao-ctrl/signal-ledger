// Fase 2 do compressor: snapshot frio auditável do ledger.
//
// `archive:export` lê security_signals + verified_fixes em ordem
// determinística (id ASC), serializa em JSON Lines canônico (chaves
// ordenadas, um registro por linha) e comprime com o binário Rust da
// crate `slz` (formato .slz v1: zstd dentro, SHA-256 por bloco e do
// conteúdo, hash encadeado com o snapshot anterior). Antes de gravar,
// descomprime de volta e compara byte a byte com o JSONL gerado do
// banco — snapshot que não volta igual nunca chega ao disco.
//
// `archive:verify` confere hashes/cadeia via binário e, se houver
// manifesto ao lado do .slz, confere contagens por tabela e hashes.
//
// Nada muda no fluxo atual: sem chamar estes comandos, o comportamento
// do signal-ledger é idêntico ao de antes. O banco quente continua
// consultável por tag/categoria/veredito; o .slz é arquivo frio/prova.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool, type QueryablePool } from './repository.js';

export const ARCHIVE_TABLES = ['security_signals', 'verified_fixes'] as const;
export type ArchiveTable = (typeof ARCHIVE_TABLES)[number];

export interface ArchiveRows {
  security_signals: Record<string, unknown>[];
  verified_fixes: Record<string, unknown>[];
}

export interface SlzMetadata {
  versao?: string;
  algoritmo?: string;
  dicionario_id?: string;
  blocos?: string;
  original_bytes?: string;
  slz_bytes?: string;
  content_hash: string;
  prev_snapshot_hash: string;
  snapshot_hash: string;
  [key: string]: string | undefined;
}

export interface ArchiveManifest {
  format: 'signal-ledger-archive';
  format_version: 1;
  exported_at: string;
  counts: Record<ArchiveTable, number>;
  jsonl_bytes: number;
  slz_bytes: number;
  content_hash: string;
  prev_snapshot_hash: string;
  snapshot_hash: string;
}

export type SlzRunner = (bin: string, args: string[]) => Promise<string>;

const SIGNAL_COLUMNS = [
  'id', 'github_issue_id', 'repo_full_name', 'title', 'html_url', 'category',
  'matched_signals', 'raw_snippet', 'issue_created_at', 'collected_at',
  'is_true_positive', 'reproduction_test_path', 'ast_tags',
].join(', ');

const FIX_COLUMNS = [
  'id', 'category', 'ast_tags', 'fix_pattern_summary', 'fix_code_snippet',
  'verified_in_repo', 'test_verification_output', 'created_at',
].join(', ');

/** Valor canônico: chaves ordenadas, Date -> ISO, bigint -> string. */
export function canonicalValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonicalValue((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function rowId(row: Record<string, unknown>): number {
  const id = Number(row.id);
  return Number.isFinite(id) ? id : 0;
}

/**
 * JSONL canônico determinístico: mesma entrada (em qualquer ordem de
 * linhas/chaves) gera os mesmos bytes. Uma linha por registro:
 * {"row":{...},"table":"security_signals"}
 */
export function buildCanonicalJsonl(rows: ArchiveRows): string {
  const lines: string[] = [];
  for (const table of ARCHIVE_TABLES) {
    const sorted = [...rows[table]].sort((a, b) => rowId(a) - rowId(b));
    for (const row of sorted) {
      lines.push(JSON.stringify(canonicalValue({ table, row })));
    }
  }
  return lines.length === 0 ? '' : lines.join('\n') + '\n';
}

export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

export async function fetchArchiveRows(pool: QueryablePool): Promise<ArchiveRows> {
  const signals = await pool.query(
    `SELECT ${SIGNAL_COLUMNS} FROM security_signals ORDER BY id ASC`,
  );
  const fixes = await pool.query(
    `SELECT ${FIX_COLUMNS} FROM verified_fixes ORDER BY id ASC`,
  );
  return {
    security_signals: signals.rows as Record<string, unknown>[],
    verified_fixes: fixes.rows as Record<string, unknown>[],
  };
}

/** Binário slz: $SLZ_BIN, ou crates/slz/target/release/slz do repo, ou PATH. */
export function resolveSlzBin(explicit?: string): string {
  if (explicit) return explicit;
  if (process.env.SLZ_BIN) return process.env.SLZ_BIN;
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  return path.join(repoRoot, 'crates', 'slz', 'target', 'release', 'slz');
}

export const runSlz: SlzRunner = (bin, args) =>
  new Promise((resolve, reject) => {
    execFile(bin, args, { maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || '').trim() || err.message;
        reject(new Error(`slz ${args[0] ?? ''} falhou: ${detail}`));
        return;
      }
      resolve(String(stdout));
    });
  });

/** Saída do CLI slz é chave=valor por linha (sem regex, como o resto). */
export function parseSlzOutput(stdout: string): SlzMetadata {
  const meta: Record<string, string> = {};
  for (const line of stdout.split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) meta[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  for (const required of ['content_hash', 'prev_snapshot_hash', 'snapshot_hash']) {
    if (!meta[required]) throw new Error(`saída do slz sem ${required}: ${stdout}`);
  }
  return meta as SlzMetadata;
}

export interface ExportOptions {
  outPath: string;
  slzBin?: string;
  prevSnapshotHash?: string;
  level?: number;
}

export async function exportArchive(
  pool: QueryablePool,
  options: ExportOptions,
  runner: SlzRunner = runSlz,
): Promise<ArchiveManifest> {
  const bin = resolveSlzBin(options.slzBin);
  const rows = await fetchArchiveRows(pool);
  const jsonl = buildCanonicalJsonl(rows);
  const contentHash = sha256Hex(jsonl);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'signal-ledger-archive-'));
  try {
    const jsonlPath = path.join(tmpDir, 'ledger.jsonl');
    const restoredPath = path.join(tmpDir, 'restored.jsonl');
    await fs.writeFile(jsonlPath, jsonl, 'utf8');
    await fs.mkdir(path.dirname(path.resolve(options.outPath)), { recursive: true });

    const args = ['compress', jsonlPath, options.outPath];
    if (options.level !== undefined) args.push('--level', String(options.level));
    if (options.prevSnapshotHash) args.push('--prev', options.prevSnapshotHash);
    const meta = parseSlzOutput(await runner(bin, args));

    if (meta.content_hash !== contentHash) {
      await fs.rm(options.outPath, { force: true });
      throw new Error(
        `content_hash divergiu: banco=${contentHash} slz=${meta.content_hash}`,
      );
    }
    if (
      options.prevSnapshotHash &&
      meta.prev_snapshot_hash !== options.prevSnapshotHash.toLowerCase()
    ) {
      await fs.rm(options.outPath, { force: true });
      throw new Error('prev_snapshot_hash divergiu do hash anterior informado');
    }

    // Ida e volta explícita: descomprimir e comparar byte a byte.
    await runner(bin, ['decompress', options.outPath, restoredPath]);
    const restored = await fs.readFile(restoredPath, 'utf8');
    if (restored !== jsonl) {
      await fs.rm(options.outPath, { force: true });
      throw new Error('verificação de ida e volta falhou: JSONL restaurado divergiu');
    }

    const slzStat = await fs.stat(options.outPath);
    const manifest: ArchiveManifest = {
      format: 'signal-ledger-archive',
      format_version: 1,
      exported_at: new Date().toISOString(),
      counts: {
        security_signals: rows.security_signals.length,
        verified_fixes: rows.verified_fixes.length,
      },
      jsonl_bytes: Buffer.byteLength(jsonl, 'utf8'),
      slz_bytes: slzStat.size,
      content_hash: meta.content_hash,
      prev_snapshot_hash: meta.prev_snapshot_hash,
      snapshot_hash: meta.snapshot_hash,
    };
    await fs.writeFile(
      `${options.outPath}.manifest.json`,
      JSON.stringify(manifest, null, 2) + '\n',
      'utf8',
    );
    return manifest;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

export interface VerifyOptions {
  slzPath: string;
  slzBin?: string;
  manifestPath?: string;
  expectedPrevSnapshotHash?: string;
}

export interface VerifyReport {
  metadata: SlzMetadata;
  counts: Record<ArchiveTable, number>;
  manifestChecked: boolean;
}

export async function verifyArchive(
  options: VerifyOptions,
  runner: SlzRunner = runSlz,
): Promise<VerifyReport> {
  const bin = resolveSlzBin(options.slzBin);
  // verify do binário confere SHA-256 por bloco, do conteúdo e a cadeia
  // interna (snapshot_hash); corrupção vira erro, nunca dado errado.
  const meta = parseSlzOutput(await runner(bin, ['verify', options.slzPath]));

  if (
    options.expectedPrevSnapshotHash &&
    meta.prev_snapshot_hash !== options.expectedPrevSnapshotHash.toLowerCase()
  ) {
    throw new Error(
      `cadeia quebrada: prev_snapshot_hash=${meta.prev_snapshot_hash} esperado=${options.expectedPrevSnapshotHash}`,
    );
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'signal-ledger-verify-'));
  try {
    const restoredPath = path.join(tmpDir, 'restored.jsonl');
    await runner(bin, ['decompress', options.slzPath, restoredPath]);
    const jsonl = await fs.readFile(restoredPath, 'utf8');
    if (sha256Hex(jsonl) !== meta.content_hash) {
      throw new Error('content_hash não confere com o JSONL restaurado');
    }
    const counts: Record<ArchiveTable, number> = {
      security_signals: 0,
      verified_fixes: 0,
    };
    for (const line of jsonl.split('\n')) {
      if (!line.trim()) continue;
      const parsed = JSON.parse(line) as { table?: string };
      if (parsed.table === 'security_signals' || parsed.table === 'verified_fixes') {
        counts[parsed.table] += 1;
      } else {
        throw new Error(`linha do snapshot com tabela desconhecida: ${parsed.table}`);
      }
    }

    const manifestPath = options.manifestPath ?? `${options.slzPath}.manifest.json`;
    let manifestChecked = false;
    try {
      const manifest = JSON.parse(
        await fs.readFile(manifestPath, 'utf8'),
      ) as ArchiveManifest;
      manifestChecked = true;
      if (
        manifest.content_hash !== meta.content_hash ||
        manifest.snapshot_hash !== meta.snapshot_hash ||
        manifest.prev_snapshot_hash !== meta.prev_snapshot_hash
      ) {
        throw new Error('manifesto diverge dos hashes do .slz');
      }
      for (const table of ARCHIVE_TABLES) {
        if (manifest.counts[table] !== counts[table]) {
          throw new Error(
            `manifesto diverge na contagem de ${table}: manifesto=${manifest.counts[table]} snapshot=${counts[table]}`,
          );
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    return { metadata: meta, counts, manifestChecked };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx === -1 || idx + 1 >= args.length ? undefined : args[idx + 1];
}

async function main(): Promise<void> {
  const [subcommand, ...args] = process.argv.slice(2);
  if (subcommand === 'export') {
    const outPath = getArg(args, '--out');
    if (!outPath) {
      console.error(
        'Uso: npm run archive:export -- --out <snapshot.slz> [--prev <snapshot_hash anterior>] [--level N] [--slz-bin <caminho>]',
      );
      process.exitCode = 1;
      return;
    }
    const levelRaw = getArg(args, '--level');
    const pool = createPool();
    try {
      const manifest = await exportArchive(pool, {
        outPath,
        prevSnapshotHash: getArg(args, '--prev'),
        level: levelRaw === undefined ? undefined : Number(levelRaw),
        slzBin: getArg(args, '--slz-bin'),
      });
      console.log(JSON.stringify(manifest, null, 2));
    } finally {
      await pool.end();
    }
    return;
  }
  if (subcommand === 'verify') {
    const slzPath = args.find((a) => !a.startsWith('--'));
    if (!slzPath) {
      console.error(
        'Uso: npm run archive:verify -- <snapshot.slz> [--prev <snapshot_hash anterior>] [--manifest <caminho>] [--slz-bin <caminho>]',
      );
      process.exitCode = 1;
      return;
    }
    const report = await verifyArchive({
      slzPath,
      expectedPrevSnapshotHash: getArg(args, '--prev'),
      manifestPath: getArg(args, '--manifest'),
      slzBin: getArg(args, '--slz-bin'),
    });
    console.log('verificacao=OK');
    console.log(`security_signals=${report.counts.security_signals}`);
    console.log(`verified_fixes=${report.counts.verified_fixes}`);
    console.log(`content_hash=${report.metadata.content_hash}`);
    console.log(`prev_snapshot_hash=${report.metadata.prev_snapshot_hash}`);
    console.log(`snapshot_hash=${report.metadata.snapshot_hash}`);
    console.log(`manifesto_conferido=${report.manifestChecked ? 'sim' : 'nao (ausente)'}`);
    return;
  }
  console.error('Subcomando inválido. Use: export | verify');
  process.exitCode = 1;
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error('Erro em archive:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
