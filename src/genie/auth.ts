import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import type { Pool } from "pg";

export function createWebAuth(pool: Pool, options: { baseURL: string; secret: string; trustedOrigins?: string[] }) {
  return betterAuth({
    appName: "Twiggy Genie",
    database: pool,
    ...options,
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
    },
    advanced: { cookiePrefix: "twiggy", database: { generateId: "uuid" } },
  });
}

export type WebAuth = ReturnType<typeof createWebAuth>;

export async function initializeAuth(auth: WebAuth) {
  const migrations = await getMigrations(auth.options);
  await migrations.runMigrations();
}

export async function localAuthSecret() {
  const directory = new URL("../../.local/", import.meta.url);
  const file = new URL("genie-auth-secret", directory);
  await mkdir(directory, { mode: 0o700, recursive: true });
  try {
    await writeFile(file, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
  }
  return (await readFile(file, "utf8")).trim();
}
