import { createClient } from "npm:@supabase/supabase-js@2.117.3";
import { createHandler } from "./handler.ts";
import type { Account, Photographer } from "./handler.ts";

const fields = "stripe_account_id, charges_enabled, payouts_enabled, details_submitted";
const auth = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };
Deno.serve(createHandler({
  env: (name) => Deno.env.get(name),
  fetch: (input, init) => fetch(input, init),
  log: (code) => console.error("[create-stripe-account]", code),
  authenticate: async (url, key, token) => {
    const client = createClient(url, key, { auth });
    const { data, error } = await client.auth.getUser(token);
    return error || !data.user || data.user.is_anonymous ? null : data.user.id;
  },
  store: (url, key) => {
    const client = createClient(url, key, { auth });
    return {
      async role(userId) {
        const { data, error } = await client.from("profiles").select("role").eq("user_id", userId).maybeSingle();
        if (error) throw new Error("Role lookup failed.");
        return data?.role ?? null;
      },
      async photographer(userId) {
        const { data, error } = await client.from("photographer_profiles")
          .select("photographer_id,user_id,business_name,email").eq("user_id", userId).maybeSingle();
        if (error) throw new Error("Photographer lookup failed.");
        return data as Photographer | null;
      },
      async existing(photographerId) {
        const { data, error } = await client.from("photographer_stripe_accounts")
          .select(fields).eq("photographer_id", photographerId).maybeSingle();
        if (error) throw new Error("Account lookup failed.");
        return data as Account | null;
      },
      async save(photographerId, account) {
        const { data, error } = await client.from("photographer_stripe_accounts")
          .insert({ photographer_id: photographerId, ...account }).select(fields).single();
        if (error || !data) throw new Error("Account save failed.");
        return data as Account;
      },
    };
  },
}));
