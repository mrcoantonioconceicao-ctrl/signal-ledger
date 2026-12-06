import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  analyzeRustFileWithLedger,
  findVerifiedFixes,
  saveVerifiedFix,
  type QueryablePool,
  type VerifiedFixRow,
} from './repository.js';

describe('SignalLedger — Verified Fixes e Análise Enriquecida', () => {
  it('persiste e consulta verified_fixes por ast_tags e categoria', async () => {
    const stored: VerifiedFixRow[] = [];

    const mockPool: QueryablePool = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('INSERT INTO verified_fixes')) {
          const row: VerifiedFixRow = {
            id: stored.length + 1,
            category: params[0] as string,
            ast_tags: params[1] as string[],
            fix_pattern_summary: params[2] as string,
            fix_code_snippet: params[3] as string,
            verified_in_repo: params[4] as string,
            test_verification_output: params[5] as string,
            created_at: '2026-12-06T03:00:00Z',
          };
          stored.push(row);
          return { rows: [row], rowCount: 1 };
        }

        if (sql.includes('FROM verified_fixes')) {
          const astTags = (params[0] as string[]) ?? [];
          const categories = Array.isArray(params[1]) ? (params[1] as string[]) : [];
          const matches = stored.filter(
            (item) =>
              item.ast_tags.some((t) => astTags.includes(t)) ||
              categories.includes(item.category),
          );
          return { rows: matches, rowCount: matches.length };
        }

        return { rows: [], rowCount: 0 };
      },
    };

    const inserted = await saveVerifiedFix(mockPool, {
      category: 'PDA_VALIDATION',
      ast_tags: ['AST_ANCHOR_ACCOUNT_ATTR', 'AST_PDA_SEEDS', 'AST_PDA_BUMP'],
      fix_pattern_summary: 'Bind owner, mint, delegate, and authority on ExecuteAgentPayment',
      fix_code_snippet: 'constraint = authority_token_account.owner == authority.key()',
      verified_in_repo: 'mrcoantonioconceicao-ctrl/nexapay',
      test_verification_output: 'pass 4 / fail 0',
    });

    assert.equal(inserted.id, 1);
    assert.equal(inserted.category, 'PDA_VALIDATION');

    const matches = await findVerifiedFixes(mockPool, {
      astTags: ['AST_PDA_SEEDS'],
      categories: [],
    });
    assert.equal(matches.length, 1);
    assert.equal(matches[0].verified_in_repo, 'mrcoantonioconceicao-ctrl/nexapay');

    const empty = await findVerifiedFixes(mockPool, { astTags: [], categories: [] });
    assert.deepEqual(empty, []);
  });

  it('analyzeRustFileWithLedger devolve historical_matches_by_tag e verified_fixes', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'signal-ledger-test-'));
    const sampleFile = path.join(tmpDir, 'sample.rs');
    await fs.writeFile(
      sampleFile,
      [
        '#[derive(Accounts)]',
        'pub struct Pay<\'info> {',
        '    #[account(mut, seeds = [b"allowance", authority.key().as_ref()], bump = allowance.bump)]',
        '    pub allowance: Account<\'info, AgentAllowance>,',
        '    pub authority: Signer<\'info>,',
        '}',
      ].join('\n'),
      'utf8',
    );

    const mockPool: QueryablePool = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('FROM security_signals')) {
          const tag = params[0] as string;
          if (tag === 'AST_PDA_SEEDS') {
            return {
              rows: [
                {
                  id: 1,
                  repo_full_name: 'Frankcastleauditor/Solana-Audit-Arena',
                  title: 'PDA seed issue',
                  html_url: 'https://github.com/example/1',
                  category: 'PDA_VALIDATION',
                  is_true_positive: true,
                  reproduction_test_path: null,
                  ast_tags: ['AST_PDA_SEEDS'],
                },
              ],
            };
          }
          return { rows: [] };
        }

        if (sql.includes('FROM verified_fixes')) {
          return {
            rows: [
              {
                id: 10,
                category: 'PDA_VALIDATION',
                ast_tags: ['AST_ANCHOR_ACCOUNT_ATTR', 'AST_PDA_SEEDS', 'AST_PDA_BUMP'],
                fix_pattern_summary: 'Checked owner/mint/delegate + checked_add + daily reset + close',
                fix_code_snippet: 'allowance.spent_today.checked_add(amount_usdc)',
                verified_in_repo: 'mrcoantonioconceicao-ctrl/nexapay',
                test_verification_output: 'pass 4 / fail 0',
                created_at: '2026-12-06T03:00:00Z',
              },
            ],
          };
        }

        return { rows: [] };
      },
    };

    try {
      const result = await analyzeRustFileWithLedger(mockPool, sampleFile, 5);
      assert.equal(result.findings.hasAccountAttribute, true);
      assert.equal(result.findings.hasSeedsDerivation, true);
      assert.equal(result.findings.hasBumpReference, true);
      assert.equal(result.findings.hasSignerOrCpi, true);
      assert.equal(result.verified_fixes.length, 1);
      assert.equal(result.verified_fixes[0].verified_in_repo, 'mrcoantonioconceicao-ctrl/nexapay');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
