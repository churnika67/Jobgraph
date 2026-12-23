-- Resume-to-job matching with a small open-source sentence embedding model (see src/match/).
-- Vectors are 384 float32 values stored as bytes; scoring happens in the API process.
ALTER TABLE jobs ADD COLUMN embedding BYTEA;
ALTER TABLE jobs ADD COLUMN embedding_v INT;
ALTER TABLE users ADD COLUMN resume_chunks JSONB;
ALTER TABLE users ADD COLUMN resume_vectors BYTEA;
