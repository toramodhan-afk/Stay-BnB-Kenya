# Stay BNB

Static front end backed by Supabase for guest accounts, host email-code sign-in, and property listings.

## Connect Supabase

1. Create a Supabase project.
2. In the Supabase SQL Editor, run [`supabase/schema.sql`](./supabase/schema.sql). This creates profiles, listings, calendar feeds, private iCal export tokens, imported availability blocks, booking holds, the admin operations tables, private inspection storage policies, indexes, RLS policies, and the profile-on-sign-up trigger.
3. In `js/supabase-config.js`, set `SUPABASE_URL` and `SUPABASE_ANON_KEY` using the project URL and the public anon/publishable key. Never put a `service_role` or secret key in browser code.
4. In Supabase Authentication settings, enable email sign-up and email OTP. Configure the email OTP template to display `{{ .Token }}` so hosts can enter the emailed code. Add the local and production website URLs to the allowed redirect/site URL settings. Configure custom SMTP before production so host codes are delivered reliably; Supabase's default email sender is rate-limited.
5. Link the Supabase CLI to the project and deploy both Edge Functions:

   ```sh
   supabase link --project-ref YOUR_PROJECT_REF
   supabase functions deploy sync-ical
   supabase functions deploy ical-export
   ```

   The function settings in [`supabase/config.toml`](./supabase/config.toml) disable platform JWT verification because each function performs its own authorization. `sync-ical` accepts a host's Supabase session for manual sync and a service key only for scheduled runs. `ical-export` uses an unguessable private token and returns only unavailable date ranges, never guest details.

6. Enable the Supabase `pg_cron`, `pg_net`, and Vault extensions. Store the project URL and service-role key in Vault (never in browser code), then create a one-minute schedule in the SQL Editor. Replace the URL and secret placeholders before running:

   ```sql
   select vault.create_secret('https://YOUR_PROJECT_REF.supabase.co', 'staybnb_project_url');
   select vault.create_secret('YOUR_SERVICE_ROLE_KEY', 'staybnb_service_role_key');

   select cron.schedule(
     'stay-bnb-ical-sync',
     '* * * * *',
     $$
     select net.http_post(
       url := (select decrypted_secret from vault.decrypted_secrets
               where name = 'staybnb_project_url') || '/functions/v1/sync-ical',
       headers := jsonb_build_object(
         'Content-Type', 'application/json',
         'apikey', (select decrypted_secret from vault.decrypted_secrets
                    where name = 'staybnb_service_role_key'),
         'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets
                                        where name = 'staybnb_service_role_key')
       ),
       body := '{"mode":"scheduled"}'::jsonb
     );
     $$
   );
   ```

   The worker claims up to 300 due feeds per minute and schedules each source for another check about 15 minutes later. At 4,000 connected feeds this is sized to drain roughly one polling cycle in about 14 minutes, assuming the feeds respond promptly. Review failed syncs on the host's Calendar Sync page. To stop the schedule, run `select cron.unschedule('stay-bnb-ical-sync');`.

7. Open the project using VS Code Live Server or another local web server. Do not open the HTML files using `file://`; ES modules need an HTTP origin.

Guests register and sign in with email and password; guest signup requires matching password and confirmation fields. Hosts register and sign in using email OTP only. Guest email confirmations depend on the Supabase Auth email-confirmation setting.

## Listings and scale

The public listings page fetches 24 published records at a time; it does not download the full catalog. Database filters, ordering, and indexes support thousands of listings. Host-submitted listings are private with `pending` status until an administrator approves them. Row-level security lets active hosts edit or remove their own pending listings, but hosts cannot publish listings themselves. Use the Admin Operations Center below to review them.

## Guest discovery

The home and search pages pass destination, dates, guest count, and a resident/non-resident profile to published-listing search. Destination and capacity filters use the current listing fields; dates are passed to the booking request and availability is checked there, not as a live search guarantee. Resident and non-resident profiles currently display the same listing price until pricing rules and data are configured. Property ratings, amenity filters, map pins, and split-screen maps are not implemented because listings do not yet have review, amenity, or coordinate data. SGR and safari promotions are marked as coming soon and cannot be booked. Destination guide pages link to the current published listings and do not imply that matching inventory exists.

## Admin access and operations

After running the schema and creating the first trusted account, grant it admin access manually in the Supabase SQL Editor. Replace the email with the exact account you control:

```sql
insert into public.platform_admins (user_id)
select id
from auth.users
where lower(email) = lower('ADMIN_EMAIL')
on conflict (user_id) do nothing;
```

Never add an Admin option to public registration. Admin access is stored separately from guest/host account types, cannot be granted by browser code, and is checked by RLS and admin-only RPCs. The administrator signs in at `login.html` using their existing guest password or host email code, then opens `admin.html`.

The Admin Operations Center can approve/reject pending listings, set or remove a public Verified badge, attach private inspection videos (MP4/MOV/WebM, max 100 MB), view booking requests, record/resolve check-in disputes, suspend/restore accounts, triage authenticated support tickets, and track manually attributed regional ambassador referrals. Inspection videos are private and the dashboard creates short-lived signed links.

Suspending a host archives that host's published listings and removes their Verified badge. Restoring the account does not republish listings automatically; an administrator must review and restore each listing. This app-level suspension blocks platform operations but does not disable Supabase sign-in or revoke existing sessions; use Supabase Auth admin controls if full account access revocation is required. Recent audit entries are retained in `admin_audit_log`.

The dashboard lists the latest 100 pending, published, and archived listings; the latest 200 profiles; and the latest 100 bookings, disputes, and support tickets. It uses bounded queries rather than downloading the whole catalog.

Bookings are currently 15-minute holds and are not paid or confirmed reservations. The dashboard does not issue refunds, collect payments, calculate commission/tax/VAT, or pay hosts. Financials remain unavailable until a payment provider and business rules are chosen. Ambassador booking counts are booking requests, not completed or paid stays.

The listing form stores an optional cover image URL. Use HTTPS image URLs. Listing photos are not uploaded to Supabase Storage yet.

## Current scope

Implemented in the front end and schema: account registration, guest password sign-in, host email OTP, listing submission and pagination, public Verified badges, the admin operations page, support-ticket intake, featured/public listing reads, filters, property detail reads, and home-page account shortcuts. Sample property cards have been removed; only published Supabase listings are displayed after Supabase is configured. The Supabase URL/key in `js/supabase-config.js` are currently blank, so apply and test the schema and admin workflows in a Supabase staging project before production.

## Availability and iCal limits

Hosts can manage calendar feeds at `calendar.html`. Add an external HTTPS iCal feed to import blocked dates, then copy that property's private Stay BNB export URL into the external service's iCal import field. Feed URLs are only readable by the listing host and the server-side sync function. The sync function rejects redirects, non-HTTPS URLs, private/reserved DNS results, oversized feeds, and feeds that take too long to respond. It accepts individual reservation events; recurring `RRULE` events are not supported. Failed imports retain the last successfully imported dates rather than accidentally reopening the calendar.

The database creates a 15-minute pending hold for a guest booking request and rejects overlapping local holds, confirmed stays, and imported blocked dates. These holds are not payments or confirmed reservations; payment processing and a host booking-confirmation dashboard still need to be built. An imported external booking can still arrive after a local request during the feed delay, and other booking sites choose their own export polling schedule. iCal is therefore best-effort synchronization, not a guarantee of zero cross-platform double bookings. An integrated channel manager with provider APIs/webhooks is needed for faster, stronger coordination.

The language selector is available across all pages and remembers the visitor's choice in their browser. The included languages are English, Kiswahili, French, Arabic (right-to-left layout), Spanish, German, Portuguese, Simplified Chinese, Hindi, Italian, and Japanese. Property titles and descriptions entered by hosts are displayed as written; the interface does not automatically translate user-generated listing content.
