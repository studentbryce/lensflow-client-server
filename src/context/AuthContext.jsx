import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import { apiFetch } from '../services/apiClient';
import { AuthContext } from './authStore';
import { createReadinessCoordinator, initialReadiness } from './accountReadiness';

export function AuthProvider({ children }) {
  const [account, setAccount] = useState(initialReadiness);
  const coordinator = useRef(null);
  useEffect(() => {
    const current = createReadinessCoordinator({
      publish: setAccount,
      provision: async (session, signal) => {
        const result = await apiFetch('/api/auth/signin-signup', {
          method: 'POST', accessToken: session.access_token, signal,
        });
        if (result?.success !== true) throw new Error('Account setup unavailable');
        return result.data;
      },
    });
    coordinator.current = current;
    // INITIAL_SESSION is the single initialization source. Do not call Auth
    // methods synchronously inside this callback.
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, session) => current.accept(event, session)
    );
    return () => {
      subscription.unsubscribe();
      current.dispose();
      coordinator.current = null;
    };
  }, []);

  const { session, profile, status, error } = account;
  const user = session?.user ?? null;
  const loading = status === 'initializing' || status === 'provisioning';
  const value = {
    session, user, profile, loading, status, accountError: error,
    retryAccount: () => coordinator.current?.retry(),
    signIn: (email, password) => supabase.auth.signInWithPassword({ email, password }),
    signUp: (email, password) => supabase.auth.signUp({ email, password }),
    requestPasswordReset: email => supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/reset-password`,
    }),
    updatePassword: password => supabase.auth.updateUser({ password }),
    signOut: () => supabase.auth.signOut(),
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
