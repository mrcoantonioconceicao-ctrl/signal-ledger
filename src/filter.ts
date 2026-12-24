// Filtro determinístico de issues, sem regex.
//
// Isto não é análise de código (issue é prosa), então AST não se aplica:
// a substituição honesta é tokenização de palavras + conjuntos fixos.
// Mesma entrada -> mesma decisão, sempre.
//
// Divergência documentada: matched_signals guardava a fonte das regex
// (ex.: "\\bseeds\\s*=|\\bbump\\b"). Agora guarda nomes estáveis de sinal
// (ex.: "seeds_or_bump") — legível no banco e independente de implementação.

import { containsAssignment, containsPhrase, tokenizeWords } from './text-tokens.js';

const DOMAIN_WORDS = new Set([
  'solana', 'anchor', 'pda', 'spl',
  'bump', 'init_if_needed',
  'signer', 'accountinfo', 'pubkey', 'cpi',
  'zero-knowledge', 'zk', 'verifier', 'circuit',
  'no-code', 'zero-code',
]);

const FAILURE_WORDS = new Set([
  'error', 'bug', 'fail', 'failed', 'failing', 'violated', 'invalid',
  'vulnerability', 'exploit', 'overflow', 'underflow', 'panic', 'panicked',
  'missing', 'bypass', 'collision', 'unauthorized',
]);

function hasConstraintToken(tokens: string[]): boolean {
  return tokens.some((t) => t.startsWith('constraint') && t.length > 'constraint'.length);
}

function isNoiseTitle(firstLine: string): boolean {
  const tokens = tokenizeWords(firstLine);
  if (containsPhrase(tokens, ['thank', 'you', 'for', 'your', 'contribution'])) return true;
  if (containsPhrase(tokens, ['good', 'practical', 'concepts', 'questions'])) return true;
  if (firstLine.trimStart().toLowerCase().startsWith('[proposal]')) return true;
  if (containsPhrase(tokens, ['completion', 'gate'])) return true;
  // "RFC 1234": token rfc seguido de token numérico.
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    if (tokens[i] === 'rfc' && [...tokens[i + 1]].every((c) => c >= '0' && c <= '9')) {
      return true;
    }
  }
  return false;
}

function hasErrorColon(text: string): boolean {
  const lower = text.toLowerCase();
  let idx = lower.indexOf('error:');
  while (idx !== -1) {
    const before = idx === 0 ? ' ' : lower[idx - 1];
    if (!(before >= 'a' && before <= 'z') && before !== '_') return true;
    idx = lower.indexOf('error:', idx + 1);
  }
  return false;
}

export function extractMatchedSignals(body: string | null): string[] {
  if (!body || body.trim().length < 120) return [];

  const firstLine = body.split('\n')[0]?.trim() ?? '';
  if (isNoiseTitle(firstLine)) return [];

  const tokens = tokenizeWords(body);
  const tokenSet = new Set(tokens);

  const hasDomain =
    [...DOMAIN_WORDS].some((w) => tokenSet.has(w)) ||
    containsPhrase(tokens, ['smart', 'contract']) ||
    containsAssignment(body, 'seeds') ||
    hasConstraintToken(tokens);
  if (!hasDomain) return [];

  const hasFailureOrRisk = [...FAILURE_WORDS].some((w) => tokenSet.has(w));
  if (!hasFailureOrRisk) return [];

  const signals: string[] = [];
  if (body.includes('```')) signals.push('code_fence');
  if (hasErrorColon(body) || containsPhrase(tokens, ['panicked', 'at'])) {
    signals.push('error_or_panic');
  }
  if (hasConstraintToken(tokens)) signals.push('constraint_error');
  if (containsAssignment(body, 'seeds') || tokenSet.has('bump')) {
    signals.push('seeds_or_bump');
  }
  if (tokenSet.has('signer') || tokenSet.has('accountinfo')) {
    signals.push('signer_or_account_info');
  }
  return signals;
}

export function hasTechnicalEvidence(body: string | null): boolean {
  return extractMatchedSignals(body).length > 0;
}
