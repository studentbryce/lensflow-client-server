import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSupabaseConfig as loadReactConfig } from '../../src/lib/supabaseConfig.js';
import { loadSupabaseConfig as loadExpressConfig } from '../src/config/supabaseConfig.js';

const v2Url = 'https://dlkgkjhshybzhydfarhg.supabase.co';
const v1Url = 'https://ewlapshtppspvwbvbcfq.supabase.co';
// Synthetic fixtures: never read or print real credentials.
const publishableKey = 'sb_publishable_' + 'fixturePublic_123-abc';
const secretKey = 'sb_secret_' + 'fixtureSecret_456-def';

const variants = [
    { label: 'React', load: loadReactConfig, urlVar: 'VITE_SUPABASE_URL', keyVar: 'VITE_SUPABASE_PUBLISHABLE_KEY', legacyVar: 'VITE_SUPABASE_ANON_KEY', otherUrl: 'SUPABASE_URL', otherKey: 'SUPABASE_PUBLISHABLE_KEY', secretVar: 'VITE_SUPABASE_SECRET_KEY' },
    { label: 'Express', load: loadExpressConfig, urlVar: 'SUPABASE_URL', keyVar: 'SUPABASE_PUBLISHABLE_KEY', legacyVar: 'SUPABASE_ANON_KEY', otherUrl: 'VITE_SUPABASE_URL', otherKey: 'VITE_SUPABASE_PUBLISHABLE_KEY', secretVar: 'SUPABASE_SECRET_KEY' },
];

for (const { label, load, urlVar, keyVar, legacyVar, otherUrl, otherKey, secretVar } of variants) {
    const fixture = (overrides = {}) => ({
        [urlVar]: v2Url,
        [keyVar]: publishableKey,
        ...overrides,
    });
    const urlError = { name: 'Error', message: urlVar + ' must target LensFlow_V2.' };
    const keyError = { name: 'Error', message: 'A valid ' + keyVar + ' is required.' };

    test(label + ': valid V2 configuration accepted', () => {
        assert.deepEqual(load(fixture()), { url: v2Url, publishableKey });
    });
    test(label + ': frozen configuration cannot be modified', () => {
        const config = load(fixture());
        assert.equal(Object.isFrozen(config), true);
        assert.equal(Reflect.set(config, 'url', v1Url), false);
        assert.equal(Reflect.set(config, 'publishableKey', secretKey), false);
        assert.deepEqual(config, { url: v2Url, publishableKey });
    });
    test(label + ': does not mutate supplied environment', () => {
        const env = Object.freeze(fixture());
        load(env);
        assert.deepEqual(env, fixture());
    });

    const invalidUrls = [
        ['missing URL', undefined],
        ['empty URL', ''],
        ['null URL', null],
        ['non-string URL', 123],
        ['V1 URL', v1Url],
        ['unknown project URL', 'https://abcdefghijklmnopqrst.supabase.co'],
        ['local Supabase URL', 'http://127.0.0.1:54321'],
        ['HTTP URL', v2Url.replace('https:', 'http:')],
        ['URL with credentials', v2Url.replace('https://', 'https://fixture:private@')],
        ['URL with path', v2Url + '/rest/v1'],
        ['URL with query', v2Url + '?private=fixture'],
        ['URL with fragment', v2Url + '#fixture'],
        ['URL with trailing slash', v2Url + '/'],
        ['URL with explicit port', v2Url + ':443'],
        ['lookalike hostname', v2Url + '.example.test'],
        ['URL with leading whitespace', ' ' + v2Url],
        ['URL with trailing newline', v2Url + '\n'],
    ];
    for (const [name, value] of invalidUrls) {
        test(label + ': rejects ' + name, () => {
            assert.throws(() => load(fixture({ [urlVar]: value })), urlError);
        });
    }

    const invalidKeys = [
        ['missing key', undefined],
        ['empty key', ''],
        ['null key', null],
        ['numeric key', 123],
        ['boolean key', true],
        ['object key', { default: publishableKey }],
        ['array key', [publishableKey]],
        ['legacy anon JWT', 'eyJfixture.anon.signature'],
        ['legacy service-role JWT', 'eyJfixture.service.signature'],
        ['modern secret key', secretKey],
        ['Stripe secret key', 'sk_test_' + 'fixture'],
        ['Stripe webhook secret', 'whsec_' + 'fixture'],
        ['prefix only', 'sb_publishable_'],
        ['incorrect prefix case', publishableKey.toUpperCase()],
        ['leading whitespace', ' ' + publishableKey],
        ['trailing whitespace', publishableKey + ' '],
        ['internal whitespace', publishableKey + ' extra'],
        ['trailing newline', publishableKey + '\n'],
        ['invalid punctuation', publishableKey + '.'],
        ['environment template placeholder', 'REPLACE_WITH_V2_PUBLISHABLE_KEY'],
    ];
    for (const [name, value] of invalidKeys) {
        test(label + ': rejects ' + name, () => {
            assert.throws(() => load(fixture({ [keyVar]: value })), keyError);
        });
    }

    test(label + ': no fallback to legacy variable', () => {
        assert.throws(() => load(fixture({ [keyVar]: undefined, [legacyVar]: 'eyJfixture.anon.signature' })), keyError);
    });
    test(label + ': no fallback to privileged variable', () => {
        assert.throws(() => load(fixture({ [keyVar]: undefined, [secretVar]: secretKey })), keyError);
    });
    test(label + ': rejects other application URL variable', () => {
        assert.throws(() => load({ [otherUrl]: v2Url, [keyVar]: publishableKey }), urlError);
    });
    test(label + ': rejects other application key variable', () => {
        assert.throws(() => load({ [urlVar]: v2Url, [otherKey]: publishableKey }), keyError);
    });
    test(label + ': ignores legacy and privileged variables when correctly configured', () => {
        const seen = [];
        const env = new Proxy(fixture({ [legacyVar]: 'eyJfixture.anon.signature', [secretVar]: secretKey }), {
            get(target, property) {
                seen.push(property);
                return Reflect.get(target, property);
            },
        });
        assert.deepEqual(load(env), { url: v2Url, publishableKey });
        assert.deepEqual(seen, [urlVar, keyVar]);
    });
    test(label + ': error does not disclose invalid credential or URL', () => {
        assert.throws(() => load(fixture({ [keyVar]: secretKey + '_private_marker' })), keyError);
        assert.throws(() => load(fixture({ [urlVar]: v2Url + '?token=private_marker' })), urlError);
    });
}
