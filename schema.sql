-- Se o pgvector estiver instalado e quiseres usar embeddings depois, descomenta a linha abaixo:
-- CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS security_signals (
    id SERIAL PRIMARY KEY,
    github_issue_id BIGINT UNIQUE NOT NULL,
    repo_full_name TEXT NOT NULL,
    title TEXT NOT NULL,
    html_url TEXT NOT NULL,
    category TEXT NOT NULL,
    matched_signals TEXT[] NOT NULL,
    raw_snippet TEXT NOT NULL,
    issue_created_at TIMESTAMPTZ NOT NULL,
    collected_at TIMESTAMPTZ DEFAULT NOW(),
    is_true_positive BOOLEAN DEFAULT NULL,
    reproduction_test_path TEXT DEFAULT NULL,
    ast_tags TEXT[] NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_signals_category ON security_signals(category);

CREATE TABLE IF NOT EXISTS verified_fixes (
    id SERIAL PRIMARY KEY,
    category TEXT NOT NULL,
    ast_tags TEXT[] NOT NULL DEFAULT '{}',
    fix_pattern_summary TEXT NOT NULL,
    fix_code_snippet TEXT NOT NULL,
    verified_in_repo TEXT NOT NULL,
    test_verification_output TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (verified_in_repo, category, fix_pattern_summary)
);

CREATE INDEX IF NOT EXISTS idx_verified_fixes_category ON verified_fixes(category);
CREATE INDEX IF NOT EXISTS idx_verified_fixes_ast_tags ON verified_fixes USING GIN(ast_tags);

-- Fila de aprovação humana usada por src/fix-approval.ts (antes fora do
-- schema versionado; declarado aqui e na migration 003).
CREATE TABLE IF NOT EXISTS pending_fixes (
    id SERIAL PRIMARY KEY,
    category TEXT NOT NULL,
    ast_tags TEXT[] NOT NULL DEFAULT '{}',
    fix_pattern_summary TEXT NOT NULL,
    fix_code_snippet TEXT NOT NULL,
    verified_in_repo TEXT NOT NULL,
    test_command TEXT NOT NULL DEFAULT 'npm test',
    test_verification_output TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reviewed_at TIMESTAMPTZ DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_pending_fixes_status ON pending_fixes(status);
