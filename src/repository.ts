import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import { analyzeRustAst, type RustAstFindings } from './ast-analyzer.js';
import type { ValidatedSignal } from './collector.js';

export interface QueryablePool {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}

export interface VerifiedFixInput {
  category: string;
  ast_tags: string[];
  fix_pattern_summary: string;
  fix_code_snippet: string;
  verified_in_repo: string;
  test_verification_output: string;
}

export interface VerifiedFixRow extends VerifiedFixInput {
  id: number;
  created_at: string;
}

export interface RustAnalysisLedgerResult {
  file_path: string;
  findings: RustAstFindings;
  historical_matches_by_tag: Record<string, Record<string, unknown>[]>;
  verified_fixes: VerifiedFixRow[];
}

export function createPool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL não definida no ambiente (.env).');
  }
  return new Pool({ connectionString });
}

export async function ensureVerifiedFixesSchema(pool: QueryablePool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS verified_fixes (
      id SERIAL PRIMARY KEY,
      category TEXT NOT NULL,
      ast_tags TEXT[] NOT NULL DEFAULT '{}',
      fix_pattern_summary TEXT NOT NULL,
      fix_code_snippet TEXT NOT NULL,
      verified_in_repo TEXT NOT NULL,
      test_verification_output TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (verified_in_repo, category, fix_pattern_summary)
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_verified_fixes_category ON verified_fixes(category)');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_verified_fixes_ast_tags ON verified_fixes USING GIN(ast_tags)');
}

export async function saveSignals(pool: Pool, signals: ValidatedSignal[]): Promise<number> {
  let insertedCount = 0;

  const query = `
    INSERT INTO security_signals (
      github_issue_id,
      repo_full_name,
      title,
      html_url,
      category,
      matched_signals,
      raw_snippet,
      issue_created_at,
      ast_tags
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    ON CONFLICT (github_issue_id) DO NOTHING
    RETURNING id
  `;

  for (const signal of signals) {
    const res = await pool.query(query, [
      signal.githubIssueId,
      signal.repo,
      signal.title,
      signal.url,
      signal.category,
      signal.matchedSignals,
      signal.snippet,
      signal.createdAt,
      signal.astTags ?? [],
    ]);
    if (res.rowCount && res.rowCount > 0) {
      insertedCount += res.rowCount;
    }
  }

  return insertedCount;
}

export async function saveVerifiedFix(
  pool: QueryablePool,
  fix: VerifiedFixInput,
): Promise<VerifiedFixRow> {
  const sql = `
    INSERT INTO verified_fixes (
      category,
      ast_tags,
      fix_pattern_summary,
      fix_code_snippet,
      verified_in_repo,
      test_verification_output
    )
    VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (verified_in_repo, category, fix_pattern_summary)
    DO UPDATE SET
      ast_tags = EXCLUDED.ast_tags,
      fix_code_snippet = EXCLUDED.fix_code_snippet,
      test_verification_output = EXCLUDED.test_verification_output
    RETURNING id, category, ast_tags, fix_pattern_summary, fix_code_snippet,
              verified_in_repo, test_verification_output, created_at
  `;

  const res = await pool.query(sql, [
    fix.category,
    fix.ast_tags,
    fix.fix_pattern_summary,
    fix.fix_code_snippet,
    fix.verified_in_repo,
    fix.test_verification_output,
  ]);
  return res.rows[0] as VerifiedFixRow;
}

export async function findVerifiedFixes(
  pool: QueryablePool,
  options: { astTags: string[]; categories: string[]; limit?: number },
): Promise<VerifiedFixRow[]> {
  const { astTags, categories, limit = 10 } = options;
  if (astTags.length === 0 && categories.length === 0) {
    return [];
  }

  const conditions: string[] = [];
  const params: unknown[] = [];

  if (astTags.length > 0) {
    params.push(astTags);
    conditions.push(`ast_tags && $${params.length}::text[]`);
  }
  if (categories.length > 0) {
    params.push(categories);
    conditions.push(`category = ANY($${params.length}::text[])`);
  }

  params.push(limit);
  const sql = `
    SELECT id, category, ast_tags, fix_pattern_summary, fix_code_snippet,
           verified_in_repo, test_verification_output, created_at
    FROM verified_fixes
    WHERE ${conditions.join(' OR ')}
    ORDER BY id DESC
    LIMIT $${params.length}
  `;

  const res = await pool.query(sql, params);
  return res.rows as VerifiedFixRow[];
}

export async function analyzeRustFileWithLedger(
  pool: QueryablePool,
  filePath: string,
  maxMatchesPerTag = 5,
): Promise<RustAnalysisLedgerResult> {
  const resolvedPath = path.resolve(filePath);
  const rawContent = await fs.readFile(resolvedPath, 'utf8');
  const findings = analyzeRustAst(`\`\`\`rust\n${rawContent}\n\`\`\``);

  const historicalMatches: Record<string, Record<string, unknown>[]> = {};
  const matchedCategories = new Set<string>();

  for (const tag of findings.structuralTags) {
    const res = await pool.query(
      `
      SELECT id, repo_full_name, title, html_url, category, is_true_positive, reproduction_test_path, ast_tags
      FROM security_signals
      WHERE $1 = ANY(ast_tags)
      ORDER BY (is_true_positive IS TRUE) DESC, id DESC
      LIMIT $2
      `,
      [tag, maxMatchesPerTag],
    );
    historicalMatches[tag] = res.rows;
    for (const row of res.rows) {
      if (typeof row.category === 'string' && row.category.length > 0) {
        matchedCategories.add(row.category);
      }
    }
  }

  const verifiedFixes = await findVerifiedFixes(pool, {
    astTags: findings.structuralTags,
    categories: Array.from(matchedCategories),
    limit: maxMatchesPerTag * Math.max(1, findings.structuralTags.length),
  });

  return {
    file_path: resolvedPath,
    findings,
    historical_matches_by_tag: historicalMatches,
    verified_fixes: verifiedFixes,
  };
}
