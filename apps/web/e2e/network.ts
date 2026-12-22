import { connect, createServer, type Socket } from "node:net";

/** Stands between a browser and the server, and fails the way real networks do. */
export interface Network {
	/** Open pages here instead of at the server to put them behind this network. */
	origin: string;
	/** Drop every connection, and refuse new ones until `restore`. */
	cut(): void;
	restore(): void;
	/**
	 * Lose what current connections carry, or only what the server sends, without
	 * closing them. New connections work, as after waking up on another network.
	 */
	strand(lost: "everything" | "replies"): void;
	dispose(): Promise<void>;
}

interface Connection {
	browser: Socket;
	server: Socket;
	lost?: "everything" | "replies";
}

export async function startNetwork(target: string): Promise<Network> {
	const port = Number(new URL(target).port);
	const connections = new Set<Connection>();
	let isCut = false;

	const proxy = createServer((browser) => {
		if (isCut) {
			browser.destroy();
			return;
		}
		const connection: Connection = { browser, server: connect(port, "localhost") };
		const { server } = connection;
		connections.add(connection);
		browser.on("data", (bytes) => {
			if (connection.lost !== "everything") server.write(bytes);
		});
		server.on("data", (bytes) => {
			if (!connection.lost) browser.write(bytes);
		});
		for (const [socket, other] of [
			[browser, server],
			[server, browser],
		] as const) {
			socket.on("error", () => socket.destroy());
			socket.on("close", () => {
				// A lost connection does not tell the other side that it is gone.
				if (connection.lost) return;
				connections.delete(connection);
				other.destroy();
			});
		}
	});
	await new Promise<void>((resolve) => proxy.listen(0, "localhost", resolve));
	const address = proxy.address();
	if (typeof address !== "object" || !address) throw new Error("The network has no port");

	const dropAll = () => {
		for (const { browser, server } of connections) {
			browser.destroy();
			server.destroy();
		}
		connections.clear();
	};
	return {
		origin: `http://localhost:${address.port}`,
		cut() {
			isCut = true;
			dropAll();
		},
		restore() {
			isCut = false;
		},
		strand(lost) {
			for (const connection of connections) connection.lost = lost;
		},
		async dispose() {
			dropAll();
			await new Promise((resolve) => proxy.close(resolve));
		},
	};
}
