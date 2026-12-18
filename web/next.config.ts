import type { NextConfig } from "next";

const config: NextConfig = {
  // @outcome/db ships TypeScript source.
  transpilePackages: ["@outcome/db", "@outcome/core"],
  serverExternalPackages: ["pg"],
};

export default config;
