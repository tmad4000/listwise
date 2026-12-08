CREATE TABLE IF NOT EXISTS listwise.lists (
 owner text NOT NULL, slug text NOT NULL, meta jsonb NOT NULL,
 content text NOT NULL, PRIMARY KEY(owner,slug),
 CHECK (meta->>'visibility' IN ('public','private','unlisted') AND meta ? 'visibility')
);
CREATE TABLE IF NOT EXISTS listwise.users (
 username text PRIMARY KEY, display_name text NOT NULL, sample boolean NOT NULL,
 created_at text NOT NULL, issuer text, subject text, UNIQUE(issuer,subject),
 CHECK ((issuer IS NULL)=(subject IS NULL)), CHECK (NOT sample OR subject IS NULL)
);
