
/**
 * LensFlow V2 - Synthetic Auth Account Provisioning
 *
 * Run from the repository root:
 * node --env-file=.env.test-accounts documents/test-accounts/create_auth_users.mjs
 *
 * Creates Auth users only.
 * Application profiles must be provisioned separately.
 */

import { createClient } from '@supabase/supabase-js';

const EXPECTED_URL =
    'https://dlkgkjhshybzhydfarhg.supabase.co';

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY;
const password = process.env.TEST_ACCOUNT_PASSWORD;

// Prevent accidental execution against V1 or another project.
if (url !== EXPECTED_URL) {
    throw new Error(
        'Test account creation is restricted to LensFlow_V2.'
    );
}

// Require a modern privileged Supabase API key.
if (
    typeof key !== 'string' ||
    !/^sb_secret_[A-Za-z0-9_-]+$/.test(key) ||
    key.trim() !== key
) {
    throw new Error(
        'A valid SUPABASE_SECRET_KEY is required.'
    );
}

if (!password || password.length < 12) {
    throw new Error(
        'TEST_ACCOUNT_PASSWORD must contain at least 12 characters.'
    );
}

const admin = createClient(url, key, {
    auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
    },
});

const accounts = [
    {
        email: 'lensflow.photographer1@lensflow.com',
        role: 'photographer',
        firstName: 'Alex',
        lastName: 'Morgan',
        label: 'Photographer A',
    },
    {
        email: 'lensflow.photographer2@lensflow.com',
        role: 'photographer',
        firstName: 'Jamie',
        lastName: 'Taylor',
        label: 'Photographer B',
    },
    {
        email: 'lensflow.client1@example.com',
        role: 'client',
        firstName: 'Sam',
        lastName: 'Wilson',
        label: 'Client A',
    },
    {
        email: 'lensflow.client2@example.com',
        role: 'client',
        firstName: 'Jordan',
        lastName: 'Parker',
        label: 'Client B',
    },
];

console.log('LensFlow V2 - Test Account Provisioning');
console.log('Target: LensFlow_V2');
console.log('Mode: Synthetic development accounts');
console.log('----------------------------------------');

// Read existing Auth users before attempting any creation.
// Pagination prevents overlooking an existing account.
const existingUsers = [];
let page = 1;

while (true) {
    const { data, error } =
        await admin.auth.admin.listUsers({
            page,
            perPage: 100,
        });

    if (error) {
        throw new Error(
            'Unable to verify existing V2 Auth users.'
        );
    }

    existingUsers.push(...data.users);

    if (data.users.length < 100) {
        break;
    }

    page++;
}

let created = 0;
let skipped = 0;
let failed = 0;

for (const account of accounts) {
    const existing = existingUsers.find(
        user =>
            user.email?.toLowerCase() ===
            account.email.toLowerCase()
    );

    if (existing) {
        console.log(`SKIPPED: ${account.label} already exists.`);
        skipped++;
        continue;
    }

    const { data, error } =
        await admin.auth.admin.createUser({
            email: account.email,
            password,
            email_confirm: true,

            user_metadata: {
                role: account.role,
                first_name: account.firstName,
                last_name: account.lastName,
                full_name:
                    `${account.firstName} ${account.lastName}`,
            },

            app_metadata: {
                lensflow_test_fixture: true,
            },
        });

    if (error || !data?.user) {
        console.error(`FAILED: ${account.label}`);
        failed++;
        continue;
    }

    console.log(`CREATED: ${account.label}`);
    console.log(`  Email: ${account.email}`);
    console.log(`  User ID: ${data.user.id}`);

    created++;
}

console.log('----------------------------------------');
console.log(`Created: ${created}`);
console.log(`Skipped: ${skipped}`);
console.log(`Failed:  ${failed}`);

if (failed > 0) {
    process.exitCode = 1;
}

console.log(
    'NEXT: Verify Auth users and provision LensFlow application profiles.'
);
