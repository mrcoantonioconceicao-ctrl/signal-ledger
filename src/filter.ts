export const DOMAIN_CONTEXT_PATTERNS: RegExp[] = [
  /\bsolana\b|\banchor\b|\bpda\b|\bspl\b/i,
  /\bseeds\s*=|\bbump\b|\bConstraint[A-Za-z]+|\binit_if_needed\b/i,
  /\bsigner\b|\bAccountInfo\b|\bPubkey\b|\bcpi\b/i,
  /\bzero-knowledge\b|\bzk\b|\bverifier\b|\bcircuit\b/i,
  /\bno-code\b|\bzero-code\b|\bsmart contract\b/i,
];

export const TECHNICAL_EVIDENCE_PATTERNS: RegExp[] = [
  /```/,
  /\bError:|\bpanicked at\b/i,
  /\bConstraint[A-Za-z]+/,
  /\bseeds\s*=|\bbump\b/i,
  /\bsigner\b|\bAccountInfo\b/i,
];

export const FAILURE_OR_RISK_PATTERNS: RegExp[] = [
  /\b(error|bug|fail|failed|failing|violated|invalid|vulnerability|exploit|overflow|underflow|panic|panicked|missing|bypass|collision|unauthorized)\b/i,
];

export const NOISE_TITLE_PATTERNS: RegExp[] = [
  /thank you for your contribution/i,
  /\bgood practical concepts questions\b/i,
  /^\[PROPOSAL\]/i,
  /\bRFC\s*\d+\b|\bCompletion Gate\b/i,
];

export function extractMatchedSignals(body: string | null): string[] {
  if (!body || body.trim().length < 120) return [];

  const firstLine = body.split('\n')[0]?.trim() ?? '';
  if (NOISE_TITLE_PATTERNS.some((regex) => regex.test(firstLine))) return [];

  const hasDomain = DOMAIN_CONTEXT_PATTERNS.some((regex) => regex.test(body));
  if (!hasDomain) return [];

  const hasFailureOrRisk = FAILURE_OR_RISK_PATTERNS.some((regex) => regex.test(body));
  if (!hasFailureOrRisk) return [];

  return TECHNICAL_EVIDENCE_PATTERNS
    .filter((regex) => regex.test(body))
    .map((regex) => regex.source);
}

export function hasTechnicalEvidence(body: string | null): boolean {
  return extractMatchedSignals(body).length > 0;
}
