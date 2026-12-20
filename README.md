# Coach Booking · نظام حجز مدرب شخصي

نظام حجز خفيف لمدرب شخصي: صفحة تعريف، حجز باقة من الجوال، رابط خاص لكل زبون، وتطبيق للمدرب يدير فيه أسبوعه. بدون سيرفر ولا اشتراكات، على خطة Cloudflare المجانية.

A lightweight booking system for a personal trainer: landing page, mobile package booking, a private link per client, and a coach app to run the week. Runs on Cloudflare's free tier.

## المكونات · What's inside

| | |
|---|---|
| `site/` | صفحات ثابتة (HTML + JS بدون build) · static pages, no build step |
| `site/index.html` | صفحة التعريف والباقات، عربي وإنجليزي · landing page, AR/EN |
| `site/book/` | الزبون يختار الباقة والأيام والوقت · client picks package, days and time |
| `site/me/` | رابط الزبون: جلساته، القبول، الإلغاء · client's private page |
| `site/admin/` | تطبيق المدرب (PWA) · coach app |
| `api/` | Cloudflare Worker + D1 |

## المزايا · Features

- باقات بعدد جلسات وأيام بالأسبوع ومدة صلاحية، وجلسة تقييم مجانية مرة لكل رقم
- الزبون يحجز مرة وحدة، والنظام يولّد كل مواعيد الباقة
- المدرب يقبل أو يقترح أوقات بديلة أو يعتذر، والرسالة جاهزة للواتساب
- عرض الأسبوع مع تنبيه التداخل وتقدير وقت التنقل بين المناطق
- إلغاء متأخر يُحسب جلسة، وتعويض الجلسات
- صورة بطاقة للزبون (جلسات منتهية وباقية) تنرسل على الواتساب
- Packages, free first assessment, auto-generated sessions, accept / propose / decline with ready WhatsApp messages
- Week view with clash and travel-time warnings, late-cancel policy, make-up sessions, shareable client card image

## الإعداد · Setup

**1. Database**

```bash
cd api
npx wrangler d1 create coach-booking          # copy the id into wrangler.jsonc
npx wrangler d1 execute coach-booking --remote --file=schema.sql
```

**2. Coach key**

The coach app authenticates with a long random key. Only its SHA-256 hash is stored in D1:

```bash
KEY=$(openssl rand -base64 33 | tr -d '/+=')
HASH=$(printf %s "$KEY" | shasum -a 256 | cut -d' ' -f1)
npx wrangler d1 execute coach-booking --remote \
  --command "INSERT INTO settings(k,v) VALUES('admin_key_hash','\"$HASH\"')"
echo "$KEY"   # keep it private
```

**3. Settings** in `api/wrangler.jsonc` → `vars`:

| | |
|---|---|
| `ALLOWED_ORIGINS` | domains serving `site/`, comma separated |
| `TIMEZONE` | coach's time zone, e.g. `Asia/Riyadh` |
| `COUNTRY_CODE`, `LOCAL_MIN`, `LOCAL_MAX` | phone country code and local number length |
| `COACH_PHONE` | coach WhatsApp, digits only |

Packages and prices are in `PLANS` at the top of `api/src/index.js`. Working hours default to 08:00–19:00 start times and can be overridden in the `settings` table (`hours`).

**4. Deploy the API**

```bash
npx wrangler deploy
```

**5. Site**

Edit `site/app/config.js` (API URL, WhatsApp, country code, site URL), then serve `site/` from any static host: Cloudflare Pages, GitHub Pages, Netlify.

- Coach name, texts and prices on the pages: search for `Sam` / `سامي` and `$99`.
- Areas for travel warnings: `AREAS` in `site/app/core.js`.
- Coach photo: replace `site/coach.svg`.

Open the coach app at `site/admin/#k=YOUR_KEY` once on the coach's phone, then add it to the home screen.

## الخصوصية · Privacy

- لا حسابات ولا كلمات مرور للزبون: رابط خاص فيه رمز عشوائي، والمدرب يقدر يجدده.
- المفتاح محفوظ كـ hash فقط، والـ API يقبل الطلبات من النطاقات المسموحة.
- No client accounts: each client gets a random private link the coach can rotate. The coach key is stored only as a hash.

## الرخصة · License

MIT
