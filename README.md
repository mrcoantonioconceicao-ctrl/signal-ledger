# SignalLedger

Motor determinístico de análise estática (AST), auditoria de segurança em Rust/Anchor e fluxo automatizado de preparação de Pull Requests com aprovação humana obrigatória (Human-in-the-Loop).

## Visão Geral e Filosofia Operacional

O SignalLedger opera sobre código-fonte real, validações locais e persistência relacional auditável no PostgreSQL, mantendo a revisão final e o merge sob controle humano.

## Arquitetura e Componentes

- src/repo-scanner.ts: varredura recursiva de arquivos .rs e cruzamento AST com verified_fixes.
- src/fix-approval.ts: fila de rascunhos (pending_fixes) e promoção humana para verified_fixes.
- src/pr-workflow.ts: verificação local, criação de branch, commit, push e abertura de PR via API do GitHub.
- package.json: scripts scan:repo, fix:stage, fix:list, fix:approve, fix:reject e pr:prepare.

## Comandos Principais

    npm run scan:repo -- /caminho/do/repositorio
    npm run fix:list
    npm run fix:approve -- <id>
    npm run pr:prepare -- --repo-dir /caminho/repo --branch fix/nome --title "fix: titulo" --cmd "cargo test" --base main

## AST real, sem regex (2026-12-24)

A análise estrutural usa **tree-sitter com gramática Rust** (versões fixadas:
`tree-sitter@0.22.4` + `tree-sitter-rust@0.24.0`), não regex sobre texto.
Tags (`AST_PDA_SEEDS`, `AST_PDA_BUMP` etc.) vêm de nós da árvore: atributo
`#[account(...)]`, tipos `Signer`/`AccountInfo`/`CpiContext`, chamadas
`invoke_signed`, `unwrap`/`expect` e macro `panic!`. Comentário e string não
geram tag; atributo multilinha é detectado; menção em prosa, não — só código
em bloco cercado ou entre crases conta.

Cada análise traz `parserVersion`, `parseErrorCount` e `canonicalAstHash`
(SHA-256 da serialização canônica da AST, sem posições/comentários/formatação:
reformatar não muda o hash, mudar a estrutura muda).

O filtro de issues (prosa, não código) usa tokenização determinística de
palavras (`src/text-tokens.ts`); `matched_signals` guarda nomes estáveis de
sinal (`code_fence`, `constraint_error`, `seeds_or_bump` etc.), não mais a
fonte das regex antigas. Um teste de regressão (`src/no-regex.test.ts`)
impede regex de voltar ao código de produção.
