import type { NextConfig } from "next";

const config: NextConfig = {
  // @outcome/db ships TypeScript source.
  transpilePackages: ["@outcome/db"],
  serverExternalPackages: ["pg"],
};

export default config;
