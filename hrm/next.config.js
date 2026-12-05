/** @type {import('next').NextConfig} */
const nextConfig = {
  // This app serves no images through next/image, so the image optimizer is
  // switched off. That removes the /_next/image endpoint, which is reachable
  // without a login and is the subject of several Next.js security advisories.
  images: { unoptimized: true },
}
module.exports = nextConfig
