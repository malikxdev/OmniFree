import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Public aliases: clients point at /v1/* (OpenAI), /v1beta/* (Gemini) and /mcp.
  // Dashboard APIs stay on /api/*.
  async rewrites() {
    return [
      { source: "/v1/:path*", destination: "/api/v1/:path*" },
      { source: "/v1beta/:path*", destination: "/api/v1beta/:path*" },
      { source: "/mcp", destination: "/api/mcp" },
    ];
  },
};

export default nextConfig;
