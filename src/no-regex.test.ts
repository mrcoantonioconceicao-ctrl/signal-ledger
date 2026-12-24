import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Trava de regressão: código de produção sem regex. Análise de código é
// AST (tree-sitter); texto é tokenização determinística (text-tokens.ts).
describe('SignalLedger — sem regex no código de produção', () => {
  it('nenhum arquivo src/*.ts (fora testes) usa RegExp nem métodos de regex', () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const banned = ['RegExp', '.test(', '.match(', '.matchAll(', '.search('];
    const offenders: string[] = [];
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue;
      const content = fs.readFileSync(path.join(dir, name), 'utf8');
      for (const token of banned) {
        if (content.includes(token)) offenders.push(`${name}: ${token}`);
      }
    }
    assert.deepEqual(offenders, []);
  });
});
