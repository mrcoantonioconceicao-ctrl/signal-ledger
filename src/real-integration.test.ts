import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, describe, it } from 'node:test';
import { createPool, findVerifiedFixes, analyzeRustFileWithLedger } from './repository.js';

// Integração real exige PostgreSQL e os repos locais do Marco. Sem isso,
// o teste é pulado com motivo explícito — nunca falha por ambiente ausente
// nem finge que rodou.
const hasDb = Boolean(process.env.DATABASE_URL);
const pool = hasDb ? createPool() : null;
const nexapayRustFile = '/home/felipe/nexapay/programs/nexa-pay/src/lib.rs';
const slippayRustFile = '/home/felipe/SlipPay_2.0/programs/solana_sandbox_counter/src/lib.rs';

after(async () => {
  await pool?.end();
});

const ready =
  pool !== null &&
  fs.existsSync('/home/felipe/nexapay/programs/nexa-pay/src/lib.rs') &&
  fs.existsSync('/home/felipe/SlipPay_2.0/programs/solana_sandbox_counter/src/lib.rs');

describe('SignalLedger - Integração Real (Arquivo Rust + PostgreSQL)', { skip: ready ? false : 'DATABASE_URL/repos locais ausentes' }, () => {
  it('analisa o contrato real do nexapay e recupera os verified_fixes persistidos no banco', async () => {
    const analysis = await analyzeRustFileWithLedger(pool!, nexapayRustFile, 5);

    assert.ok(analysis.findings.structuralTags.length > 0, 'Deve detectar tags AST reais no lib.rs do nexapay');
    assert.equal(typeof analysis.historical_matches_by_tag, 'object', 'Deve retornar histórico agrupado por tag AST');
    assert.ok(analysis.verified_fixes.length > 0, 'Deve retornar verified_fixes reais vinculados às tags AST');

    const dbFixes = await findVerifiedFixes(pool!, {
      astTags: analysis.findings.structuralTags,
      categories: [],
      limit: 10,
    });

    assert.ok(dbFixes.length >= 1, 'Deve encontrar verified_fixes reais no PostgreSQL pelas tags AST do nexapay');
  });

  it('analisa o programa real solana_sandbox_counter do SlipPay_2.0 contra o PostgreSQL', async () => {
    const analysis = await analyzeRustFileWithLedger(pool!, slippayRustFile, 5);

    assert.equal(analysis.file_path, slippayRustFile);
    assert.ok(analysis.findings, 'Deve retornar findings AST do SlipPay_2.0');
    assert.equal(typeof analysis.historical_matches_by_tag, 'object', 'Deve retornar histórico por tag AST');
    assert.ok(Array.isArray(analysis.verified_fixes), 'Deve retornar lista de verified_fixes');
  });
});
