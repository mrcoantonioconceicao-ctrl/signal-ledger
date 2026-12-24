// Análise estrutural de código Rust/Anchor com AST real (tree-sitter).
//
// Antes: ~20 regex sobre texto cru (comentário/string precisavam ser
// "limpos" na mão, prosa contava como código, atributo multilinha escapava).
// Agora: parser de verdade, versões fixadas no package.json
// (tree-sitter 0.22.4 + tree-sitter-rust 0.24.0 — o par compatível; o
// tree-sitter-rust 0.24 declara peerOptional tree-sitter ^0.22.1).
//
// Determinismo: mesma entrada -> mesma árvore -> mesmas tags e mesmo
// hash canônico. A serialização canônica ignora posições, comentários e
// formatação: reformatar o código não muda o hash; mudar a estrutura, sim.
//
// O que conta como código: blocos cercados (```) e trechos inline entre
// crases. Menção em prosa ("seeds constraint", "unwrap") NÃO gera tag —
// divergência intencional em relação à versão regex, documentada nos testes.

import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

export const PARSER_VERSION = 'tree-sitter@0.22.4+tree-sitter-rust@0.24.0';

export interface RustAstFindings {
  codeBlocksCount: number;
  hasAccountAttribute: boolean;
  hasSeedsDerivation: boolean;
  hasBumpReference: boolean;
  hasInitIfNeeded: boolean;
  hasSignerOrCpi: boolean;
  hasPanicOrUnwrap: boolean;
  structuralTags: string[];
  parserVersion: string;
  canonicalAstHash: string | null;
  parseErrorCount: number;
}

interface SyntaxNode {
  type: string;
  text: string;
  isNamed: boolean;
  childCount: number;
  child(index: number): SyntaxNode | null;
  namedChildCount: number;
  namedChild(index: number): SyntaxNode | null;
  childForFieldName(name: string): SyntaxNode | null;
}
interface ParserInstance {
  setLanguage(language: unknown): void;
  parse(input: string): { rootNode: SyntaxNode };
}

const require = createRequire(import.meta.url);
const ParserCtor = require('tree-sitter') as new () => ParserInstance;
const RustLanguage = require('tree-sitter-rust') as unknown;

let sharedParser: ParserInstance | null = null;
function parser(): ParserInstance {
  if (!sharedParser) {
    sharedParser = new ParserCtor();
    sharedParser.setLanguage(RustLanguage);
  }
  return sharedParser;
}

export function extractCodeBlocks(text: string): string[] {
  const blocks: string[] = [];
  let inside = false;
  let current: string[] = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line.trimStart().startsWith('```')) {
      if (inside) {
        const block = current.join('\n');
        if (block.trim().length > 0) blocks.push(block);
        current = [];
        inside = false;
      } else {
        inside = true;
      }
    } else if (inside) {
      current.push(line);
    }
  }
  return blocks;
}

export function extractInlineCode(text: string): string[] {
  const snippets: string[] = [];
  const seen = new Set<string>();
  let insideFence = false;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line.trimStart().startsWith('```')) {
      insideFence = !insideFence;
      continue;
    }
    if (insideFence) continue;
    let i = 0;
    while (i < line.length) {
      const open = line.indexOf('`', i);
      if (open === -1) break;
      const close = line.indexOf('`', open + 1);
      if (close === -1) break;
      const snippet = line.slice(open + 1, close).trim();
      if (snippet.length >= 2 && snippet.length <= 240 && !seen.has(snippet)) {
        seen.add(snippet);
        snippets.push(snippet);
      }
      i = close + 1;
    }
  }
  return snippets;
}

const COMMENT_TYPES = new Set(['line_comment', 'block_comment']);
const LEAF_TEXT_TYPES = new Set([
  'identifier',
  'type_identifier',
  'field_identifier',
  'primitive_type',
  'mutable_specifier',
  'visibility_modifier',
  'integer_literal',
  'boolean_literal',
]);

export function canonicalizeAst(node: SyntaxNode): string {
  if (COMMENT_TYPES.has(node.type)) return '';
  const parts: string[] = [];
  for (let i = 0; i < node.namedChildCount; i += 1) {
    const child = node.namedChild(i);
    if (!child) continue;
    const rendered = canonicalizeAst(child);
    if (rendered.length > 0) parts.push(rendered);
  }
  const leaf = LEAF_TEXT_TYPES.has(node.type) ? ` ${node.text}` : '';
  return parts.length > 0
    ? `(${node.type}${leaf} ${parts.join(' ')})`
    : `(${node.type}${leaf})`;
}

export function canonicalAstHashOf(code: string): string {
  const canonical = canonicalizeAst(parser().parse(code).rootNode);
  return createHash('sha256').update(`${PARSER_VERSION}\n${canonical}`).digest('hex');
}

interface Accumulator {
  hasAccountAttribute: boolean;
  hasSeedsDerivation: boolean;
  hasBumpReference: boolean;
  hasInitIfNeeded: boolean;
  hasSignerOrCpi: boolean;
  hasPanicOrUnwrap: boolean;
  parseErrorCount: number;
}

function children(node: SyntaxNode): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i);
    if (child) out.push(child);
  }
  return out;
}

function attributeTokens(node: SyntaxNode, acc: Accumulator): void {
  const named = children(node).filter((c) => c.isNamed);
  if (named[0]?.text === 'account') acc.hasAccountAttribute = true;
  const walkTokens = (n: SyntaxNode): void => {
    const kids = children(n);
    for (let i = 0; i < kids.length; i += 1) {
      const kid = kids[i];
      if (kid.type === 'identifier') {
        if (kid.text === 'seeds' && kids[i + 1]?.type === '=') acc.hasSeedsDerivation = true;
        if (kid.text === 'bump' || kid.text === 'bumps') acc.hasBumpReference = true;
        if (kid.text === 'init_if_needed') acc.hasInitIfNeeded = true;
      }
      walkTokens(kid);
    }
  };
  for (const part of named.slice(1)) walkTokens(part);
}

function visit(node: SyntaxNode, acc: Accumulator): void {
  if (COMMENT_TYPES.has(node.type)) return;
  if (node.type === 'ERROR' || node.type.startsWith('MISSING')) acc.parseErrorCount += 1;

  switch (node.type) {
    case 'attribute':
      attributeTokens(node, acc);
      break;
    case 'type_identifier':
      if (node.text === 'Signer' || node.text === 'AccountInfo' || node.text === 'CpiContext') {
        acc.hasSignerOrCpi = true;
      }
      break;
    case 'identifier':
      if (node.text === 'invoke_signed' || node.text === 'Signer' ||
          node.text === 'AccountInfo' || node.text === 'CpiContext') {
        acc.hasSignerOrCpi = true;
      }
      if (node.text === 'bump' || node.text === 'bumps') acc.hasBumpReference = true;
      break;
    case 'field_identifier':
      if (node.text === 'bump' || node.text === 'bumps') acc.hasBumpReference = true;
      break;
    case 'macro_invocation': {
      const macro = node.childForFieldName('macro');
      if (macro?.text === 'panic') acc.hasPanicOrUnwrap = true;
      break;
    }
    case 'call_expression': {
      const fn = node.childForFieldName('function');
      if (fn?.type === 'field_expression') {
        const field = fn.childForFieldName('field');
        if (field?.text === 'unwrap' || field?.text === 'expect') acc.hasPanicOrUnwrap = true;
      } else if (fn?.type === 'identifier') {
        if (fn.text === 'unwrap' || fn.text === 'expect') acc.hasPanicOrUnwrap = true;
        if (fn.text === 'invoke_signed') acc.hasSignerOrCpi = true;
      }
      break;
    }
    case 'assignment_expression': {
      const left = node.childForFieldName('left');
      if (left?.type === 'identifier' && left.text === 'seeds') acc.hasSeedsDerivation = true;
      break;
    }
    default:
      break;
  }

  for (const child of children(node)) visit(child, acc);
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
    parserVersion: PARSER_VERSION,
    canonicalAstHash: null,
    parseErrorCount: 0,
  };
  if (!text) return empty;

  const blocks = extractCodeBlocks(text);
  const sources = blocks.length > 0 ? blocks : extractInlineCode(text);
  if (sources.length === 0) return { ...empty, codeBlocksCount: blocks.length };

  const acc: Accumulator = {
    hasAccountAttribute: false,
    hasSeedsDerivation: false,
    hasBumpReference: false,
    hasInitIfNeeded: false,
    hasSignerOrCpi: false,
    hasPanicOrUnwrap: false,
    parseErrorCount: 0,
  };
  const canonicalParts: string[] = [];
  for (const source of sources) {
    const tree = parser().parse(source);
    visit(tree.rootNode, acc);
    canonicalParts.push(canonicalizeAst(tree.rootNode));
  }

  const structuralTags: string[] = [];
  if (acc.hasAccountAttribute) structuralTags.push('AST_ANCHOR_ACCOUNT_ATTR');
  if (acc.hasSeedsDerivation) structuralTags.push('AST_PDA_SEEDS');
  if (acc.hasBumpReference) structuralTags.push('AST_PDA_BUMP');
  if (acc.hasInitIfNeeded) structuralTags.push('AST_INIT_IF_NEEDED');
  if (acc.hasSignerOrCpi) structuralTags.push('AST_SIGNER_OR_CPI');
  if (acc.hasPanicOrUnwrap) structuralTags.push('AST_PANIC_OR_UNWRAP');

  return {
    codeBlocksCount: blocks.length,
    hasAccountAttribute: acc.hasAccountAttribute,
    hasSeedsDerivation: acc.hasSeedsDerivation,
    hasBumpReference: acc.hasBumpReference,
    hasInitIfNeeded: acc.hasInitIfNeeded,
    hasSignerOrCpi: acc.hasSignerOrCpi,
    hasPanicOrUnwrap: acc.hasPanicOrUnwrap,
    structuralTags,
    parserVersion: PARSER_VERSION,
    canonicalAstHash: createHash('sha256')
      .update(`${PARSER_VERSION}\n${canonicalParts.join('\n')}`)
      .digest('hex'),
    parseErrorCount: acc.parseErrorCount,
  };
}
