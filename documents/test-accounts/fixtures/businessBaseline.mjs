// V2.1.5b.5.6f.2.4: fixed synthetic baseline independently verified against LensFlow_V2.
// Never derive expected IDs from the authenticated queries under test.
// Studio A invoice 2 was fully paid on 2026-12-03; retain this synthetic record.
// A recorded card payment is not evidence of a real Stripe transaction.
const freeze = rows => Object.freeze(rows.map(row => Object.freeze(row)));
export const businessBaseline = Object.freeze({
 A: Object.freeze({
  payments: freeze([
   {paymentId:'ce563bbf-9eeb-6d8d-bf11-a15c3772bb89',invoiceId:'198c46ca-0720-f3c9-a50e-2eb0c33be813',amount:300,method:'bank_transfer'},
   {paymentId:'29bb89dc-553c-476e-8eb2-caa8d117f1a2',invoiceId:'3b042e8c-4007-3378-9c50-ec880ef8c24b',amount:180,method:'card'},
  ]),
  galleries: freeze([
   {id:'6023be79-8d01-731b-f094-20ee3de434a4',published:false,invoiceStatus:'draft',allowed:false},
   {id:'ca2d2546-02ca-dd72-9804-6718f5c7ce37',published:true,invoiceStatus:'paid',allowed:true},
   {id:'fff71f3b-26cf-adf5-512a-ed4bf39733aa',published:true,invoiceStatus:'paid',allowed:true},
  ]),
 }),
 B: Object.freeze({
  payments: freeze([
   {paymentId:'55b684c3-5206-ad9a-9b0e-c23ccb1885d9',invoiceId:'b69b57ae-ff69-0c93-648b-00d7a1540d0b',amount:400,method:'bank_transfer'},
  ]),
  galleries: freeze([
   {id:'42aa79a5-e196-fde8-0a7c-ea744540e498',published:false,invoiceStatus:'draft',allowed:false},
   {id:'8e77eb65-e8d9-a7ad-09a4-34d30b5f420e',published:true,invoiceStatus:'sent',allowed:false},
   {id:'7993da45-9f0d-8fb6-779e-c087f7794c9c',published:true,invoiceStatus:'paid',allowed:true},
  ]),
 }),
});
export const paymentIds = studio => businessBaseline[studio.label].payments.map(p => p.paymentId);
export const galleryIds = studio => businessBaseline[studio.label].galleries.map(g => g.id);
export const accessibleGalleryIds = studio => businessBaseline[studio.label].galleries.filter(g => g.allowed).map(g => g.id);
