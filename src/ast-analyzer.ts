export interface RustAstFindings {
  codeBlocksCount: number;
  hasAccountAttribute: boolean;
  hasSeedsDerivation: boolean;
  hasBumpReference: boolean;
  hasInitIfNeeded: boolean;
  hasSignerOrCpi: boolean;
  hasPanicOrUnwrap: boolean;
  structuralTags: string[];
}

function stripNonUrlComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
}

function cleanCode(code: string): string {
  return stripNonUrlComments(code).replace(/"(?:\\.|[^"\\])*"/g, '"STR"');
}

export function extractCodeBlocks(text: string): string[] {
  const blocks: string[] = [];
  const re = /```[^\n]*\r?\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1] && m[1].trim().length > 0) {
      blocks.push(m[1]);
    }
  }
  return blocks;
}

const INLINE_TECHNICAL_LINE_PATTERNS: RegExp[] = [
  /#\[\s*account\s*\(/,
  /#\[[^\]]+\]/,
  /\bseeds\s*=\s*&?\s*\[/,
  /\bseeds\s+constraints?\b/i,
  /\bbump\b|\bctx\.bumps\b/,
  /\binit_if_needed\b/,
  /\b(?:AccountInfo|Signer|invoke_signed|CpiContext)\b/,
  /\bpanic\s*!|\b(?:unwrap|expect)\b/,
];

function extractInlineTechnicalSnippets(text: string): string {
  const sanitized = stripNonUrlComments(text);
  const snippets = new Set<string>();
  const inlineRe = /`([^`\n]{2,240})`/g;
  let m: RegExpExecArray | null;
  while ((m = inlineRe.exec(sanitized)) !== null) {
    const inline = m[1].trim();
    if (inline.length > 0) {
      snippets.add(inline);
    }
  }

  for (const rawLine of sanitized.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length > 0 && INLINE_TECHNICAL_LINE_PATTERNS.some((pattern) => pattern.test(line))) {
      snippets.add(line);
    }
  }

  return Array.from(snippets).join('\n');
}

export function analyzeRustAst(text: string | null): RustAstFindings {
  const empty: RustAstFindings = {
    codeBlocksCount: 0,
    hasAccountAttribute: false,
    hasSeedsDerivation: false,
    hasBumpReference: false,
    hasInitIfNeeded: false,
    hasSignerOrCpi: false,
    hasPanicOrUnwrap: false,
    structuralTags: [],
  };

  if (!text) return empty;

  const blocks = extractCodeBlocks(text);
  const hasCodeBlocks = blocks.length > 0;
  const code = hasCodeBlocks
    ? blocks
        .filter((snippet) => snippet.trim().length > 0)
        .map(cleanCode)
        .join('\n')
    : extractInlineTechnicalSnippets(text);

  if (!code.trim()) {
    return {
      ...empty,
      codeBlocksCount: blocks.length,
    };
  }

  const hasAccountAttribute = /#\[\s*account\s*\(/.test(code);
  const hasSeedsDerivation = /\bseeds\s*=\s*&?\s*\[|\bseeds\s+constraints?\b/i.test(code);
  const hasBumpReference = /\bbump\b|\bctx\.bumps\b/.test(code);
  const hasInitIfNeeded = /\binit_if_needed\b/.test(code);
  const hasSignerOrCpi = /\b(Signer|AccountInfo|invoke_signed|CpiContext)\b/.test(code);
  const hasPanicOrUnwrap = hasCodeBlocks
    ? /\b(panic\s*!|unwrap\s*\(|expect\s*\()/.test(code)
    : /\bpanic\s*!|\b(?:unwrap|expect)\b/.test(code);

  const structuralTags: string[] = [];
  if (hasAccountAttribute) structuralTags.push('AST_ANCHOR_ACCOUNT_ATTR');
  if (hasSeedsDerivation) structuralTags.push('AST_PDA_SEEDS');
  if (hasBumpReference) structuralTags.push('AST_PDA_BUMP');
  if (hasInitIfNeeded) structuralTags.push('AST_INIT_IF_NEEDED');
  if (hasSignerOrCpi) structuralTags.push('AST_SIGNER_OR_CPI');
  if (hasPanicOrUnwrap) structuralTags.push('AST_PANIC_OR_UNWRAP');

  return {
    codeBlocksCount: blocks.length,
    hasAccountAttribute,
    hasSeedsDerivation,
    hasBumpReference,
    hasInitIfNeeded,
    hasSignerOrCpi,
    hasPanicOrUnwrap,
    structuralTags,
  };
}
