/**
 * EF.07.6g.7b-c - read-only photographer and client RLS integration tests.
 * Run from repository root with Node.js and installed dependencies:
 * node --env-file=.env.rls-tests.local --test documents/test-accounts/test_rls_access.mjs
 * Requires the verified V2 regression baseline and both studios unpublished.
 * Never use an administrative API key. Never print credentials or row contents.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { businessBaseline, paymentIds, galleryIds, accessibleGalleryIds } from './fixtures/businessBaseline.mjs';

const URL = 'https://dlkgkjhshybzhydfarhg.supabase.co';
const key = process.env.SUPABASE_PUBLISHABLE_KEY;
const password = process.env.TEST_ACCOUNT_PASSWORD;
assert.equal(process.env.SUPABASE_URL, URL, 'Only LensFlow_V2 is permitted');
assert.ok(typeof key === 'string' && /^sb_publishable_[A-Za-z0-9_-]+$/.test(key) && key.trim() === key,
  'A modern V2 publishable key is required');
assert.ok(typeof password === 'string' && password.length >= 12, 'Test password is required');
assert.ok(!process.env.SUPABASE_SECRET_KEY && !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Use a separate environment without privileged keys');

const studios = [
  { label: 'A', email: 'lensflow.photographer1@lensflow.com',
    user: '406e9fef-99c7-499f-a31c-a53e05e1865c',
    photographer: 'c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc',
    client: 'e4eedc0c-5a41-4200-bce6-0098d453880b',
    clientUser: '2cb4fcb6-92e6-4ef9-be2f-29556bf70808' },
  { label: 'B', email: 'lensflow.photographer2@lensflow.com',
    user: '0d062ade-8b4e-47c0-b388-cf5bed73da68',
    photographer: '14d412f6-f636-4d99-890b-17c039a2fde6',
    client: 'c7d21015-fe9b-49dc-89ed-43a735bfe177',
    clientUser: '372518b6-6e4b-4444-8ef4-7795edc00fbc' },
];

function seedId(studio, table, index) {
  const hex = createHash('md5')
    .update('lensflow-v2-seed-v1:' + studio.label.toLowerCase() + ':' + table + ':' + index)
    .digest('hex');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
}
function ids(studio, table, count) {
  return Array.from({ length: count }, (_, i) => seedId(studio, table, i + 1));
}
const datasets = [
  ['profiles','user_id', s => [s.user,s.clientUser]],
  ['photographer_profiles','photographer_id', s => [s.photographer]],
  ['clients','client_id', s => [s.client]],
  ['services','service_id', s => ids(s,'services',3)],
  ['availability_rules','availability_rule_id', s => ids(s,'availability_rules',5)],
  ['availability_exceptions','exception_id', s => ids(s,'availability_exceptions',1)],
  ['bookings','booking_id', s => ids(s,'bookings',4)],
  ['invoices','invoice_id', s => ids(s,'invoices',4)],
  ['invoice_items','invoice_item_id', s => ids(s,'invoice_items',4)],
  ['payments','payment_id', paymentIds],
  ['galleries','gallery_id', galleryIds],
  ['conversations','conversation_id', s => ids(s,'conversations',1)],
  ['messages','message_id', s => ids(s,'messages',4)],
  ['reviews','review_id', s => ids(s,'reviews',1)],
  ['website_settings','website_id', s => ids(s,'website_settings',1)],
  ['website_content','content_id', s => ids(s,'website_content',1)],
  ['photographer_payment_settings','photographer_id', s => [s.photographer]],
];

function checkResponse(result, label) {
  // Never treat an arbitrary transport, authentication or query error as RLS denial.
  assert.ok(!result.error, label + ' request failed (code: ' + (result.error?.code || 'unknown') + ')');
  assert.ok(Array.isArray(result.data), label + ' expected a row array');
  return result.data;
}
function assertIds(rows, field, expected, label) {
  const actual = rows.map(row => row[field]).sort();
  // Keep assertion diagnostics limited to counts and labels, not row values.
  assert.ok(JSON.stringify(actual) === JSON.stringify([...expected].sort()),
    label + ': expected ' + expected.length + ' exact fixture IDs, got ' + actual.length);
}
const clients = new Map();
before(async () => {
  for (const studio of studios) {
    const db = createClient(URL, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    clients.set(studio.label, db);
    const { data, error } = await db.auth.signInWithPassword({ email: studio.email, password });
    assert.ok(!error && data.session && data.user?.id === studio.user,
      'Photographer ' + studio.label + ' sign-in or fixture identity failed');
    const verified = await db.auth.getUser();
    assert.ok(!verified.error && verified.data.user?.id === studio.user &&
      verified.data.user.app_metadata?.lensflow_test_fixture === true,
      'Photographer ' + studio.label + ' trusted fixture verification failed');
    const profile = checkResponse(await db.from('profiles').select('user_id,role').eq('user_id',studio.user), 'profile preflight');
    assert.ok(profile.length === 1 && profile[0].role === 'photographer', 'Expected photographer role');
    const business = checkResponse(await db.from('photographer_profiles').select('photographer_id,user_id,published')
      .eq('photographer_id',studio.photographer), 'business preflight');
    assert.ok(business.length === 1 && business[0].user_id === studio.user && business[0].published === false,
      'Both test studios must remain unpublished for this private-data baseline');
    const relationship = checkResponse(await db.from('clients').select('client_id,user_id,photographer_id')
      .eq('client_id',studio.client), 'client preflight');
    assert.ok(relationship.length === 1 && relationship[0].user_id === studio.clientUser &&
      relationship[0].photographer_id === studio.photographer, 'Fixture client association mismatch');
  }
}, { timeout: 60000 });

after(async () => {
  // Local scope: do not revoke other browser sessions used by manual testing.
  for (const [label, db] of clients) {
    const { error } = await db.auth.signOut({ scope: 'local' });
    assert.ok(!error, 'Test session sign-out failed for ' + label);
  }
}, { timeout: 30000 });

for (const studio of studios) {
  const other = studios.find(s => s.label !== studio.label);
  describe('Photographer ' + studio.label + ' - direct Data API', () => {
    for (const [table, field, expected] of datasets) {
      test(table + ': own fixture rows visible', { timeout: 20000 }, async () => {
        const db = clients.get(studio.label);
        const own = expected(studio);
        const rows = checkResponse(await db.from(table).select(field).in(field,own), table);
        assertIds(rows,field,own,table);
      });
      test(table + ': other studio fixture rows hidden', { timeout: 20000 }, async () => {
        const db = clients.get(studio.label);
        const rows = checkResponse(await db.from(table).select(field).in(field,expected(other)),table);
        assertIds(rows,field,[],table);
      });
      test(table + ': unfiltered listing contains exactly own fixture IDs', { timeout: 20000 }, async () => {
        const db = clients.get(studio.label);
        const result = await db.from(table).select(field,{ count: 'exact' });
        const rows = checkResponse(result,table);
        const own = expected(studio);
        assert.equal(result.count,own.length,table + ' total visible rows');
        assertIds(rows,field,own,table);
      });
    }
    test('busy-times RPC: own active booking visible', { timeout: 20000 }, async () => {
      const db = clients.get(studio.label);
      const rows = checkResponse(await db.from('bookings').select('booking_date,start_time,end_time,status')
        .eq('booking_id',seedId(studio,'bookings',1)), 'booking fixture');
      assert.ok(rows.length === 1 && rows[0].status === 'pending','Expected pending fixture booking');
      const booking = rows[0];
      const busy = checkResponse(await db.rpc('get_booking_busy_times',{
        p_photographer_id:studio.photographer,p_date:booking.booking_date
      }), 'own busy times');
      assert.ok(busy.some(row => row.start_time === booking.start_time && row.end_time === booking.end_time),
        'Expected own occupied interval');
    });
    test('busy-times RPC: unrelated studio denied', { timeout: 20000 }, async () => {
      const db = clients.get(studio.label);
      // The seed uses matching booking dates in both studios.
      const rows = checkResponse(await db.from('bookings').select('booking_date')
        .eq('booking_id',seedId(studio,'bookings',1)), 'booking fixture');
      assert.equal(rows.length,1,'Expected booking date');
      const result = await db.rpc('get_booking_busy_times',{
        p_photographer_id:other.photographer,p_date:rows[0].booking_date
      });
      assert.equal(result.error?.code,'42501','Expected explicit authorization denial, not a network or query failure');
    });
  });
}


// EF.07.6g.7c - independent client sessions and read authorization.
// Preserve the photographer suite as a positive control for hidden fixture rows.
const customerSessions = new Map();
const customerDatasets = datasets.map(([table, field, expected]) => {
  const visible = {
    profiles: s => [s.clientUser],
    galleries: accessibleGalleryIds,
    website_settings: () => [],
    website_content: () => [],
    photographer_payment_settings: () => [],
  };
  return [table,field,expected,visible[table] || expected];
});

describe('Client direct Data API', () => {
  before(async () => {
    for (const studio of studios) {
      const db = createClient(URL,key,{
        auth: { persistSession:false, autoRefreshToken:false, detectSessionInUrl:false },
      });
      const email = 'lensflow.client' + (studio.label === 'A' ? '1' : '2') + '@example.com';
      const { data,error } = await db.auth.signInWithPassword({ email,password });
      if (!error && data.session) customerSessions.set(studio.label,db);
      assert.ok(!error && data.session && data.user?.id === studio.clientUser,
        'Client ' + studio.label + ' sign-in or fixture identity failed');
      const verified = await db.auth.getUser();
      assert.ok(!verified.error && verified.data.user?.id === studio.clientUser &&
        verified.data.user.app_metadata?.lensflow_test_fixture === true,
        'Client ' + studio.label + ' trusted fixture verification failed');
      const profile = checkResponse(await db.from('profiles').select('user_id,role').eq('user_id',studio.clientUser),'client profile preflight');
      assert.ok(profile.length === 1 && profile[0].role === 'client','Expected client application role');
      const relationship = checkResponse(await db.from('clients').select('client_id,user_id,photographer_id')
        .eq('client_id',studio.client),'client relationship preflight');
      assert.ok(relationship.length === 1 && relationship[0].user_id === studio.clientUser &&
        relationship[0].photographer_id === studio.photographer,'Client association mismatch');
      const business = checkResponse(await db.from('photographer_profiles').select('photographer_id,published')
        .eq('photographer_id',studio.photographer),'associated studio preflight');
      assert.ok(business.length === 1 && business[0].published === false,
        'Both studios must remain unpublished for this baseline');
    }
  },{ timeout:60000 });

  after(async () => {
    const failed = [];
    for (const [label,db] of customerSessions) {
      try {
        const { error } = await db.auth.signOut({ scope:'local' });
        if (error) failed.push(label);
      } catch {
        failed.push(label);
      }
    }
    assert.equal(failed.length,0,'Client test session cleanup failed');
  },{ timeout:30000 });

  for (const studio of studios) {
    const other = studios.find(s => s.label !== studio.label);
    describe('Client ' + studio.label, () => {
      for (const [table,field,fixtures,visible] of customerDatasets) {
        test(table + ': associated fixture visibility matches policy',{ timeout:20000 },async () => {
          const db = customerSessions.get(studio.label);
          const rows = checkResponse(await db.from(table).select(field).in(field,fixtures(studio)),table);
          assertIds(rows,field,visible(studio),table);
        });
        test(table + ': unrelated studio fixtures hidden',{ timeout:20000 },async () => {
          const db = customerSessions.get(studio.label);
          const rows = checkResponse(await db.from(table).select(field).in(field,fixtures(other)),table);
          assertIds(rows,field,[],table);
        });
        test(table + ': unfiltered listing matches permitted IDs',{ timeout:20000 },async () => {
          const db = customerSessions.get(studio.label);
          const result = await db.from(table).select(field,{ count:'exact' });
          const rows = checkResponse(result,table);
          const expected = visible(studio);
          assert.equal(result.count,expected.length,table + ' total visible rows');
          assertIds(rows,field,expected,table);
        });
      }
      for (const {id,published,invoiceStatus,allowed} of businessBaseline[studio.label].galleries) {
        const label = 'own '+(published?'published':'unpublished')+' gallery ('+invoiceStatus+' invoice, '+id.slice(0,8)+')';
        test(label + ': expected visibility',{ timeout:20000 },async () => {
          const db = customerSessions.get(studio.label);
          const rows = checkResponse(await db.from('galleries').select('gallery_id,is_published').eq('gallery_id',id),label);
          assertIds(rows,'gallery_id',allowed ? [id] : [],label);
          if (allowed) assert.equal(rows[0].is_published,true,'Paid gallery must be published');
        });
      }
      test('other client published paid gallery hidden',{ timeout:20000 },async () => {
        const db = customerSessions.get(studio.label);
        const rows = checkResponse(await db.from('galleries').select('gallery_id')
          .in('gallery_id',accessibleGalleryIds(other)),'unrelated paid galleries');
        assertIds(rows,'gallery_id',[],'unrelated paid gallery');
      });
      for (const payment of businessBaseline[studio.label].payments) {
        test('own successful '+payment.method+' payment matches paid invoice and client',{ timeout:20000 },async () => {
          const db = customerSessions.get(studio.label);
          const invoices = checkResponse(await db.from('invoices').select('invoice_id,client_id,status,total_amount')
            .eq('invoice_id',payment.invoiceId),'paid invoice');
          const payments = checkResponse(await db.from('payments').select('payment_id,invoice_id,client_id,status,paid_at,amount,payment_method')
            .eq('payment_id',payment.paymentId),'fixture payment');
          assertIds(invoices,'invoice_id',[payment.invoiceId],'paid invoice');
          assertIds(payments,'payment_id',[payment.paymentId],'fixture payment');
          assert.ok(invoices[0].status === 'paid' && invoices[0].client_id === studio.client &&
            payments[0].invoice_id === payment.invoiceId && payments[0].client_id === studio.client &&
            payments[0].status === 'successful' && Number.isFinite(Date.parse(payments[0].paid_at)) &&
            payments[0].payment_method === payment.method &&
            Number(payments[0].amount) === payment.amount &&
            Number(invoices[0].total_amount) === payment.amount,'Payment fixture consistency failed');
        });
      }
      test('busy-times RPC: associated photographer permitted',{ timeout:20000 },async () => {
        const db = customerSessions.get(studio.label);
        const rows = checkResponse(await db.from('bookings').select('booking_date,start_time,end_time,status')
          .eq('booking_id',seedId(studio,'bookings',1)),'client booking fixture');
        assert.ok(rows.length === 1 && rows[0].status === 'pending','Expected pending booking');
        const booking = rows[0];
        const busy = checkResponse(await db.rpc('get_booking_busy_times',{
          p_photographer_id:studio.photographer,p_date:booking.booking_date
        }),'associated busy times');
        assert.ok(busy.some(row => row.start_time === booking.start_time && row.end_time === booking.end_time),
          'Expected associated occupied interval');
      });
      test('busy-times RPC: unrelated photographer denied',{ timeout:20000 },async () => {
        const db = customerSessions.get(studio.label);
        const rows = checkResponse(await db.from('bookings').select('booking_date')
          .eq('booking_id',seedId(studio,'bookings',1)),'client booking fixture');
        assert.equal(rows.length,1,'Expected booking date');
        const result = await db.rpc('get_booking_busy_times',{
          p_photographer_id:other.photographer,p_date:rows[0].booking_date
        });
        assert.equal(result.error?.code,'42501','Expected explicit authorization denial');
      });
    });
  }
});
