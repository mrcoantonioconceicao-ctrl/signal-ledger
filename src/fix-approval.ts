import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createPool } from './repository.js';
import { splitCommand } from './text-tokens.js';

const execFileAsync = promisify(execFile);

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function parseTags(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

async function runRealVerification(cmd: string, cwd: string): Promise<string> {
  const parts = splitCommand(cmd);
  if (parts.length === 0) {
    throw new Error('Comando de verificação vazio.');
  }
  const [bin, ...binArgs] = parts;
  const { stdout, stderr } = await execFileAsync(bin, binArgs, {
    cwd,
    maxBuffer: 10 * 1024 * 1024,
  });
  return [stdout.trim(), stderr.trim()].filter(Boolean).join('\n') || 'OK (exit 0)';
}

async function main() {
  const args = process.argv.slice(2);
  const subcommand = args[0];
  const pool = createPool();

  try {
    if (subcommand === 'stage') {
      const repo = getArg(args, '--repo');
      const category = getArg(args, '--category');
      const tags = parseTags(getArg(args, '--tags'));
      const summary = getArg(args, '--summary');
      const snippet = getArg(args, '--snippet');
      const cmd = getArg(args, '--cmd') ?? 'npm test';
      const cwd = getArg(args, '--cwd') ?? process.cwd();

      if (!repo || !category || !summary || !snippet) {
        console.error(
          'Uso: npx tsx src/fix-approval.ts stage --repo <repo> --category <cat> --tags <t1,t2> --summary <resumo> --snippet <codigo> [--cmd "npm test"] [--cwd /caminho]'
        );
        process.exitCode = 1;
        return;
      }

      const testOutput = await runRealVerification(cmd, cwd);

      const res = await pool.query(
        `INSERT INTO public.pending_fixes (
          category, ast_tags, fix_pattern_summary, fix_code_snippet,
          verified_in_repo, test_command, test_verification_output, status
        ) VALUES ($1, $2::text[], $3, $4, $5, $6, $7, 'pending')
        RETURNING id, verified_in_repo, category, ast_tags, status, created_at`,
        [category, tags, summary, snippet, repo, cmd, testOutput]
      );

      console.log('Candidato preparado em pending_fixes (aguardando aprovação final humana):');
      console.log(res.rows[0]);
      return;
    }

    if (subcommand === 'list') {
      const res = await pool.query(
        `SELECT id, status, verified_in_repo, category, ast_tags, fix_pattern_summary, test_command, created_at
         FROM public.pending_fixes
         ORDER BY id DESC`
      );
      console.table(res.rows);
      return;
    }

    if (subcommand === 'approve' || subcommand === 'reject') {
      const id = Number(args[1]);
      if (!Number.isInteger(id) || id <= 0) {
        console.error(`Uso: npx tsx src/fix-approval.ts ${subcommand} <id>`);
        process.exitCode = 1;
        return;
      }

      if (subcommand === 'reject') {
        const res = await pool.query(
          `UPDATE public.pending_fixes
           SET status = 'rejected', reviewed_at = now()
           WHERE id = $1 AND status = 'pending'
           RETURNING id, status, reviewed_at`,
          [id]
        );
        if (res.rowCount === 0) {
          console.error(`Nenhum pendente com id=${id} encontrado.`);
          process.exitCode = 1;
          return;
        }
        console.log('Candidato rejeitado:', res.rows[0]);
        return;
      }

      await pool.query('BEGIN');
      try {
        const pendingRes = await pool.query(
          `SELECT * FROM public.pending_fixes WHERE id = $1 AND status = 'pending' FOR UPDATE`,
          [id]
        );
        if (pendingRes.rowCount === 0) {
          await pool.query('ROLLBACK');
          console.error(`Nenhum pendente com id=${id} encontrado.`);
          process.exitCode = 1;
          return;
        }

        const row = pendingRes.rows[0];
        await pool.query(
          `INSERT INTO public.verified_fixes (
            category, ast_tags, fix_pattern_summary, fix_code_snippet,
            verified_in_repo, test_verification_output
          ) VALUES ($1, $2::text[], $3, $4, $5, $6)
          ON CONFLICT DO NOTHING`,
          [
            row.category,
            row.ast_tags,
            row.fix_pattern_summary,
            row.fix_code_snippet,
            row.verified_in_repo,
            row.test_verification_output,
          ]
        );

        const updated = await pool.query(
          `UPDATE public.pending_fixes
           SET status = 'approved', reviewed_at = now()
           WHERE id = $1
           RETURNING id, status, reviewed_at`,
          [id]
        );

        await pool.query('COMMIT');
        console.log('Aprovado e promovido para public.verified_fixes:', updated.rows[0]);
      } catch (err) {
        await pool.query('ROLLBACK');
        throw err;
      }
      return;
    }

    console.error('Subcomando inválido. Use: stage | list | approve | reject');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Erro em fix-approval:', err);
  process.exit(1);
});
