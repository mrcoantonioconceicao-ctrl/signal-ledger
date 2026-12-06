import fs from 'node:fs';
import path from 'node:path';
import { createPool, analyzeRustFileWithLedger } from './repository.js';

function collectRustFiles(rootDir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(rootDir)) {
    return results;
  }

  const ignoreDirs = new Set(['target', 'node_modules', '.git', 'dist', 'build']);

  function walk(currentDir: string) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (ignoreDirs.has(entry.name)) continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.rs')) {
        results.push(fullPath);
      }
    }
  }

  walk(rootDir);
  return results.sort();
}

async function main() {
  const targets = process.argv.slice(2);
  const dirsToScan =
    targets.length > 0
      ? targets
      : ['/home/felipe/nexapay', '/home/felipe/SlipPay_2.0'];

  const pool = createPool();
  let totalFiles = 0;
  let filesWithTags = 0;

  try {
    for (const dir of dirsToScan) {
      const rustFiles = collectRustFiles(dir);
      console.log(`\n=== Varrendo repositório/diretório: ${dir} (${rustFiles.length} arquivo(s) .rs) ===`);

      for (const filePath of rustFiles) {
        totalFiles += 1;
        const analysis = await analyzeRustFileWithLedger(pool, filePath, 3);
        const tags = analysis.findings?.structuralTags ?? [];
        const fixesCount = analysis.verified_fixes?.length ?? 0;

        if (tags.length > 0) {
          filesWithTags += 1;
          console.log(`• ${filePath}`);
          console.log(`  AST Tags: ${tags.join(', ')}`);
          console.log(`  Verified Fixes aplicáveis no banco: ${fixesCount}`);
          if (fixesCount > 0) {
            for (const fix of analysis.verified_fixes) {
              console.log(`    - [${fix.verified_in_repo}] ${fix.fix_pattern_summary}`);
            }
          }
        }
      }
    }

    console.log(`\nResumo da varredura: ${filesWithTags}/${totalFiles} arquivo(s) .rs com tags AST detectadas.`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Erro na varredura do repositório:', err);
  process.exit(1);
});
