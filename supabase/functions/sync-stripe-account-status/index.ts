import { createClient } from "npm:@supabase/supabase-js@2.117.3";
import { createHandler } from "./handler.ts";

const auth = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };
Deno.serve(createHandler({
  env: name => Deno.env.get(name),
  fetch: (input, init) => fetch(input, init),
  log: code => console.error("[sync-stripe-account-status]", code),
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
          .select("photographer_id,user_id").eq("user_id", userId).maybeSingle();
        if (error) throw new Error("Photographer lookup failed.");
        return data;
      },
      async account(photographerId) {
        const { data, error } = await client.from("photographer_stripe_accounts")
          .select("stripe_account_id,updated_at").eq("photographer_id", photographerId).maybeSingle();
        if (error) throw new Error("Account lookup failed.");
        return data;
      },
      async save(photographerId, connection, status) {
        // This table has no updated_at trigger. Advance the revision on every
        // successful update, including when the readiness flags are unchanged.
        const previous = Date.parse(connection.updated_at);
        if (!Number.isFinite(previous)) throw new Error("Invalid connection revision.");
        const next = new Date(Math.max(Date.now(), previous + 1)).toISOString();
        const { data, error } = await client.from("photographer_stripe_accounts")
          .update({ ...status, updated_at: next })
          .eq("photographer_id", photographerId)
          .eq("stripe_account_id", connection.stripe_account_id)
          .eq("updated_at", connection.updated_at)
          .select("stripe_account_id").maybeSingle();
        if (error) throw new Error("Status update failed.");
        return data?.stripe_account_id === connection.stripe_account_id;
      },
    };
  },
}));
