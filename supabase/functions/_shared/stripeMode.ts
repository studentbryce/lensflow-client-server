// EF.01: V2 is sandbox-only. Never log or return credential values.
export type StripeMode = "test";

export function requireTestMode(value: string | undefined): StripeMode {
  if (value !== "test") throw new Error("STRIPE_MODE must be test.");
  return value;
}

export function requireStripeTestKey(value: string | undefined): string {
  // Only the existing secret-key integration is supported in this baseline.
  if (!value || !/^sk_test_[A-Za-z0-9]+$/.test(value)) {
    throw new Error("STRIPE_SECRET_KEY must be a test-mode secret key.");
  }
  return value;
}

export function requireWebhookSigningSecret(value: string | undefined): string {
  if (!value || !/^whsec_[A-Za-z0-9]+$/.test(value)) {
    throw new Error("STRIPE_WEBHOOK_SIGNING_SECRET is missing or invalid.");
  }
  return value;
}

// Invoke only AFTER cryptographic signature verification, before processing.
export function assertSandboxEvent(event: { livemode?: unknown } | null): void {
  if (event?.livemode !== false) {
    throw new Error("Only verified sandbox events are accepted.");
  }
}
