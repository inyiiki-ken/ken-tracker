const { version } = require("./package.json");

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Produce a self-contained server bundle (.next/standalone) so the desktop
  // (Electron) build can run the app locally without the full node_modules.
  output: "standalone",
  // The version this build was made from (release.bat bumps it before
  // building), shown in the header and compared across devices.
  env: { NEXT_PUBLIC_APP_VERSION: version },
};
module.exports = nextConfig;
