import Stripe from "npm:stripe@22.0.0";
export const TOLERANCE_SECONDS = 300;
export async function verifySignature(body: string, signature: string, secret: string, key: string, now = Date.now()): Promise<unknown> {
  // Require a single unambiguous timestamp. Stripe may send multiple v1 signatures
  // during secret rotation and may add other diagnostic fields.
  const times = signature.split(",").map(v=>v.trim()).filter(v=>v.startsWith("t="));
  if (times.length !== 1 || !/^t=\d+$/.test(times[0])) throw new Error("Invalid timestamp.");
  const timestamp = Number(times[0].slice(2));
  if (!Number.isSafeInteger(timestamp) || Math.abs(Math.floor(now/1000)-timestamp)>TOLERANCE_SECONDS)
    throw new Error("Signature timestamp outside tolerance.");
  const stripe = new Stripe(key);
  return await stripe.webhooks.constructEventAsync(body,signature,secret,TOLERANCE_SECONDS,Stripe.createSubtleCryptoProvider(),now);
}
