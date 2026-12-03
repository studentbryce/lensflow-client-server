import { loadPublishableKey, loadSecretKey, loadSupabaseKeys } from "./supabaseKeys.ts";
import type { EnvReader } from "./config.ts";

// Synthetic credentials only. Tests never read the real process environment.
const PUBLIC_ENV = "SUPABASE_PUBLISHABLE_KEYS";
const SECRET_ENV = "SUPABASE_SECRET_KEYS";
const publicKey = "sb_publishable_" + "fixturePublic_123-abc";
const secretKey = "sb_secret_" + "fixtureSecret_456-def";

function equal(actual: unknown, expected: unknown) {
  // Do not print key values on assertion failures.
  if (actual !== expected) throw new Error("Unexpected test result.");
}
function fixture(overrides: Record<string, string | undefined> = {}): EnvReader {
  const env: Record<string, string | undefined> = {
    [PUBLIC_ENV]: JSON.stringify({ default: publicKey }),
    [SECRET_ENV]: JSON.stringify({ default: secretKey }),
    ...overrides,
  };
  return name => env[name];
}
function rejects(fn: () => unknown, variable: string) {
  let rejected = false;
  try {
    fn();
  } catch (error) {
    rejected = true;
    if (!(error instanceof Error)) throw new Error("Expected a configuration error.");
    // Exact equality also detects accidental leakage of raw JSON or credentials.
    equal(error.message, "Invalid Supabase API key configuration: " + variable);
  }
  equal(rejected, true);
}

Deno.test("default publishable key accepted", () => equal(loadPublishableKey(fixture()), publicKey));
Deno.test("default secret key accepted", () => equal(loadSecretKey(fixture()), secretKey));
Deno.test("combined key configuration accepted", () => {
  const keys = loadSupabaseKeys(fixture());
  equal(keys.publishableKey, publicKey);
  equal(keys.secretKey, secretKey);
});
Deno.test("combined key configuration is immutable", () => {
  const keys = loadSupabaseKeys(fixture());
  equal(Object.isFrozen(keys), true);
  equal(Reflect.set(keys, "secretKey", publicKey), false);
  equal(keys.secretKey, secretKey);
});
Deno.test("publishable loader does not need secret dictionary", () =>
  equal(loadPublishableKey(fixture({ [SECRET_ENV]: undefined })), publicKey));
Deno.test("secret loader does not need publishable dictionary", () =>
  equal(loadSecretKey(fixture({ [PUBLIC_ENV]: undefined })), secretKey));

for (const [variable, load, key, alternate] of [
  [PUBLIC_ENV, loadPublishableKey, publicKey, "sb_publishable_" + "fixtureAlternate"],
  [SECRET_ENV, loadSecretKey, secretKey, "sb_secret_" + "fixtureAlternate"],
] as const) {
  Deno.test(variable + " selects default among named keys", () =>
    equal(load(fixture({ [variable]: JSON.stringify({ another: alternate, default: key }) })), key));
  Deno.test(variable + " selects explicitly named key", () =>
    equal(load(fixture({ [variable]: JSON.stringify({ default: key, billing_v2: alternate }) }), "billing_v2"), alternate));
  Deno.test(variable + " accepts hyphenated key name", () =>
    equal(load(fixture({ [variable]: JSON.stringify({ "edge-v2": alternate }) }), "edge-v2"), alternate));
  Deno.test(variable + " rejects missing named key instead of falling back", () =>
    rejects(() => load(fixture(), "missing"), variable));
  Deno.test(variable + " rejects inherited toString property", () =>
    rejects(() => load(fixture(), "toString"), variable));
  Deno.test(variable + " rejects inherited constructor property", () =>
    rejects(() => load(fixture(), "constructor"), variable));
  Deno.test(variable + " rejects inherited prototype property", () =>
    rejects(() => load(fixture(), "__proto__"), variable));

  for (const name of ["", "with space", "key.name", "path/key", "name\n"]) {
    Deno.test(variable + " rejects invalid name " + JSON.stringify(name), () =>
      rejects(() => load(fixture(), name), variable));
  }

  const invalid: Array<[string, string | undefined]> = [
    ["missing dictionary", undefined],
    ["empty dictionary string", ""],
    ["whitespace dictionary", "   "],
    ["malformed JSON", '{"default":'],
    ["JSON null", "null"],
    ["JSON array", JSON.stringify([key])],
    ["JSON number", "42"],
    ["JSON boolean", "true"],
    ["JSON string", JSON.stringify(key)],
    ["missing default", "{}"],
    ["only alternate key", JSON.stringify({ another: key })],
    ["null key", JSON.stringify({ default: null })],
    ["numeric key", JSON.stringify({ default: 123 })],
    ["boolean key", JSON.stringify({ default: true })],
    ["object key", JSON.stringify({ default: { value: key } })],
    ["array key", JSON.stringify({ default: [key] })],
    ["empty key", JSON.stringify({ default: "" })],
    ["leading whitespace", JSON.stringify({ default: " " + key })],
    ["trailing whitespace", JSON.stringify({ default: key + " " })],
    ["internal whitespace", JSON.stringify({ default: key + " extra" })],
    ["newline", JSON.stringify({ default: key + "\n" })],
    ["invalid punctuation", JSON.stringify({ default: key + "." })],
    ["prefix only", JSON.stringify({ default: key.slice(0, key.indexOf("fixture")) })],
    ["wrong key type", JSON.stringify({ default: variable === PUBLIC_ENV ? secretKey : publicKey })],
    ["legacy JWT format", JSON.stringify({ default: "eyJfixture.payload.signature" })],
    ["unrelated credential", JSON.stringify({ default: "sk_test_" + "fixture" })],
    ["case mismatched prefix", JSON.stringify({ default: key.toUpperCase() })],
  ];
  for (const [name, raw] of invalid) {
    Deno.test(variable + " rejects " + name, () =>
      rejects(() => load(fixture({ [variable]: raw })), variable));
  }
  Deno.test(variable + " sanitises malformed JSON containing a credential", () =>
    rejects(() => load(fixture({ [variable]: '{"default":"' + key })), variable));
  Deno.test(variable + " sanitises invalid credential value", () =>
    rejects(() => load(fixture({ [variable]: JSON.stringify({ default: key + "!" }) })), variable));
}

Deno.test("combined loader rejects missing publishable configuration", () =>
  rejects(() => loadSupabaseKeys(fixture({ [PUBLIC_ENV]: undefined })), PUBLIC_ENV));
Deno.test("combined loader rejects missing secret configuration", () =>
  rejects(() => loadSupabaseKeys(fixture({ [SECRET_ENV]: undefined })), SECRET_ENV));
Deno.test("combined loader rejects swapped dictionaries", () =>
  rejects(() => loadSupabaseKeys(fixture({
    [PUBLIC_ENV]: JSON.stringify({ default: secretKey }),
    [SECRET_ENV]: JSON.stringify({ default: publicKey }),
  })), PUBLIC_ENV));
Deno.test("publishable loader never falls back to legacy anon key", () =>
  rejects(() => loadPublishableKey(fixture({
    [PUBLIC_ENV]: undefined, SUPABASE_ANON_KEY: "eyJfixture.anon.signature",
  })), PUBLIC_ENV));
Deno.test("secret loader never falls back to legacy service role key", () =>
  rejects(() => loadSecretKey(fixture({
    [SECRET_ENV]: undefined, SUPABASE_SERVICE_ROLE_KEY: "eyJfixture.service.signature",
  })), SECRET_ENV));
Deno.test("valid modern configuration does not read legacy variables", () => {
  const read = fixture();
  const seen: string[] = [];
  const keys = loadSupabaseKeys(name => {
    seen.push(name);
    return read(name);
  });
  equal(keys.publishableKey, publicKey);
  equal(keys.secretKey, secretKey);
  equal(seen.join(","), PUBLIC_ENV + "," + SECRET_ENV);
});
