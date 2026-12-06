import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { saveSignals } from './repository.js';
import type { ValidatedSignal } from './collector.js';

describe('SignalLedger — Repositório PostgreSQL', () => {
  it('conta apenas linhas efetivamente inseridas e ignora conflitos duplicados', async () => {
    const mockPool = {
      query: async (_sql: string, params: unknown[]) => {
        const id = params[0] as number;
        return { rowCount: id === 101 ? 1 : 0 };
      },
    };

    const sampleSignals: ValidatedSignal[] = [
      {
        githubIssueId: 101,
        repo: 'org/pda-vault',
        title: 'ConstraintSeeds violated on withdraw',
        url: 'https://github.com/org/pda-vault/issues/1',
        category: 'PDA_VALIDATION',
        matchedSignals: ['\\bseeds\\s*=|\\bbump\\b'],
        snippet: 'seeds constraint error in anchor program',
        createdAt: '2026-12-01T10:00:00Z',
      },
      {
        githubIssueId: 102,
        repo: 'org/pda-vault',
        title: 'Duplicate issue',
        url: 'https://github.com/org/pda-vault/issues/2',
        category: 'PDA_VALIDATION',
        matchedSignals: ['\\bseeds\\s*=|\\bbump\\b'],
        snippet: 'duplicate signal',
        createdAt: '2026-12-01T11:00:00Z',
      },
    ];

    const inserted = await saveSignals(mockPool as never, sampleSignals);
    assert.equal(inserted, 1);
  });
});
