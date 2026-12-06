import 'dotenv/config';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { analyzeRustFileWithLedger, createPool, saveVerifiedFix } from './repository.js';

const server = new McpServer({
  name: 'signal-ledger',
  version: '1.2.0',
});

server.tool(
  'list_signals',
  'Lista sinais de segurança persistidos no PostgreSQL, com filtros opcionais por categoria, veredicto e tag AST.',
  {
    category: z.string().optional(),
    only_true_positives: z.boolean().optional(),
    ast_tag: z.string().optional(),
    limit: z.number().int().min(1).max(100).default(20),
  },
  async ({ category, only_true_positives, ast_tag, limit }) => {
    const pool = createPool();
    try {
      const conditions: string[] = [];
      const params: unknown[] = [];

      if (category) {
        params.push(category);
        conditions.push(`category = $${params.length}`);
      }
      if (only_true_positives === true) {
        conditions.push('is_true_positive IS TRUE');
      }
      if (ast_tag) {
        params.push(ast_tag);
        conditions.push(`$${params.length} = ANY(ast_tags)`);
      }

      params.push(limit);
      const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const sql = `
        SELECT id, github_issue_id, repo_full_name, title, html_url, category,
               is_true_positive, reproduction_test_path, ast_tags
        FROM security_signals
        ${whereSql}
        ORDER BY id DESC
        LIMIT $${params.length}
      `;

      const res = await pool.query(sql, params);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(res.rows, null, 2),
          },
        ],
      };
    } finally {
      await pool.end();
    }
  },
);

server.tool(
  'get_signal_stats',
  'Devolve as métricas de revisão e cobertura de tags AST da tabela security_signals.',
  {},
  async () => {
    const pool = createPool();
    try {
      const res = await pool.query(`
        SELECT
          COUNT(*)::text AS total,
          COUNT(*) FILTER (WHERE is_true_positive IS NOT NULL)::text AS reviewed,
          COUNT(*) FILTER (WHERE is_true_positive IS NULL)::text AS pending,
          COUNT(*) FILTER (WHERE is_true_positive IS TRUE)::text AS true_positives,
          COUNT(*) FILTER (WHERE is_true_positive IS FALSE)::text AS false_positives,
          COUNT(*) FILTER (WHERE array_length(ast_tags, 1) > 0)::text AS with_ast_tags
        FROM security_signals
      `);
      const s = res.rows[0];
      const reviewed = Number(s.reviewed);
      const tp = Number(s.true_positives);
      const precision = reviewed > 0 ? Number(((tp / reviewed) * 100).toFixed(1)) : null;

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                total: Number(s.total),
                reviewed,
                pending: Number(s.pending),
                true_positives: tp,
                false_positives: Number(s.false_positives),
                with_ast_tags: Number(s.with_ast_tags),
                precision_percent: precision,
              },
              null,
              2,
            ),
          },
        ],
      };
    } finally {
      await pool.end();
    }
  },
);

server.tool(
  'mark_signal',
  'Atualiza o veredicto (is_true_positive) e opcionalmente o caminho do teste de reprodução de um sinal no PostgreSQL.',
  {
    id: z.number().int().positive(),
    is_true_positive: z.boolean(),
    reproduction_test_path: z.string().min(1).optional(),
  },
  async ({ id, is_true_positive, reproduction_test_path }) => {
    const pool = createPool();
    try {
      const res = await pool.query(
        `
        UPDATE security_signals
        SET is_true_positive = $2,
            reproduction_test_path = COALESCE($3, reproduction_test_path)
        WHERE id = $1
        RETURNING id, repo_full_name, title, category, is_true_positive, reproduction_test_path, ast_tags
        `,
        [id, is_true_positive, reproduction_test_path ?? null],
      );

      if (res.rowCount === 0) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Sinal com id #${id} não encontrado.` }],
        };
      }

      return {
        content: [{ type: 'text', text: JSON.stringify(res.rows[0], null, 2) }],
      };
    } finally {
      await pool.end();
    }
  },
);

server.tool(
  'save_verified_fix',
  'Persiste uma correção verificada no PostgreSQL (tabela verified_fixes) associada a categoria, tags AST e evidência de testes.',
  {
    category: z.string().min(1),
    ast_tags: z.array(z.string().min(1)).min(1),
    fix_pattern_summary: z.string().min(1),
    fix_code_snippet: z.string().min(1),
    verified_in_repo: z.string().min(1),
    test_verification_output: z.string().min(1),
  },
  async ({
    category,
    ast_tags,
    fix_pattern_summary,
    fix_code_snippet,
    verified_in_repo,
    test_verification_output,
  }) => {
    const pool = createPool();
    try {
      const saved = await saveVerifiedFix(pool, {
        category,
        ast_tags,
        fix_pattern_summary,
        fix_code_snippet,
        verified_in_repo,
        test_verification_output,
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(saved, null, 2),
          },
        ],
      };
    } finally {
      await pool.end();
    }
  },
);

server.tool(
  'analyze_rust_file',
  'Analisa um arquivo Rust (.rs) local em busca de padrões estruturais Anchor/PDA e cruza tags AST com casos históricos e correções verificadas no PostgreSQL.',
  {
    file_path: z.string().min(1),
    max_matches_per_tag: z.number().int().min(1).max(20).default(5),
  },
  async ({ file_path, max_matches_per_tag }) => {
    const pool = createPool();
    try {
      const result = await analyzeRustFileWithLedger(pool, file_path, max_matches_per_tag);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    } finally {
      await pool.end();
    }
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[SignalLedger MCP] Falha critica:', err);
  process.exit(1);
});
