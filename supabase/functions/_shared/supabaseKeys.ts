import type { EnvReader } from "./config.ts";

const runtimeEnv: EnvReader = name => Deno.env.get(name);

function namedKey(read: EnvReader, variable: string, prefix: string, name: string): string {
  // Never include the dictionary, key, or JSON parser error in an error message.
  const invalid = () => new Error("Invalid Supabase API key configuration: " + variable);
  if (!/^[A-Za-z0-9_-]+$/.test(name)) throw invalid();
  const raw = read(variable);
  if (!raw) throw invalid();
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw invalid(); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
      !Object.hasOwn(parsed, name)) throw invalid();
  const value = (parsed as Record<string, unknown>)[name];
  if (typeof value !== "string" || !value.startsWith(prefix) ||
      !/^[A-Za-z0-9_-]+$/.test(value.slice(prefix.length))) throw invalid();
  return value;
}

export function loadPublishableKey(read: EnvReader = runtimeEnv, name = "default"): string {
  return namedKey(read, "SUPABASE_PUBLISHABLE_KEYS", "sb_publishable_", name);
}
export function loadSecretKey(read: EnvReader = runtimeEnv, name = "default"): string {
  return namedKey(read, "SUPABASE_SECRET_KEYS", "sb_secret_", name);
}
export function loadSupabaseKeys(read: EnvReader = runtimeEnv) {
  return Object.freeze({ publishableKey: loadPublishableKey(read), secretKey: loadSecretKey(read) });
}
