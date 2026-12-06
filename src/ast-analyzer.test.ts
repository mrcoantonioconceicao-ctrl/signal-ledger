import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRustAst, extractCodeBlocks } from './ast-analyzer.js';

const fence = String.fromCharCode(96, 96, 96);

describe('SignalLedger — Análise Estrutural (AST)', () => {
  it('extrai blocos de código Rust e ignora comentários/strings enganosas', () => {
    const body = [
      '// seeds = [b"fake"] e panic!',
      'const s = "unwrap()";',
      fence + 'rust',
      '#[account(mut, seeds = [b"vault"], bump)]',
      "pub vault: Account<'info, Vault>,",
      "pub authority: Signer<'info>,",
      fence,
    ].join('\n');

    assert.equal(extractCodeBlocks(body).length, 1);
    const r = analyzeRustAst(body);
    assert.equal(r.hasAccountAttribute, true);
    assert.equal(r.hasSeedsDerivation, true);
    assert.equal(r.hasBumpReference, true);
    assert.equal(r.hasSignerOrCpi, true);
    assert.equal(r.hasPanicOrUnwrap, false);
  });

  it('deteta unwrap/panic em bloco Rust real', () => {
    const body = [
      fence + 'rust',
      'pub fn run() {',
      '    let bump = ctx.bumps.vault;',
      '    let x = opt.unwrap();',
      '}',
      fence,
    ].join('\n');

    const r = analyzeRustAst(body);
    assert.equal(r.hasBumpReference, true);
    assert.equal(r.hasPanicOrUnwrap, true);
    assert.equal(r.structuralTags.includes('AST_PANIC_OR_UNWRAP'), true);
  });

  it('extrai trechos técnicos inline e linhas relevantes sem blocos markdown', () => {
    const body = [
      'Issue report: https://github.com/org/repo/issues/42',
      'The "seeds constraint" check fails when using `#[account(mut, init_if_needed)]` without canonical bump.',
      'Passing raw `AccountInfo` instead of `Signer` to `invoke_signed` with `CpiContext` breaks invariants.',
      'Calling unwrap or expect in the handler can trigger panic! on malformed accounts.',
    ].join('\n');

    assert.equal(extractCodeBlocks(body).length, 0);
    const r = analyzeRustAst(body);
    assert.equal(r.codeBlocksCount, 0);
    assert.equal(r.hasAccountAttribute, true);
    assert.equal(r.hasSeedsDerivation, true);
    assert.equal(r.hasBumpReference, true);
    assert.equal(r.hasInitIfNeeded, true);
    assert.equal(r.hasSignerOrCpi, true);
    assert.equal(r.hasPanicOrUnwrap, true);
    assert.deepEqual(r.structuralTags, [
      'AST_ANCHOR_ACCOUNT_ATTR',
      'AST_PDA_SEEDS',
      'AST_PDA_BUMP',
      'AST_INIT_IF_NEEDED',
      'AST_SIGNER_OR_CPI',
      'AST_PANIC_OR_UNWRAP',
    ]);
  });

  it('deteta termos técnicos em linhas relevantes mesmo sem crases nem URLs quebrando a linha', () => {
    const body = [
      'See https://example.com/audit where AccountInfo and Signer are misused with seeds = &[b"vault"] and ctx.bumps.',
      'Also avoids error handling via unwrap, expect, and panic!.',
    ].join('\n');

    const r = analyzeRustAst(body);
    assert.equal(r.codeBlocksCount, 0);
    assert.equal(r.hasSeedsDerivation, true);
    assert.equal(r.hasBumpReference, true);
    assert.equal(r.hasSignerOrCpi, true);
    assert.equal(r.hasPanicOrUnwrap, true);
  });

  it('ignora texto sem evidência técnica e comentários quando não há blocos markdown', () => {
    const body = [
      'Gostaria de melhorar a documentação do projeto.',
      '// seeds = [b"fake"] e panic!',
    ].join('\n');

    const r = analyzeRustAst(body);
    assert.equal(r.codeBlocksCount, 0);
    assert.deepEqual(r.structuralTags, []);
  });
});
