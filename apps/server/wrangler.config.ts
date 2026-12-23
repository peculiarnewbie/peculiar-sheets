import { defineWranglerConfig } from "wrangler/experimental-config";

// Wrangler bundles the Worker for `cf`; everything about the deployment is in cloudflare.config.ts.
export default defineWranglerConfig({
	assetsDirectory: "../web/dist",
	// What runs inside a script's Worker is handed to it as text.
	build: {
		command: "pnpm run build:scripts",
		watchDir: ["src", "../../packages/sheet-script/src"],
	},
	types: { generate: false },
});
