import { runGitHubRadar } from './collector.js';
import { createPool, saveSignals } from './repository.js';

async function main() {
  console.log('[SignalLedger] A iniciar varredura determinística no GitHub...\n');
  const signals = await runGitHubRadar();

  console.log(`Sinais técnicos aprovados: ${signals.length}\n`);
  for (const s of signals) {
    console.log(`[${s.category}] ${s.repo} — ${s.title}`);
    console.log(`  URL: ${s.url}`);
    console.log(`  Evidências: ${s.matchedSignals.join(', ')}\n`);
      const astLabel = s.astTags && s.astTags.length > 0 ? s.astTags.join(", ") : "nenhuma tag AST";
      console.log(`   AST Tags  : ${astLabel}`);
  }

  if (process.env.DATABASE_URL) {
    const pool = createPool();
    try {
      const inserted = await saveSignals(pool, signals);
      console.log(`[SignalLedger] Persistência concluída: ${inserted} novo(s) sinal(is) gravado(s) no PostgreSQL.`);
    } finally {
      await pool.end();
    }
  } else {
    console.log('[SignalLedger] DATABASE_URL não definida — resultados exibidos apenas em memória.');
  }
}

main().catch((err) => {
  console.error('[SignalLedger] Falha crítica:', err);
  process.exit(1);
});
