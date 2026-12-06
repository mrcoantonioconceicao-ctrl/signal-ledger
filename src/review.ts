import 'dotenv/config';
import { createPool } from './repository.js';

interface SignalRow {
  id: number;
  github_issue_id: string;
  repo_full_name: string;
  title: string;
  html_url: string;
  category: string;
  is_true_positive: boolean | null;
  reproduction_test_path: string | null;
  ast_tags: string[] | null;
}

function printUsage() {
  console.log(`Uso:
  npm run review -- list [--pending]
  npm run review -- mark <id> <true|false> [caminho_teste]
  npm run review -- stats`);
}

async function listSignals(onlyPending: boolean) {
  const pool = createPool();
  try {
    const whereClause = onlyPending ? 'WHERE is_true_positive IS NULL' : '';
    const res = await pool.query<SignalRow>(
      `SELECT id, github_issue_id, repo_full_name, title, html_url, category, is_true_positive, reproduction_test_path, ast_tags
       FROM security_signals
       ${whereClause}
       ORDER BY id ASC`
    );

    if (res.rows.length === 0) {
      console.log(onlyPending ? 'Nenhum sinal pendente de revisão.' : 'Nenhum sinal encontrado no banco.');
      return;
    }

    for (const row of res.rows) {
      const status =
        row.is_true_positive === null
          ? 'PENDENTE'
          : row.is_true_positive
          ? 'TRUE_POSITIVE'
          : 'FALSE_POSITIVE';
      console.log(`#${row.id} [${status}] (${row.category}) ${row.repo_full_name}`);
      console.log(`   Título: ${row.title}`);
      console.log(`   URL: ${row.html_url}`);
      const tags = row.ast_tags && row.ast_tags.length > 0 ? row.ast_tags.join(", ") : "nenhuma tag AST";
      console.log(`   AST Tags: ${tags}`);
      if (row.reproduction_test_path) {
        console.log(`   Teste: ${row.reproduction_test_path}`);
      }
      console.log('');
    }
  } finally {
    await pool.end();
  }
}

async function markSignal(id: number, verdict: boolean, testPath?: string) {
  const pool = createPool();
  try {
    const res = await pool.query<SignalRow>(
      `UPDATE security_signals
       SET is_true_positive = $2,
           reproduction_test_path = COALESCE($3, reproduction_test_path)
       WHERE id = $1
       RETURNING id, repo_full_name, title, is_true_positive, reproduction_test_path`,
      [id, verdict, testPath ?? null]
    );

    if (res.rowCount === 0) {
      console.error(`Sinal com id #${id} não encontrado.`);
      process.exitCode = 1;
      return;
    }

    const updated = res.rows[0];
    console.log(
      `Atualizado #${updated.id} (${updated.repo_full_name}) -> is_true_positive=${updated.is_true_positive}` +
        (updated.reproduction_test_path ? ` | teste=${updated.reproduction_test_path}` : '')
    );
  } finally {
    await pool.end();
  }
}

async function showStats() {
  const pool = createPool();
  try {
    const res = await pool.query<{
      total: string;
      reviewed: string;
      pending: string;
      true_positives: string;
      false_positives: string;
    }>(`
      SELECT
        COUNT(*)::text AS total,
        COUNT(*) FILTER (WHERE is_true_positive IS NOT NULL)::text AS reviewed,
        COUNT(*) FILTER (WHERE is_true_positive IS NULL)::text AS pending,
        COUNT(*) FILTER (WHERE is_true_positive IS TRUE)::text AS true_positives,
        COUNT(*) FILTER (WHERE is_true_positive IS FALSE)::text AS false_positives
      FROM security_signals
    `);

    const s = res.rows[0];
    const total = Number(s.total);
    const reviewed = Number(s.reviewed);
    const pending = Number(s.pending);
    const tp = Number(s.true_positives);
    const fp = Number(s.false_positives);
    const precision = reviewed > 0 ? ((tp / reviewed) * 100).toFixed(1) : 'N/A';

    console.log('=== Métricas Reais — SignalLedger ===');
    console.log(`Total de sinais no banco : ${total}`);
    console.log(`Revisados               : ${reviewed}`);
    console.log(`Pendentes               : ${pending}`);
    console.log(`True Positives (TP)      : ${tp}`);
    console.log(`False Positives (FP)     : ${fp}`);
    console.log(`Precisão mensurada       : ${precision}${reviewed > 0 ? '%' : ''}`);
  } finally {
    await pool.end();
  }
}

async function main() {
  const [, , subcommand, arg1, arg2, arg3] = process.argv;

  if (!subcommand) {
    printUsage();
    return;
  }

  if (subcommand === 'list') {
    await listSignals(arg1 === '--pending');
    return;
  }

  if (subcommand === 'mark') {
    const id = Number(arg1);
    const verdict = arg2 === 'true' ? true : arg2 === 'false' ? false : null;
    if (!Number.isInteger(id) || id <= 0 || verdict === null) {
      console.error('Argumentos inválidos para mark. Use: mark <id> <true|false> [caminho_teste]');
      process.exitCode = 1;
      return;
    }
    await markSignal(id, verdict, arg3);
    return;
  }

  if (subcommand === 'stats') {
    await showStats();
    return;
  }

  printUsage();
  process.exitCode = 1;
}

main().catch((err) => {
  console.error('[SignalLedger Review] Erro:', err);
  process.exit(1);
});
