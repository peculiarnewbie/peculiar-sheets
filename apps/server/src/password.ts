import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

// OWASP's scrypt setting for 16 MB, so sign-ins fit comfortably in a Durable Object.
const COST = { N: 2 ** 14, r: 8, p: 5 };
const LENGTH = 32;

function derive(password: string, salt: Buffer, cost: typeof COST): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		scrypt(password.normalize("NFKC"), salt, LENGTH, cost, (error, key) =>
			error ? reject(error) : resolve(key),
		);
	});
}

export async function hashPassword(password: string): Promise<string> {
	const salt = randomBytes(16);
	const key = await derive(password, salt, COST);
	const { N, r, p } = COST;
	return ["scrypt", N, r, p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
	const [, N, r, p, salt, key] = stored.split("$");
	if (!salt || !key) throw new Error("Unreadable password hash");
	const cost = { N: Number(N), r: Number(r), p: Number(p) };
	const actual = await derive(password, Buffer.from(salt, "base64"), cost);
	return timingSafeEqual(actual, Buffer.from(key, "base64"));
}
