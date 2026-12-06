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
