# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# استودیوی محتوای مولتی‌ایجنت آرکان (فاز ۳ دوره)

پروژه‌ی آموزشی برای دانشجو؛ کلاینت «آرکان» فرضی است. کد، کامنت، پرامپت‌ها، UI و کامیت‌مسیج **فارسی** و RTL است. کامنت‌ها عمداً «چرا» و «درس آموزشی» را توضیح می‌دهند (اغلب با شرح باگ واقعی‌ای که پیش آمده) — همین سبک را حفظ کن و انتزاع زودهنگام اضافه نکن.

اسناد مرجع: `README.md` (معماری شش پایپ‌لاین و درس‌های هرکدام)، `راهنمای-آموزشی-ایجنت‌ها.md` (شرح تک‌تک ایجنت‌ها)، `arkan-blog-agents-claude-code-prompt.md` (پرامپت اولیه‌ی ساخت، spec-of-record). تغییر رفتار ایجنت‌ها معمولاً با به‌روزرسانی همین اسناد همراه است.

## دستورات

```
npm run dev      # پورت 3000؛ استودیو در /studio، بلاگ عمومی در /blog
npm run build    # تنها راه وارسی بعد از تغییر — تست و ESLint config وجود ندارد
```

`npm run lint` در package.json هست ولی چون کانفیگ ESLint ندارد، `next lint` به‌صورت تعاملی کانفیگ می‌خواهد؛ از آن استفاده نکن.
تنها متغیر اجباری `OPENROUTER_API_KEY` است (نمونه در `.env.local.example`). `.env.local` واقعی است؛ محتوایش را جایی نقل نکن.

## معماری کلان

استک: Next.js 14 App Router + AI SDK (`generateText` روی `@ai-sdk/openai-compatible` → OpenRouter) + Zod + Supabase اختیاری.

### شش پایپ‌لاین، شش ارکستریتور (کد، نه LLM)
هر نوع اجرا (`RunKind` در `src/lib/store/types.ts`) یک ارکستریتور در `src/lib/agents/` دارد:
`orchestrator.ts` (blog) · `repurpose-orchestrator.ts` · `instagram-orchestrator.ts` · `reels-orchestrator.ts` · `linkedin-orchestrator.ts` · `campaign-orchestrator.ts`.
ارکستریتور با کنترل جریان معمولی ایجنت‌ها را صدا می‌زند؛ هیچ «LLM مدیر»ی وجود ندارد و نباید اضافه شود.

### قرارداد اجرا و نمایش زنده
1. کلاینت (`src/components/studio/`) خودش `runId` (UUID) می‌سازد و POST می‌کند؛ درخواست تا پایان پایپ‌لاین باز می‌ماند (`maxDuration = 300`).
2. هم‌زمان `GET /api/pipeline/runs/[id]` را هر ۲ ثانیه poll می‌کند — برای همه‌ی پایپ‌لاین‌ها، نه فقط بلاگ (کمپین: `GET /api/campaigns/[id]` با `campaignId`).
3. هر گام با `makeStepRunner(run)` در `run-steps.ts` پیچیده می‌شود که `StepRecord` را هنگام شروع و پایان فوراً در store می‌نویسد. گام جدید را حتماً از همین مسیر ثبت کن.
4. اگر پروسه بمیرد، ردیف `running` می‌ماند؛ `stale-runs.ts` موقع **خواندن** اجرای بی‌صدا را (بیش از `MAX_STEP_MS` + ۲ دقیقه) به `error` تبدیل می‌کند. آستانه از `ai.ts` مشتق می‌شود؛ عدد جادویی نگذار.

کمپین (`/api/campaigns`) یک لایه بالاتر است: استراتژیست کمپین «روایت مادر» می‌سازد و چهار پایپ‌لاین را با `Promise.allSettled` **موازی** اجرا می‌کند، چون هر کانال ردیف `pipeline_runs` خودش را دارد. در بازآفرینی برعکس، اینستاگرام و لینکدین روی یک آرایه‌ی `steps` مشترک می‌نویسند و **باید ترتیبی بمانند** (موازی‌کردن، گام‌ها را گم می‌کند).

### هسته‌ی AI — `src/lib/ai.ts`
- `runAgentText` (فقط نویسنده‌ها) و `runAgentJSON` (بقیه): استخراج JSON از پاسخ → `zod.parse` → retry با بازگرداندن متن خطا به مدل. از `generateObject` استفاده نکن.
- یک حلقه‌ی تلاش واحد (`MAX_ATTEMPTS = 3`)، backoff، و `AbortSignal.timeout` روی هر فراخوانی (`CALL_TIMEOUT_MS`، پیش‌فرض ۹۰ ثانیه، قابل تنظیم با `AGENT_CALL_TIMEOUT_MS`). پاسخ خالی هم خطا حساب می‌شود.
- `fetch` سفارشی، `body.reasoning = { effort: "low" }` را تزریق می‌کند و با spread، `signal` را هم منتقل می‌کند. **این هک را حذف نکن** و موقع ویرایش، انتقال `signal` را نشکن (بدونش تایم‌اوت کار نمی‌کند و استودیو در لودینگ گیر می‌کند).
- مدل: `PIPELINE_MODEL` یا `google/gemini-2.5-flash`؛ `WRITER_MODEL` فقط برای نویسنده.

### الگوی هر ایجنت
فایل `src/lib/agents/<agent>.ts` با یک تابع `runX()`؛ اسکیمای Zod خروجی و `shapeHint` در `types.ts`؛ system prompt = متن ثابت + `COMPANY_PROFILE`/لحن از `src/lib/company.ts` + `lessonsBlockFor(agentId)`.
ایجنت جدیدی که باید درس بگیرد، باید به `AGENT_IDS` در `types.ts` اضافه شود (اسکیمای خروجی منتقد `z.enum(AGENT_IDS)` است).

### مرز «کد قطعی» در برابر «قضاوت LLM»
- چیزهای قابل‌شمارش (طول متا، H1، کلیدواژه، طول قلاب، تعداد اسلاید/هشتگ، CTA مجاز) در `seo-checks.ts` و `social-checks.ts` با کد سنجیده می‌شوند. وجود دعوت‌به‌اقدام یا کیفیت متن، قضاوت است و چک کدی نمی‌گیرد.
- در پایپ‌لاین‌های اجتماعی، **شکست هر چک قطعی به‌تنهایی بازنویسی را اجباری می‌کند**، حتی اگر ویراستار تأیید داده باشد. حلقه‌ی مشترک نویسنده ⇄ ویراستار در `social-loop.ts` (`writeAndReview`، ۱ دور) است؛ بلاگ حلقه‌ی خودش را در `orchestrator.ts` دارد (۲ دور).
- ویراستارها (`editor.ts`، `social-editor.ts`) فقط روبریک و ایرادها را از مدل می‌گیرند (`ReviewDraftSchema`)؛ امتیاز کل با `scoreFromRubric` و حکم approve/revise با کد حساب می‌شود. محاسبه را به پرامپت برنگردان.
- ناشر LLM نیست. بلاگ: `review.score >= APPROVE_THRESHOLD` (۷۵، در `editor.ts`) → published، وگرنه draft؛ تصمیم را جای دیگری دوباره نساز. محتوای اجتماعی همیشه `draft` است (انتشار خودکار عمداً پیاده نشده).
- گرفتن لینک در ریلز (`reels-source.ts`) کد است و گارد SSRF دارد؛ آن را دور نزن.

### منشأ داده بین ایجنت‌ها
خروجی تولیدشده‌ی مدل نباید در جایگاه «واقعیت انسانی» بنشیند. لینکدین با `observationIsTrusted` و ریلز با `ReelsSource.trusted` این را مشخص می‌کنند؛ در حالت غیرقابل‌اعتماد، ایجنت باید ادعای عددی را کیفی کند. هر مسیر جدیدی که خروجی یک ایجنت را ورودی دیگری می‌کند، همین پرچم را با خودش ببرد. در کمپین، `bigIdea` به راهنمای موضوع هر کانال چسبانده می‌شود تا کانال‌ها از تم دور نشوند.

### خودبهبودی
`critic.ts` بعد از هر اجرا (و از بازخورد انسانی `/api/feedback`) حداکثر ۳ درس می‌سازد؛ پرامپت منتقد از دو ثابت مشترک `CRITIC_CORE` و `RUN_ANALYSIS_DOCTRINE` ساخته می‌شود — برای پایپ‌لاین جدید، فقط جدول مسئولیت ایجنت‌ها را جدا بنویس. سقف ۸ درس فعال به‌ازای هر ایجنت (قدیمی‌ها بازنشسته می‌شوند)، ۵ تا به پرامپت تزریق می‌شود. خطای منتقد نباید اجرا را fail کند.

## ذخیره‌سازی

- الگوی Adapter: `getStore()` در `src/lib/store/index.ts` اگر `NEXT_PUBLIC_SUPABASE_URL` و `SUPABASE_SERVICE_ROLE_KEY` هر دو ست باشند `SupabaseStore` و وگرنه `MemoryStore` می‌دهد. بقیه‌ی کد فقط با اینترفیس `BlogStore` کار می‌کند. `MemoryStore` روی Vercel کار نمی‌کند (هر درخواست instance دیگری است) و کرون بدون Supabase رد می‌شود.
- افزودن فیلد = تغییر هم‌زمان `store/types.ts`، `memory.ts`، نگاشت‌های `toRow/fromRow` در `supabase.ts` (snake_case ↔ camelCase) و `supabase/schema.sql`.
- کلاینت Supabase با `db: { schema: "arkan" }` و `fetch` با `cache: "no-store"` ساخته می‌شود؛ بدون اولی خطای PGRST205 و بدون دومی داده‌ی کهنه از Data Cache نکست می‌آید. هیچ‌کدام را حذف نکن.
- `supabase/schema.sql` بدون ابزار migration و idempotent است (`create … if not exists`، `alter … add column if not exists`، drop/add برای constraint). تغییر اسکیما را به همین سبک به انتهای فایل اضافه کن.
- ⚠️ نام جدول‌ها در `schema.sql` پیشوند اسکیما ندارند، ولی جدول‌های زنده در اسکیمای `arkan` هستند و دیتابیس با CRM و پروژه‌های دیگر مشترک است. موقع اجرا اسکیما را صریح کن (`set search_path to arkan;` یا پیشوند `arkan.`) و برای جدول تازه `grant all on arkan.<table> to service_role;` بزن؛ اسکیمای `arkan` دسترسی پیش‌فرض ندارد. RLS در این پروژه نیست.
- نام جدول کمپین عمداً `content_campaigns` است، چون `campaigns` مال CRM است و `create table if not exists` روی تصادف نام بی‌صدا هیچ کاری نمی‌کند. جدول جدید را با پیشوند دامنه نام‌گذاری کن.
- ستون `pipeline_runs.kind` عمداً check constraint ندارد (نوع اجرای جدید بدون تغییر SQL)؛ شکل `social_posts` با constraint‌های `social_posts_format_check` و `social_posts_shape` قفل شده و قالب جدید باید آن‌ها را هم به‌روز کند.

## امنیت و دیپلوی

- `isStudioAuthorized()` (`src/lib/auth.ts`) هدر `x-studio-password` را چک می‌کند و **اگر `STUDIO_PASSWORD` ست نباشد همه‌چیز باز است**. کلاینت رمز را در localStorage نگه می‌دارد (`components/studio/api.ts`). هر route مدیریتی جدید باید با همین گارد شروع شود.
- `/api/cron/weekly` (کرون `vercel.json`، دوشنبه‌ها ۰۶:۰۰ UTC، یک اجرای بلاگ) در پروداکشن بدون `CRON_SECRET` با 503 رد می‌شود و در توسعه باز است.
- هر اجرای بلاگ ≈ ۱۰–۱۵ فراخوانی مدل؛ کمپین ≈ ۴۰–۵۰ و ممکن است از سقف زمانی تابع بگذرد — برای همین UI به poll تکیه می‌کند، نه به پاسخ POST.

## برند

قواعد برند در `company.ts` و برندگاید ریشه‌ی ورک‌اسپیس (`../arkan-brand-guide.md`) است و در تناقض، برندگاید اولویت دارد: خطاب همیشه «شما»، و CTA فقط به محصولات واقعی آرکان (مثلاً «ثبت‌نام دوره» عمداً حذف شد چون آرکان دوره نمی‌فروشد). فهرست CTAهای ریلز جدا از پرامپت در `reels-cta.ts` است. پالت Tailwind: pine/brass/bone/sand/ink/slate.
