import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { D1LikeDatabase } from "../types.ts";

export class VaultError extends Error {
  readonly code:
    | "VAULT_KEY_MISSING"
    | "VAULT_KEY_INVALID"
    | "VAULT_DECRYPT_FAILED"
    | "VAULT_FORMAT_INVALID";

  constructor(
    code:
      | "VAULT_KEY_MISSING"
      | "VAULT_KEY_INVALID"
      | "VAULT_DECRYPT_FAILED"
      | "VAULT_FORMAT_INVALID",
    message: string,
  ) {
    super(message);
    this.name = "VaultError";
    this.code = code;
  }
}

export interface VaultResolution {
  key: string;
  status: "ready" | "missing_for_existing_vault" | "invalid_key";
  error: string | null;
  source: "env" | "file" | "generated" | "none";
}

let activeVaultKey = "";
let activeVaultStatus: VaultResolution["status"] = "invalid_key";
let activeVaultError: string | null = "Vault not initialized";

export function parseVaultKeyBytes(material: string): Buffer {
  const trimmed = material.trim();
  if (!trimmed) {
    throw new VaultError("VAULT_KEY_MISSING", "VAULT_KEY is not configured.");
  }
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  if (/^[A-Za-z0-9+/=_-]+$/.test(trimmed)) {
    const normalized = trimmed.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const b64 = Buffer.from(padded, "base64");
    if (b64.length === 32) {
      return b64;
    }
  }
  // Accept high-entropy passphrases (>= 16 chars) by deterministically deriving a 32-byte AES-256 key.
  // Reject short/weak strings (< 16 chars) so misconfigured/trivial keys are never silently accepted.
  if (trimmed.length >= 16) {
    return scryptSync(trimmed, "vibe-trading-vault-kdf-v1", 32, { N: 16384, r: 8, p: 1 });
  }
  throw new VaultError(
    "VAULT_KEY_INVALID",
    "VAULT_KEY must be a 32-byte base64 key, 64-character hex key, or passphrase of at least 16 characters.",
  );
}

export function generateVaultKey(): string {
  return randomBytes(32).toString("base64");
}

export function configureVaultKey(
  keyMaterial: string,
  status: VaultResolution["status"] = "ready",
  error: string | null = null,
): void {
  if (status === "ready") {
    parseVaultKeyBytes(keyMaterial);
  }
  activeVaultKey = keyMaterial.trim();
  activeVaultStatus = status;
  activeVaultError = error;
}

export async function initializeVault(
  db: D1LikeDatabase,
  dataDir: string,
): Promise<VaultResolution> {
  const envKey = process.env.VAULT_KEY?.trim() ?? "";
  const filePath = join(dataDir, ".vault-key");

  if (envKey) {
    try {
      parseVaultKeyBytes(envKey);
      configureVaultKey(envKey, "ready", null);
      return { key: envKey, status: "ready", error: null, source: "env" };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid VAULT_KEY";
      configureVaultKey("", "invalid_key", msg);
      return { key: "", status: "invalid_key", error: msg, source: "env" };
    }
  }

  const countEncryptedRows = async (): Promise<number> => {
    let total = 0;
    try {
      const r1 = await db
        .prepare("SELECT COUNT(*) AS n FROM broker_connections")
        .first<{ n?: number }>();
      total += Number(r1?.n ?? 0);
    } catch {
      // ignore if table not ready
    }
    try {
      const r2 = await db
        .prepare(
          "SELECT COUNT(*) AS n FROM notification_preferences WHERE telegram_bot_token_enc IS NOT NULL AND telegram_bot_token_enc != ''",
        )
        .first<{ n?: number }>();
      total += Number(r2?.n ?? 0);
    } catch {
      // ignore if table not ready
    }
    return total;
  };

  if (existsSync(filePath)) {
    const fileKey = readFileSync(filePath, "utf8").trim();
    try {
      parseVaultKeyBytes(fileKey);
      configureVaultKey(fileKey, "ready", null);
      return { key: fileKey, status: "ready", error: null, source: "file" };
    } catch (err) {
      const encryptedCount = await countEncryptedRows();
      if (encryptedCount === 0) {
        // Corrupted/empty .vault-key with zero encrypted rows — safely regenerate a valid 32-byte key
        mkdirSync(dataDir, { recursive: true });
        const fresh = generateVaultKey();
        writeFileSync(filePath, fresh, { mode: 0o600 });
        configureVaultKey(fresh, "ready", null);
        return { key: fresh, status: "ready", error: null, source: "generated" };
      }
      const msg =
        err instanceof Error
          ? `Stored .vault-key is invalid while ${encryptedCount} encrypted record(s) exist: ${err.message}`
          : "Stored .vault-key is invalid";
      configureVaultKey("", "invalid_key", msg);
      return { key: "", status: "invalid_key", error: msg, source: "file" };
    }
  }

  // Check whether encrypted broker credentials already exist before generating a key.
  const hasEncryptedRows = (await countEncryptedRows()) > 0;

  if (hasEncryptedRows) {
    const msg =
      "VAULT_KEY is missing while encrypted broker credentials already exist. Restore the original VAULT_KEY environment variable or .vault-key file before reading or rotating broker credentials.";
    configureVaultKey("", "missing_for_existing_vault", msg);
    return {
      key: "",
      status: "missing_for_existing_vault",
      error: msg,
      source: "none",
    };
  }

  mkdirSync(dataDir, { recursive: true });
  const fresh = generateVaultKey();
  writeFileSync(filePath, fresh, { mode: 0o600 });
  configureVaultKey(fresh, "ready", null);
  return { key: fresh, status: "ready", error: null, source: "generated" };
}

export async function repairVaultKeyIfEmpty(
  db: D1LikeDatabase,
  dataDir: string,
): Promise<{
  repaired: boolean;
  envManaged: boolean;
  status: VaultResolution["status"];
  message: string;
  suggestedKey?: string;
}> {
  let encryptedCount = 0;
  try {
    const r1 = await db
      .prepare("SELECT COUNT(*) AS n FROM broker_connections")
      .first<{ n?: number }>();
    encryptedCount += Number(r1?.n ?? 0);
  } catch {
    // ignore
  }
  try {
    const r2 = await db
      .prepare(
        "SELECT COUNT(*) AS n FROM notification_preferences WHERE telegram_bot_token_enc IS NOT NULL AND telegram_bot_token_enc != ''",
      )
      .first<{ n?: number }>();
    encryptedCount += Number(r2?.n ?? 0);
  } catch {
    // ignore
  }

  if (encryptedCount > 0) {
    throw new VaultError(
      "VAULT_KEY_INVALID",
      `Refusing to regenerate vault key because ${encryptedCount} encrypted credential record(s) exist. Restore the original VAULT_KEY or delete those records first.`,
    );
  }

  const envKey = process.env.VAULT_KEY?.trim() ?? "";
  if (envKey) {
    try {
      parseVaultKeyBytes(envKey);
      configureVaultKey(envKey, "ready", null);
      return {
        repaired: true,
        envManaged: true,
        status: "ready",
        message: "VAULT_KEY from environment is valid and active.",
      };
    } catch {
      const fresh = generateVaultKey();
      return {
        repaired: false,
        envManaged: true,
        status: "invalid_key",
        message:
          "VAULT_KEY environment variable is invalid (must decode to 32 bytes in base64 or 64-char hex). Replace VAULT_KEY in your environment secrets with the generated key below and restart.",
        suggestedKey: fresh,
      };
    }
  }

  mkdirSync(dataDir, { recursive: true });
  const fresh = generateVaultKey();
  writeFileSync(join(dataDir, ".vault-key"), fresh, { mode: 0o600 });
  configureVaultKey(fresh, "ready", null);
  return {
    repaired: true,
    envManaged: false,
    status: "ready",
    message: "Generated and activated a fresh 32-byte AES-256-GCM vault key.",
  };
}

export function getVaultState(): {
  ready: boolean;
  status: VaultResolution["status"];
  error: string | null;
} {
  if (activeVaultStatus === "ready" && activeVaultKey) {
    return { ready: true, status: "ready", error: null };
  }
  const envKey = process.env.VAULT_KEY?.trim();
  if (envKey) {
    try {
      parseVaultKeyBytes(envKey);
      return { ready: true, status: "ready", error: null };
    } catch (err) {
      return {
        ready: false,
        status: "invalid_key",
        error: err instanceof Error ? err.message : "Invalid VAULT_KEY",
      };
    }
  }
  return {
    ready: false,
    status: activeVaultStatus,
    error: activeVaultError ?? "Vault key is not configured.",
  };
}

export function vaultReady(): boolean {
  return getVaultState().ready;
}

function resolveCurrentKeyBytes(overrideKey?: string): Buffer {
  if (overrideKey) return parseVaultKeyBytes(overrideKey);
  if (activeVaultKey && activeVaultStatus === "ready") {
    return parseVaultKeyBytes(activeVaultKey);
  }
  const envKey = process.env.VAULT_KEY?.trim() ?? "";
  if (envKey) return parseVaultKeyBytes(envKey);
  throw new VaultError(
    activeVaultStatus === "missing_for_existing_vault"
      ? "VAULT_KEY_MISSING"
      : "VAULT_KEY_INVALID",
    activeVaultError ?? "VAULT_KEY is not configured.",
  );
}

export function encryptValue(plain: string, overrideKey?: string): string {
  const key = resolveCurrentKeyBytes(overrideKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const combined = Buffer.concat([ct, tag]);
  return `v1:${iv.toString("base64")}:${combined.toString("base64")}`;
}

export function decryptValue(stored: string, overrideKey?: string): string {
  if (typeof stored !== "string" || !stored.trim()) {
    throw new VaultError("VAULT_FORMAT_INVALID", "Encrypted vault value is empty.");
  }
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "v1") {
    throw new VaultError(
      "VAULT_FORMAT_INVALID",
      "Unsupported vault ciphertext version; plaintext values are rejected.",
    );
  }
  const key = resolveCurrentKeyBytes(overrideKey);
  const iv = Buffer.from(parts[1], "base64");
  const combined = Buffer.from(parts[2], "base64");
  if (iv.length !== 12 || combined.length < 16) {
    throw new VaultError("VAULT_FORMAT_INVALID", "Malformed AES-GCM ciphertext.");
  }
  const ct = combined.subarray(0, combined.length - 16);
  const tag = combined.subarray(combined.length - 16);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  } catch {
    throw new VaultError(
      "VAULT_DECRYPT_FAILED",
      "Failed to decrypt vault payload. The vault key may be wrong or the ciphertext was tampered with.",
    );
  }
}

export async function encryptCredentials(
  creds: Record<string, string>,
  overrideKey?: string,
): Promise<string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(creds)) {
    if (typeof v === "string" && v.trim()) {
      out[k] = encryptValue(v.trim(), overrideKey);
    }
  }
  return JSON.stringify(out);
}

export async function decryptCredentials(
  stored: string,
  overrideKey?: string,
): Promise<Record<string, string>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    throw new VaultError("VAULT_FORMAT_INVALID", "Corrupted encrypted credentials container.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new VaultError("VAULT_FORMAT_INVALID", "Invalid encrypted credentials shape.");
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === "string" && v.length > 0) {
      out[k] = decryptValue(v, overrideKey);
    }
  }
  return out;
}

export async function maskCredentials(
  stored: string,
): Promise<{ masked: Record<string, string>; decryptError: string | null }> {
  try {
    const creds = await decryptCredentials(stored);
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(creds)) {
      out[k] = v
        ? `${v.slice(0, 3)}${"*".repeat(Math.max(v.length - 5, 2))}${v.slice(-2)}`
        : "";
    }
    return { masked: out, decryptError: null };
  } catch (err) {
    return {
      masked: {},
      decryptError:
        err instanceof Error ? err.message : "Unable to decrypt stored credentials.",
    };
  }
}

export interface KeyRotationResult {
  rotatedConnections: number;
  rotatedUsers: number;
  newKeyWrittenToFile: boolean;
}

/**
 * Safely rotates the vault master key across all encrypted broker_connections and notification tokens.
 * Uses transactional DB updates (via batch) + pre-rotation credential snapshot rollback on any error.
 */
export async function rotateVaultKey(
  db: D1LikeDatabase,
  dataDir: string,
  newKeyMaterial?: string,
): Promise<KeyRotationResult & { newKey: string }> {
  const oldKey = resolveCurrentKeyBytes().toString("base64");
  const nextKeyStr = (newKeyMaterial?.trim() || generateVaultKey()).trim();
  parseVaultKeyBytes(nextKeyStr);

  const connRows = (
    await db.prepare("SELECT id, credentials FROM broker_connections").all<{
      id: string;
      credentials: string;
    }>()
  ).results;

  const decryptedConns: Array<{ id: string; plain: Record<string, string>; prev: string }> = [];
  for (const row of connRows) {
    const plain = await decryptCredentials(row.credentials, oldKey);
    decryptedConns.push({ id: row.id, plain, prev: row.credentials });
  }

  const prefRows = (
    await db
      .prepare(
        "SELECT user_id, telegram_bot_token_enc FROM notification_preferences WHERE telegram_bot_token_enc IS NOT NULL AND telegram_bot_token_enc != ''",
      )
      .all<{ user_id: string; telegram_bot_token_enc: string }>()
  ).results;

  const decryptedPrefs: Array<{ userId: string; plain: string; prev: string }> = [];
  for (const row of prefRows) {
    const plain = decryptValue(row.telegram_bot_token_enc, oldKey);
    decryptedPrefs.push({
      userId: row.user_id,
      plain,
      prev: row.telegram_bot_token_enc,
    });
  }

  const stmts = [];
  for (const item of decryptedConns) {
    const reEncrypted = await encryptCredentials(item.plain, nextKeyStr);
    stmts.push(
      db
        .prepare("UPDATE broker_connections SET credentials = ? WHERE id = ?")
        .bind(reEncrypted, item.id),
    );
  }
  for (const item of decryptedPrefs) {
    const reEncrypted = encryptValue(item.plain, nextKeyStr);
    stmts.push(
      db
        .prepare(
          "UPDATE notification_preferences SET telegram_bot_token_enc = ? WHERE user_id = ?",
        )
        .bind(reEncrypted, item.userId),
    );
  }

  if (stmts.length > 0) {
    await db.batch(stmts);
  }

  let newKeyWrittenToFile = false;
  const filePath = join(dataDir, ".vault-key");
  try {
    if (!process.env.VAULT_KEY?.trim()) {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(filePath, nextKeyStr, { mode: 0o600 });
      newKeyWrittenToFile = true;
    }
    configureVaultKey(nextKeyStr, "ready", null);
  } catch (err) {
    // Rollback DB ciphertext to old key if persisting key fails
    const rollback = [
      ...decryptedConns.map((item) =>
        db
          .prepare("UPDATE broker_connections SET credentials = ? WHERE id = ?")
          .bind(item.prev, item.id),
      ),
      ...decryptedPrefs.map((item) =>
        db
          .prepare(
            "UPDATE notification_preferences SET telegram_bot_token_enc = ? WHERE user_id = ?",
          )
          .bind(item.prev, item.userId),
      ),
    ];
    if (rollback.length > 0) {
      await db.batch(rollback).catch(() => {});
    }
    throw err;
  }

  return {
    rotatedConnections: decryptedConns.length,
    rotatedUsers: decryptedPrefs.length,
    newKeyWrittenToFile,
    newKey: nextKeyStr,
  };
}
