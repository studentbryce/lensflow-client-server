# Pre-publication lifecycle integrity baseline (EF.07.6g.7f.6)

Captured from LensFlow_V2 (dlkgkjhshybzhydfarhg) before running the local lifecycle runner. Both studios unpublished. 76 application rows, zero Storage objects. Full row fingerprints exclude only photographer_profiles.updated_at, which may change via update triggers. These MD5 fingerprints are comparison evidence, not authentication secrets or backups. Compare using the identical query after the lifecycle. Do not reset or overwrite on mismatch.

| Table | Count | Fingerprint |
|---|---:|---|
| profiles | 4 | `b171037836ca427dd178dc04df9e772c` |
| photographer_profiles | 2 | `1d0f35aec9de56fcf54fb4f790980b8b` |
| clients | 2 | `f2edccac5d27198805cb56445c019e75` |
| services | 6 | `cc5f609767cf649f15badc414168b0ab` |
| availability_rules | 10 | `461ea50d047aa6e4a5f95cf3414f80f4` |
| availability_exceptions | 2 | `f68b7ea37e252a64e1eee1cd7b06ad77` |
| bookings | 8 | `87a81f108f29293faa45b27c9f9019fa` |
| invoices | 8 | `5f33c6a6478bebb497af7fb08c8b5853` |
| invoice_items | 8 | `5032cbeabc2d8c930e9d4d4b3ce650fc` |
| payments | 2 | `c229a4126d099d7d35d008ebf7f5ec7c` |
| galleries | 6 | `5705357602dfaf21a1e36f6d6d14e69b` |
| conversations | 2 | `cf70a2b355a608d91cc698a1c3b68d74` |
| messages | 8 | `85e2808f842b02912dc1139f56a788f3` |
| reviews | 2 | `4d4ddf5c45b2e175c51e7268f0e6505d` |
| website_settings | 2 | `2ced311fd72fd05b9d8ad5d17cdfc069` |
| website_content | 2 | `259b103115870e32eb9164cbe2e0e2ef` |
| photographer_payment_settings | 2 | `02f0f8c7ff1d421f9e706f0435390a0e` |
| photographer_stripe_accounts | 0 | `d41d8cd98f00b204e9800998ecf8427e` |
| portfolio_items | 0 | `d41d8cd98f00b204e9800998ecf8427e` |
| website_featured_reviews | 0 | `d41d8cd98f00b204e9800998ecf8427e` |
| media | 0 | `d41d8cd98f00b204e9800998ecf8427e` |
| media_favourites | 0 | `d41d8cd98f00b204e9800998ecf8427e` |
| calendar_integrations | 0 | `d41d8cd98f00b204e9800998ecf8427e` |
| notifications | 0 | `d41d8cd98f00b204e9800998ecf8427e` |
| storage.objects | 0 | `d41d8cd98f00b204e9800998ecf8427e` |

```sql
select 'profiles' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.profiles t union all select 'photographer_profiles' tbl,count(*) n,md5(coalesce(string_agg((to_jsonb(t)-'updated_at')::text,'|' order by (to_jsonb(t)-'updated_at')::text),'')) fingerprint from public.photographer_profiles t union all select 'clients' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.clients t union all select 'services' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.services t union all select 'availability_rules' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.availability_rules t union all select 'availability_exceptions' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.availability_exceptions t union all select 'bookings' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.bookings t union all select 'invoices' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.invoices t union all select 'invoice_items' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.invoice_items t union all select 'payments' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.payments t union all select 'galleries' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.galleries t union all select 'conversations' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.conversations t union all select 'messages' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.messages t union all select 'reviews' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.reviews t union all select 'website_settings' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.website_settings t union all select 'website_content' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.website_content t union all select 'photographer_payment_settings' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.photographer_payment_settings t union all select 'photographer_stripe_accounts' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.photographer_stripe_accounts t union all select 'portfolio_items' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.portfolio_items t union all select 'website_featured_reviews' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.website_featured_reviews t union all select 'media' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.media t union all select 'media_favourites' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.media_favourites t union all select 'calendar_integrations' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.calendar_integrations t union all select 'notifications' tbl,count(*) n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) fingerprint from public.notifications t union all select 'storage.objects',count(*),md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) from storage.objects t
```
