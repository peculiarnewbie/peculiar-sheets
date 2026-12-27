import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "peculiar-sheets",
		entrypoint,
		compatibilityDate: "2026-12-15",
		compatibilityFlags: ["nodejs_compat"],
		assets: {
			// The Worker answers for paths without a file, see src/index.ts.
			notFoundHandling: "none",
			runWorkerFirst: ["/api/*"],
		},
		exports: {
			Directory: exports.durableObject({ storage: "sqlite" }),
			Room: exports.durableObject({ storage: "sqlite" }),
		},
		env: {
			ASSETS: bindings.assets(),
			SNAPSHOTS: bindings.r2({ name: "peculiar-sheets" }),
			// Runs people's scripts, each in a Worker of its own.
			SCRIPTS: bindings.workerLoader(),
			// "invite": people need an invite link. "open": anyone can create an account.
			SIGNUPS: bindings.text("invite"),
			// Proves that whoever creates the first account runs this deployment.
			SETUP_CODE: bindings.secret(),
		},
		observability: { enabled: true },
	},
});
