import test from 'node:test';
import assert from 'node:assert/strict';
import { completeAccount, getAccountProfile } from '../src/services/accountOnboardingService.js';
const UID = '11111111-1111-4111-8111-111111111111';
const user = { id: UID, email: 'person@example.com' };
const profile = { user_id: UID, role: 'client' };
function mockDb(response = { data: profile, error: null }) {
  const calls = [];
  return {
    calls,
    async rpc(...args) { calls.push(['rpc', ...args]); return response; },
    from(table) {
      calls.push(['from', table]);
      return {
        select(fields) { calls.push(['select', fields]); return this; },
        eq(field, value) { calls.push(['eq', field, value]); return this; },
        async maybeSingle() { return response; },
      };
    },
  };
}
test('unauthenticated onboarding denied without DB access', async () => {
  const db = mockDb();
  await assert.rejects(completeAccount(db, null), e => e.status === 401);
  assert.deepEqual(db.calls, []);
});
test('missing email denied', async () => {
  const db = mockDb();
  await assert.rejects(completeAccount(db, { id: UID }), e => e.status === 401);
  assert.deepEqual(db.calls, []);
});
test('profile read scopes by verified identity', async () => {
  const db = mockDb();
  assert.deepEqual(await getAccountProfile(db, user), profile);
  assert.deepEqual(db.calls, [['from', 'profiles'], ['select', '*'], ['eq', 'user_id', UID]]);
});
test('unauthenticated profile read denied', async () => {
  await assert.rejects(getAccountProfile(mockDb(), null), e => e.status === 401);
});
test('missing profile returned as null', async () => {
  assert.equal(await getAccountProfile(mockDb({ data: null, error: null }), user), null);
});
test('profile query failure is sanitized', async () => {
  await assert.rejects(getAccountProfile(mockDb({ error: { message: 'internal details' } }), user), { message: 'Unable to load account profile.' });
});
for (const role of ['client', 'photographer']) {
  test(role + ' provisioning delegates to zero-argument RPC', async () => {
    const expected = { user_id: UID, role };
    const db = mockDb({ data: expected, error: null });
    assert.deepEqual(await completeAccount(db, user), expected);
    assert.deepEqual(db.calls, [['rpc', 'complete_account_signup']]);
  });
}
test('mutable metadata and extra caller fields never reach RPC', async () => {
  const db = mockDb();
  const edited = { ...user, user_metadata: { signup_type: 'photographer', photographer_id: 'other', plan: 'paid' } };
  assert.deepEqual(await completeAccount(db, edited), profile);
  assert.deepEqual(db.calls, [['rpc', 'complete_account_signup']]);
});
for (const [code, status] of [['ACCOUNT_VERIFICATION_REQUIRED',403], ['ACCOUNT_SETUP_REQUIRED',409], ['PHOTOGRAPHER_UNAVAILABLE',422]]) {
  test(code + ' maps to structured error', async () => {
    await assert.rejects(completeAccount(mockDb({ error: { code: 'P0001', message: code } }), user), e => e.status === status && e.code === code);
  });
}
for (const error of [{ code: '23505', message: 'secret details' }, { code: 'P0001', message: 'unknown details' }, { code: '42501', message: 'secret' }, { code: 'P0001', message: 'constructor' }]) {
  test('unexpected RPC error sanitized: ' + error.code + '/' + error.message, async () => {
    await assert.rejects(completeAccount(mockDb({ error }), user), { message: 'Unable to complete account setup.' });
  });
}
for (const [name,data] of [['null',null],['foreign identity',{ user_id: 'other', role: 'client' }],['invalid role',{ user_id: UID, role: 'admin' }],['array',[profile]]]) {
  test('unexpected RPC result fails closed: ' + name, async () => {
    await assert.rejects(completeAccount(mockDb({ data, error: null }), user), { message: 'Unable to verify account setup result.' });
  });
}
