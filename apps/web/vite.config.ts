import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vite";

const server = process.env.SERVER_URL ?? "http://localhost:8787";

export default defineConfig({
	plugins: [solid()],
	// The server compares Origin with Host, so the proxy must keep the original Host.
	server: { port: 5173, proxy: { "/api": { target: server, changeOrigin: false, ws: true } } },
	worker: { format: "es" },
	optimizeDeps: { exclude: ["@ironcalc/wasm", "@peculiarnewbie/sheet-xlsx"] },
});
