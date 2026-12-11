import path from 'node:path';
import type { NextConfig } from 'next';

// Next rewrites are resolved when `next build` runs, so API_URL is a build-time value
// (the Docker build passes http://api:4000, the compose service name).
const API_URL = process.env.API_URL ?? 'http://localhost:4000';

const config: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: path.join(import.meta.dirname, '..', '..'),
  // The API streams chat answers as SSE; response compression would buffer the stream.
  compress: false,
  poweredByHeader: false,
  transpilePackages: ['@rag/shared'],
  experimental: {
    // Idle timeout for the proxied API socket (SSE sends a heartbeat every 15 s).
    proxyTimeout: 300_000,
    // Next buffers proxied request bodies and truncates them at 10 MB by default, which would break
    // uploads up to MAX_UPLOAD_MB (25 MB). The API enforces the real limit (413).
    proxyClientMaxBodySize: '64mb',
  },
  // The browser only ever talks to Next; /api/* is proxied to the API. Next's rewrite does not add the
  // peer address itself: forward-client-ip.cjs (preloaded into the server) sets X-Forwarded-For from the
  // TCP peer, and the API reads it via TRUST_PROXY=1.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_URL}/api/:path*` }];
  },
};

export default config;
