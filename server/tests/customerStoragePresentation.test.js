import test from 'node:test';
import assert from 'node:assert/strict';
import {formatResourceValue} from '../../src/lib/subscriptionPresentation.js';
import {getUsage} from '../src/services/subscriptionService.js';

test('retained storage displays small amounts without rounding them to zero',()=>{
 assert.equal(formatResourceValue('storage_bytes',0),'0 B');
 assert.equal(formatResourceValue('storage_bytes',1),'1 B');
 assert.equal(formatResourceValue('storage_bytes',936722),'936.72 KB');
 assert.equal(formatResourceValue('storage_bytes',6827471),'6.83 MB');
});
test('customer plan uses decimal GB and TB, not binary units',()=>{
 assert.equal(formatResourceValue('storage_bytes',1000000000),'1 GB');
 assert.equal(formatResourceValue('storage_bytes',50000000000),'50 GB');
 assert.equal(formatResourceValue('storage_bytes',1000000000000),'1 TB');
});
test('unknown or invalid storage never displays as zero usage',()=>{
 for(const value of [null,undefined,-1,NaN,Infinity,1.5])assert.equal(formatResourceValue('storage_bytes',value),'Unknown');
});
test('usage service preserves customer-only snapshot and independent pending allocation',async()=>{
 const storage={used:15000000000,limit:50000000000,remaining:25000000000,pending_upload_bytes:10000000000,measurement_status:'verified',accounting_model:'retained_media_v2',utilisation_percent:30,status:'available'};
 const snapshot={resources:{storage_bytes:storage}};
 const db={rpc:async(name)=>{assert.equal(name,'my_subscription_usage');return {data:snapshot,error:null};}};
 const result=await getUsage(db);
 assert.deepEqual(result,snapshot);
 assert.equal(Object.hasOwn(result.resources.storage_bytes,'reserved_bytes'),false);
 assert.equal(Object.hasOwn(result.resources.storage_bytes,'registered_bytes'),false);
});
