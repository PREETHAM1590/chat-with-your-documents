// Backstop against duplicate chunk sets for one version (e.g. two deliveries of the same job
// both activating). The ingest claim/activation logic should make this unreachable.
export const sql = /* sql */ `
ALTER TABLE chunks ADD CONSTRAINT chunks_version_ord_key UNIQUE (version_id, ord);
`;
