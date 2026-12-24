// Tokenização determinística de texto, sem regex.
//
// Substitui os usos de regex que não são análise de código (filtro de
// issues, normalização de snippet, quebra de comando). Mesma entrada ->
// mesma saída, sempre: só varredura de caracteres e conjuntos fixos.

const WHITESPACE = new Set([' ', '\t', '\n', '\r', '\f', '\v']);

export function isWhitespace(ch: string): boolean {
  return WHITESPACE.has(ch);
}

/** Colapsa qualquer sequência de espaços em um único espaço. */
export function collapseWhitespace(text: string): string {
  let out = '';
  let inSpace = false;
  for (const ch of text) {
    if (isWhitespace(ch)) {
      if (!inSpace && out.length > 0) out += ' ';
      inSpace = true;
    } else {
      out += ch;
      inSpace = false;
    }
  }
  return out;
}

/** Quebra um comando simples ("cargo test --release") em argv, sem shell. */
export function splitCommand(cmd: string): string[] {
  const parts: string[] = [];
  let current = '';
  for (const ch of cmd.trim()) {
    if (isWhitespace(ch)) {
      if (current.length > 0) {
        parts.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) parts.push(current);
  return parts;
}

function isTokenChar(ch: string): boolean {
  return (
    (ch >= 'a' && ch <= 'z') ||
    (ch >= '0' && ch <= '9') ||
    ch === '_' ||
    ch === '-'
  );
}

/**
 * Tokens de palavra em minúsculas. Mantém `_` e `-` dentro do token para
 * preservar termos como `init_if_needed` e `zero-knowledge`.
 */
export function tokenizeWords(text: string): string[] {
  const tokens: string[] = [];
  let current = '';
  for (const rawCh of text) {
    const ch = rawCh.toLowerCase();
    if (isTokenChar(ch)) {
      current += ch;
    } else if (current.length > 0) {
      tokens.push(current);
      current = '';
    }
  }
  if (current.length > 0) tokens.push(current);
  // Hífen no início/fim não faz parte da palavra ("- solana -" -> "solana").
  return tokens
    .map((t) => {
      let start = 0;
      let end = t.length;
      while (start < end && t[start] === '-') start += 1;
      while (end > start && t[end - 1] === '-') end -= 1;
      return t.slice(start, end);
    })
    .filter((t) => t.length > 0);
}

/** Verdadeiro se a sequência de palavras aparece contígua nos tokens. */
export function containsPhrase(tokens: string[], phrase: string[]): boolean {
  if (phrase.length === 0 || phrase.length > tokens.length) return false;
  for (let i = 0; i + phrase.length <= tokens.length; i += 1) {
    let ok = true;
    for (let j = 0; j < phrase.length; j += 1) {
      if (tokens[i + j] !== phrase[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

/** Verdadeiro se `needle` aparece em `text` ignorando espaços ao redor de `=`. */
export function containsAssignment(text: string, name: string): boolean {
  const lower = text.toLowerCase();
  let idx = lower.indexOf(name);
  while (idx !== -1) {
    const before = idx === 0 ? ' ' : lower[idx - 1];
    let j = idx + name.length;
    while (j < lower.length && isWhitespace(lower[j])) j += 1;
    if (!isTokenChar(before) && lower[j] === '=') return true;
    idx = lower.indexOf(name, idx + 1);
  }
  return false;
}
