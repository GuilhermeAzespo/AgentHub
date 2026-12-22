/** @type {import('next').NextConfig} */
const nextConfig = {
  // Gera .next/standalone com um server.js mínimo: é o que roda na imagem Docker / Easypanel.
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;
