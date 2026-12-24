-- Declara pending_fixes, usada por src/fix-approval.ts e ausente do
-- schema versionado até aqui.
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
