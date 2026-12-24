import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildCanonicalJsonl,
  exportArchive,
  resolveSlzBin,
  sha256Hex,
  verifyArchive,
  type ArchiveRows,
  type SlzRunner,
} from './archive.js';

const FIXTURE: ArchiveRows = {
  security_signals: [
    {
      id: 2,
      github_issue_id: '202',
      repo_full_name: 'org/pda-vault',
      title: 'Bump não validado',
      html_url: 'https://github.com/org/pda-vault/issues/2',
      category: 'PDA_VALIDATION',
      matched_signals: ['seeds_or_bump'],
      raw_snippet: 'seeds = [b"vault"], bump',
      issue_created_at: new Date('2026-12-02T10:00:00Z'),
      collected_at: new Date('2026-12-02T11:00:00Z'),
      is_true_positive: true,
      reproduction_test_path: null,
      ast_tags: ['AST_PDA_SEEDS', 'AST_PDA_BUMP'],
    },
    {
      id: 1,
      github_issue_id: '101',
      repo_full_name: 'org/anchor-escrow',
      title: 'Signer ausente',
      html_url: 'https://github.com/org/anchor-escrow/issues/1',
      category: 'SMART_CONTRACT_AUDIT',
      matched_signals: ['signer'],
      raw_snippet: 'pub authority: AccountInfo',
      issue_created_at: new Date('2026-12-01T10:00:00Z'),
      collected_at: new Date('2026-12-01T11:00:00Z'),
      is_true_positive: null,
      reproduction_test_path: null,
      ast_tags: ['AST_SIGNER_OR_CPI'],
    },
  ],
  verified_fixes: [
    {
      id: 1,
      category: 'PDA_VALIDATION',
      ast_tags: ['AST_PDA_BUMP'],
      fix_pattern_summary: 'Validar bump canônico',
      fix_code_snippet: 'bump = ctx.bumps.vault',
      verified_in_repo: 'org/pda-vault',
      test_verification_output: 'test result: ok. 3 passed',
      created_at: new Date('2026-12-03T10:00:00Z'),
    },
  ],
};

function fixturePool(rows: ArchiveRows = FIXTURE) {
  return {
    query: async (sql: string) => ({
      rows: sql.includes('security_signals')
        ? rows.security_signals
        : rows.verified_fixes,
    }),
  };
}

// Runner falso fiel à interface do CLI slz (chave=valor), para testar a
// lógica TS sem depender do binário Rust no CI de Node. A integração com
// o binário real roda no teste abaixo quando ele está compilado.
function fakeSlzRunner(): SlzRunner {
  return async (_bin, args) => {
    const [cmd, input, output] = args;
    if (cmd === 'compress') {
      const data = await fs.readFile(input);
      const prevIdx = args.indexOf('--prev');
      const prev = prevIdx === -1 ? '0'.repeat(64) : args[prevIdx + 1];
      const contentHash = sha256Hex(data);
      const snapshotHash = sha256Hex(contentHash + prev);
      const envelope = JSON.stringify({
        prev,
        contentHash,
        snapshotHash,
        data: data.toString('base64'),
      });
      await fs.writeFile(output, envelope);
      return [
        `original_bytes=${data.length}`,
        `content_hash=${contentHash}`,
        `prev_snapshot_hash=${prev}`,
        `snapshot_hash=${snapshotHash}`,
      ].join('\n');
    }
    const envelope = JSON.parse(await fs.readFile(input, 'utf8'));
    if (cmd === 'decompress') {
      await fs.writeFile(output, Buffer.from(envelope.data, 'base64'));
      return 'restaurado_bytes=0';
    }
    if (cmd === 'verify') {
      const data = Buffer.from(envelope.data, 'base64');
      assert.equal(sha256Hex(data), envelope.contentHash);
      return [
        'verificacao=OK',
        `content_hash=${envelope.contentHash}`,
        `prev_snapshot_hash=${envelope.prev}`,
        `snapshot_hash=${envelope.snapshotHash}`,
      ].join('\n');
    }
    throw new Error(`comando inesperado: ${cmd}`);
  };
}

describe('SignalLedger — archive .slz (fase 2)', () => {
  it('JSONL canônico é determinístico: ordem de linhas/chaves não muda os bytes', () => {
    const a = buildCanonicalJsonl(FIXTURE);
    const shuffled: ArchiveRows = {
      security_signals: [...FIXTURE.security_signals].reverse().map((row) =>
        Object.fromEntries(Object.entries(row).reverse()),
      ),
      verified_fixes: FIXTURE.verified_fixes,
    };
    assert.equal(buildCanonicalJsonl(shuffled), a);
    const lines = a.trim().split('\n');
    assert.equal(lines.length, 3);
    assert.equal(JSON.parse(lines[0]).row.id, 1); // ordenado por id
    assert.equal(JSON.parse(lines[2]).table, 'verified_fixes');
  });

  it('export grava .slz + manifesto com contagens e hashes; verify confere', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'archive-test-'));
    const out = path.join(dir, 'snapshot.slz');
    const prev = 'a'.repeat(64);
    const manifest = await exportArchive(
      fixturePool(),
      { outPath: out, prevSnapshotHash: prev },
      fakeSlzRunner(),
    );
    assert.deepEqual(manifest.counts, { security_signals: 2, verified_fixes: 1 });
    assert.equal(manifest.prev_snapshot_hash, prev);
    assert.equal(manifest.content_hash, sha256Hex(buildCanonicalJsonl(FIXTURE)));

    const report = await verifyArchive(
      { slzPath: out, expectedPrevSnapshotHash: prev },
      fakeSlzRunner(),
    );
    assert.deepEqual(report.counts, { security_signals: 2, verified_fixes: 1 });
    assert.equal(report.manifestChecked, true);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('verify rejeita cadeia quebrada e manifesto adulterado', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'archive-test-'));
    const out = path.join(dir, 'snapshot.slz');
    await exportArchive(fixturePool(), { outPath: out }, fakeSlzRunner());
    await assert.rejects(
      verifyArchive(
        { slzPath: out, expectedPrevSnapshotHash: 'b'.repeat(64) },
        fakeSlzRunner(),
      ),
      /cadeia quebrada/,
    );
    const manifestPath = `${out}.manifest.json`;
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    manifest.counts.security_signals = 99;
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    await assert.rejects(
      verifyArchive({ slzPath: out }, fakeSlzRunner()),
      /contagem de security_signals/,
    );
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('integração real com o binário Rust slz (pula se não compilado)', async (t) => {
    const bin = resolveSlzBin();
    if (!existsSync(bin)) {
      t.skip(`binário slz ausente em ${bin} — compile com cargo build --release --manifest-path crates/slz/Cargo.toml`);
      return;
    }
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'archive-real-'));
    const out = path.join(dir, 'snapshot.slz');
    const manifest = await exportArchive(fixturePool(), { outPath: out, slzBin: bin });
    assert.deepEqual(manifest.counts, { security_signals: 2, verified_fixes: 1 });
    assert.ok(manifest.slz_bytes > 0);
    const report = await verifyArchive({ slzPath: out, slzBin: bin });
    assert.equal(report.metadata.snapshot_hash, manifest.snapshot_hash);
    // Corrupção de 1 byte no payload tem que virar erro, nunca dado errado.
    const bytes = await fs.readFile(out);
    bytes[bytes.length - 40] ^= 0xff;
    await fs.writeFile(out, bytes);
    await assert.rejects(verifyArchive({ slzPath: out, slzBin: bin }));
    await fs.rm(dir, { recursive: true, force: true });
  });
});
