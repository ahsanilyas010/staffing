/** @type {import('next').NextConfig} */
const nextConfig = {
  // This app serves no images through next/image, so the image optimizer is
  // switched off. That removes the /_next/image endpoint, which is reachable
  // without a login and is the subject of several Next.js security advisories.
  images: { unoptimized: true },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          // No other site may show this app in a frame and trick HR into clicking.
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          // Candidate links hold a private token, so never pass the full address on.
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ]
  },
  experimental: {
    // pdf-parse v2 bundles pdfjs-dist / @napi-rs/canvas which must stay external on Vercel
    serverComponentsExternalPackages: ['pdf-parse', '@napi-rs/canvas'],
  },
}
module.exports = nextConfig
