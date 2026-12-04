import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import { apiFetch } from '../services/apiClient';
import { AuthContext } from './authStore';
import { createRecoveryStore, sessionId } from './recoverySession.js';
import { passwordValidationError } from '../lib/passwordPolicy.js';
import { createReadinessCoordinator, initialReadiness } from './accountReadiness';

export function AuthProvider({ children }) {
  const [account, setAccount] = useState(initialReadiness);
  const coordinator = useRef(null);
  useEffect(() => {
    const current = createReadinessCoordinator({
      publish: setAccount,
      recoveryStore: createRecoveryStore({
        getItem: key => window.localStorage.getItem(key),
        setItem: (key, value) => window.localStorage.setItem(key, value),
        removeItem: key => window.localStorage.removeItem(key),
      }),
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
    updatePassword: async password => {
      const validation = passwordValidationError(password);
      if (validation || status !== 'recovery' || !sessionId(session)) {
        return { error: new Error(validation || 'A recovery session is required.') };
      }
      const { data, error } = await supabase.auth.getSession();
      if (error || data?.session?.user?.id !== session.user.id ||
          sessionId(data.session) !== sessionId(session)) {
        return { error: new Error('The recovery session has changed.') };
      }
      return supabase.auth.updateUser({ password });
    },
    signOutRecovery: async () => {
      if (status !== 'recovery' || !sessionId(session)) {
        return { error: new Error('A recovery session is required.') };
      }
      const { data, error } = await supabase.auth.getSession();
      if (error || data?.session?.user?.id !== session.user.id ||
          sessionId(data.session) !== sessionId(session)) {
        return { error: new Error('The recovery session has changed.') };
      }
      return supabase.auth.signOut({ scope: 'global' });
    },
    signOut: () => supabase.auth.signOut(),
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
