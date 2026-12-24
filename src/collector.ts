import { analyzeRustAst } from "./ast-analyzer.js";
import 'dotenv/config';
import { z } from 'zod';
import { extractMatchedSignals } from './filter.js';
import { collapseWhitespace } from './text-tokens.js';

const GitHubIssueSchema = z.object({
  id: z.number(),
  title: z.string(),
  html_url: z.string().url(),
  body: z.string().nullable(),
  created_at: z.string(),
  comments: z.number(),
  repository_url: z.string(),
});

export interface ValidatedSignal {
  githubIssueId: number;
  repo: string;
  title: string;
  url: string;
  category: 'PDA_VALIDATION' | 'SMART_CONTRACT_AUDIT' | 'ZERO_CODE_LIMIT' | 'ZK_PROOF';
  matchedSignals: string[];
  snippet: string;
  createdAt: string;
  astTags?: string[];
}

const QUERIES: { category: ValidatedSignal['category']; q: string }[] = [
  {
    category: 'PDA_VALIDATION',
    q: 'is:issue is:open solana anchor PDA seeds bump signer CPI',
  },
  {
    category: 'SMART_CONTRACT_AUDIT',
    q: 'is:issue is:open solana anchor account owner mint close init_if_needed',
  },
  {
    category: 'ZERO_CODE_LIMIT',
    q: 'is:issue is:open solana rust checked_add overflow lamports program error',
  },
  {
    category: 'ZK_PROOF',
    q: 'is:issue is:open solana zk verifier proof compute unit error',
  },
];

export async function runGitHubRadar(): Promise<ValidatedSignal[]> {
  const token = process.env.GITHUB_TOKEN;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'SignalLedger-Radar',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const results: ValidatedSignal[] = [];
  const seenIds = new Set<number>();

  for (const queryItem of QUERIES) {
    const url = `https://api.github.com/search/issues?q=${encodeURIComponent(
      queryItem.q
    )}&sort=updated&order=desc&per_page=15`;

    const res = await fetch(url, { headers });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error(`[ERRO API] ${queryItem.category}: HTTP ${res.status} — ${errText.slice(0, 140)}`);
      continue;
    }

    const data = await res.json();
    const items = Array.isArray(data.items) ? data.items : [];

    for (const raw of items) {
      const parsed = GitHubIssueSchema.safeParse(raw);
      if (!parsed.success) continue;

      const issue = parsed.data;
      if (seenIds.has(issue.id)) continue;

      const combinedText = `${issue.title}\n\n${issue.body ?? ''}`;
      const matched = extractMatchedSignals(combinedText);
      if (matched.length === 0) continue;

      seenIds.add(issue.id);
      const repo = issue.repository_url.replace('https://api.github.com/repos/', '');

      results.push({
        githubIssueId: issue.id,
        repo,
        title: issue.title,
        url: issue.html_url,
        category: queryItem.category,
        matchedSignals: matched,
        astTags: analyzeRustAst(combinedText).structuralTags,
        snippet: collapseWhitespace((issue.body || '').slice(0, 300)),
        createdAt: issue.created_at,
      });
    }
  }

  return results;
}
