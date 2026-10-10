// Transport bounds allow the full frozen task quota in one chunked import.
export const ASSET_QUOTA_BYTES = 500_000_000;
export const MAX_BASE64_CHUNK_BYTES = 32 * 1024 * 1024;
export const MAX_JSON_INPUT_BYTES = Math.ceil(ASSET_QUOTA_BYTES / 3) * 4 + 32 * 1024 * 1024;
export const MAX_JSON_DEPTH = 128;
