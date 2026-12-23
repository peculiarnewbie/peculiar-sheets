import solid from "@solidjs/vite-plugin";
import { defineConfig, type Plugin } from "vite";

const server = process.env.SERVER_URL ?? "http://localhost:8787";

/** The page asks for the spreadsheet engine itself, so that it does not wait for the script. */
const preloadEngine: Plugin = {
	name: "preload-engine",
	transformIndexHtml(_html, { bundle }) {
		const file = Object.keys(bundle ?? {}).find((name) => /\/wasm_bg-.*\.wasm$/.test(name));
		if (!file) return [];
		return [
			{
				tag: "link",
				attrs: { rel: "preload", href: `/${file}`, as: "fetch", crossorigin: true },
				injectTo: "head",
			},
		];
	},
};

export default defineConfig({
	plugins: [solid(), preloadEngine],
	// The server compares Origin with Host, so the proxy must keep the original Host.
	server: { port: 5173, proxy: { "/api": { target: server, changeOrigin: false, ws: true } } },
	worker: { format: "es" },
	optimizeDeps: { exclude: ["@peculiarnewbie/ironcalc-wasm", "@peculiarnewbie/sheet-xlsx"] },
});
