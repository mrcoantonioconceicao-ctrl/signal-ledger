import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeRustAst,
  canonicalAstHashOf,
  extractCodeBlocks,
  extractInlineCode,
  PARSER_VERSION,
} from './ast-analyzer.js';

const fence = String.fromCharCode(96, 96, 96);
const tick = String.fromCharCode(96);

describe('SignalLedger — AST real (tree-sitter), sem regex', () => {
  it('extrai bloco Rust e ignora comentários/strings enganosas', () => {
    const body = [
      '// seeds = [b"fake"] e panic!',
      fence + 'rust',
      '#[account(mut, seeds = [b"vault"], bump)]',
      "pub vault: Account<'info, Vault>,",
      "pub authority: Signer<'info>,",
      'let s = "unwrap()";',
      fence,
    ].join('\n');

    assert.equal(extractCodeBlocks(body).length, 1);
    const r = analyzeRustAst(body);
    assert.equal(r.hasAccountAttribute, true);
    assert.equal(r.hasSeedsDerivation, true);
    assert.equal(r.hasBumpReference, true);
    assert.equal(r.hasSignerOrCpi, true);
    assert.equal(r.hasPanicOrUnwrap, false);
    assert.equal(r.parserVersion, PARSER_VERSION);
    assert.equal(r.canonicalAstHash?.length, 64);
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

  it('atributo multilinha e seeds com quebra de linha (regex antiga escapava)', () => {
    const body = [
      fence + 'rust',
      '#[account(',
      '    mut,',
      '    seeds = [',
      '        b"vault",',
      '        authority.key().as_ref()',
      '    ],',
      '    bump = vault_bump,',
      '    init_if_needed,',
      ')]',
      "pub vault: Account<'info, Vault>,",
      fence,
    ].join('\n');
    const r = analyzeRustAst(body);
    assert.deepEqual(r.structuralTags, [
      'AST_ANCHOR_ACCOUNT_ATTR',
      'AST_PDA_SEEDS',
      'AST_PDA_BUMP',
      'AST_INIT_IF_NEEDED',
    ]);
  });

  it('comentário de bloco aninhado e raw string não geram tag falsa', () => {
    const body = [
      fence + 'rust',
      '/* externo /* interno */ seeds = [b"fake"], bump, panic! */',
      'let s = r#"unwrap() expect() seeds = ["#;',
      'let c = \'x\';',
      'pub fn ok() -> u8 { 1 }',
      fence,
    ].join('\n');
    const r = analyzeRustAst(body);
    assert.deepEqual(r.structuralTags, []);
  });

  it('trechos inline entre crases contam como código', () => {
    const body = [
      'Falha com ' + tick + '#[account(mut, init_if_needed)]' + tick + ' sem bump canônico.',
      'Passar ' + tick + 'AccountInfo' + tick + ' para ' + tick + 'invoke_signed' + tick + ' quebra.',
      'Exemplo: ' + tick + 'seeds = &[b"vault"]' + tick + ' e ' + tick + 'ctx.bumps' + tick + '.',
    ].join('\n');
    assert.equal(extractCodeBlocks(body).length, 0);
    assert.ok(extractInlineCode(body).length >= 4);
    const r = analyzeRustAst(body);
    assert.equal(r.hasAccountAttribute, true);
    assert.equal(r.hasInitIfNeeded, true);
    assert.equal(r.hasSignerOrCpi, true);
    assert.equal(r.hasBumpReference, true);
  });

  it('DIVERGÊNCIA intencional: menção em prosa não gera tag AST', () => {
    // A versão regex contava "seeds constraint", "unwrap", "panic!" em
    // texto corrido. AST real só analisa código (bloco ou crases).
    const body = [
      'The "seeds constraint" check fails without canonical bump.',
      'Calling unwrap or expect in the handler can trigger panic! on malformed accounts.',
      'AccountInfo and Signer are misused here.',
    ].join('\n');
    const r = analyzeRustAst(body);
    assert.equal(r.codeBlocksCount, 0);
    assert.deepEqual(r.structuralTags, []);
    assert.equal(r.canonicalAstHash, null);
  });

  it('ignora texto sem código e comentários fora de bloco', () => {
    const body = [
      'Gostaria de melhorar a documentação do projeto.',
      '// seeds = [b"fake"] e panic!',
    ].join('\n');
    const r = analyzeRustAst(body);
    assert.deepEqual(r.structuralTags, []);
  });

  it('hash canônico: reformatação/comentário não muda, estrutura muda', () => {
    const a = '#[account(mut, seeds = [b"vault"], bump)]\npub vault: Account<\'info, Vault>,';
    const b = '// comentário novo\n#[account( mut , seeds=[b"vault"] , bump )]\n\npub vault:Account<\'info,Vault>,';
    const c = '#[account(mut, seeds = [b"other"], bump)]\npub vault: Account<\'info, Vault>,';
    // b"vault" vs b"other": conteúdo de string não entra no hash canônico,
    // então a e c têm a mesma estrutura; trocar o tipo muda o hash.
    assert.equal(canonicalAstHashOf(a), canonicalAstHashOf(b));
    const d = a.replace('Vault', 'Mint');
    assert.notEqual(canonicalAstHashOf(a), canonicalAstHashOf(d));
    assert.equal(canonicalAstHashOf(a), canonicalAstHashOf(c));
  });

  it('determinismo: mesma entrada, mesmo resultado completo', () => {
    const body = fence + 'rust\npub fn f() { let x = a.expect("m"); }\n' + fence;
    assert.deepEqual(analyzeRustAst(body), analyzeRustAst(body));
  });
});
