import { defineWranglerConfig } from "wrangler/experimental-config";

// Wrangler bundles the Worker for `cf`; everything about the deployment is in cloudflare.config.ts.
export default defineWranglerConfig({
	assetsDirectory: "../web/dist",
	types: { generate: false },
});
