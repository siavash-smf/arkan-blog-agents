import "server-only";
import { generateText } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { z } from "zod";

/**
 * هسته‌ی AI — همان الگوی فاز ۲: همه‌ی مدل‌ها از طریق OpenRouter.
 *
 * دو کمکی اصلی این فایل، سنگ‌بنای همه‌ی ایجنت‌ها هستند:
 * - runAgentText: خروجی متنی آزاد (برای نویسنده)
 * - runAgentJSON: خروجی ساخت‌یافته + اعتبارسنجی Zod + تلاش مجدد
 *
 * نکته‌ی آموزشی: به‌جای اتکا به JSON mode مدل‌ها (که بین مدل‌های مختلف
 * OpenRouter ناسازگار است)، خودمان JSON را از پاسخ استخراج و با Zod
 * اعتبارسنجی می‌کنیم و اگر خراب بود، خطا را به مدل برمی‌گردانیم تا اصلاح کند.
 * این الگوی «validate + retry» در هر سیستم ایجنتی واقعی لازم است.
 */

/**
 * سقف زمانی هر فراخوانی مدل (میلی‌ثانیه).
 *
 * چرا حیاتی است: `fetch` در Node هیچ timeout پیش‌فرضی ندارد. اگر اتصال به
 * OpenRouter نیمه‌باز بماند — پاسخ اصلاً شروع نشود یا وسط راه متوقف شود —
 * Promise هرگز settle نمی‌شود. یعنی نه خطایی throw می‌شود، نه گام تمام
 * می‌شود، نه catch ارکستریتور اجرا می‌شود. رکورد گام تا ابد `running` می‌ماند
 * و استودیو تا ابد اسپینر نشان می‌دهد.
 *
 * این دقیقاً همان چیزی است که در اجرای ۱۴ سپتامبر ۲۰۲۶ افتاد: گام
 * «ویراستار — بازبینی ۲» شروع شد و هرگز تمام نشد، در حالی که همان ایجنت
 * در بازبینی اول فقط ۱۸ ثانیه طول کشیده بود.
 *
 * درمان: هر فراخوانی یک AbortSignal زمان‌دار دارد. تایم‌اوت به‌جای «معلق
 * ماندن برای همیشه»، یک خطای عادی می‌شود که هم retry می‌خورد و هم اگر همه‌ی
 * تلاش‌ها شکست خوردند، به‌شکل خطای گام در دیتابیس ثبت می‌شود.
 *
 * چرا ۹۰ ثانیه: در اجراهای واقعی هیچ ایجنتی بیش از ۲۱ ثانیه نگرفته (حتی
 * نویسنده با سقف ۱۲۰۰۰ توکن). ۹۰ ثانیه یعنی چهار برابر کندترین فراخوانیِ
 * دیده‌شده — به اندازه‌ای بالا که یک روز شلوغ OpenRouter را تحمل کند، و به
 * اندازه‌ای پایین که هنگ را زودتر از سقف maxDuration مسیر (۳۰۰ ثانیه) بگیرد.
 */
export const CALL_TIMEOUT_MS = Number(process.env.AGENT_CALL_TIMEOUT_MS) || 90_000;

/**
 * حداکثر تلاش برای هر ایجنت.
 *
 * قبلاً runAgentJSON دور runAgentText پیچیده بود و هر کدام حلقه‌ی تلاش
 * خودشان را داشتند: ۲×۳ = تا ۶ فراخوانی مدل برای یک گام، آن هم بدون اینکه
 * خطای «پاسخ خالی» به مدل برگردانده شود. حالا حلقه یکی است تا هم سقف زمانی
 * گام قابل‌محاسبه باشد و هم هر تلاش دوباره، بازخورد خطای قبلی را ببیند.
 */
export const MAX_ATTEMPTS = 3;

/** فاصله‌ی بین تلاش‌ها — یک خطای گذرا (مثل ۴۲۹) نباید هر سه تلاش را یکجا بسوزاند */
const BACKOFF_MS = 1_500;

/**
 * بیشترین زمانی که یک گام می‌تواند به‌طور مشروع طول بکشد (وقتی همه‌ی
 * تلاش‌ها تایم‌اوت بخورند). تشخیص «اجرای مرده» در stale-runs.ts روی همین
 * عدد بنا شده تا حدس نزنیم.
 */
export const MAX_STEP_MS = MAX_ATTEMPTS * CALL_TIMEOUT_MS + (MAX_ATTEMPTS - 1) * BACKOFF_MS;

export function getOpenRouter() {
  return createOpenAICompatible({
    name: "openrouter",
    baseURL: process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1",
    apiKey: process.env.OPENROUTER_API_KEY ?? "",
    headers: {
      "HTTP-Referer": "https://github.com/siavash-smf/arkan-blog-agents",
      "X-Title": "Arkan Blog Agents",
    },
    // محدودکردن reasoning به سطح پایین (همان درسِ فاز ۲):
    // برخی مدل‌ها استدلال اجباری دارند و ممکن است کل بودجه‌ی توکن را صرف آن کنند.
    fetch: (async (url: string, options: RequestInit | undefined) => {
      if (options?.body && typeof options.body === "string") {
        try {
          const body = JSON.parse(options.body);
          body.reasoning = { effort: "low" };
          // توجه: spread، فیلد signal را هم منتقل می‌کند؛ بدون آن تایم‌اوت
          // بالادستی به fetch نمی‌رسید و دوباره همان هنگ را داشتیم.
          options = { ...options, body: JSON.stringify(body) };
        } catch {
          /* اگر بدنه JSON نبود، دست‌نخورده بماند */
        }
      }
      return fetch(url, options);
    }) as typeof fetch,
  });
}

export function isConfigured(): boolean {
  return Boolean(process.env.OPENROUTER_API_KEY);
}

/** مدل پیش‌فرض همه‌ی ایجنت‌ها؛ برای نویسنده می‌توان مدل قوی‌تر جدا تعیین کرد */
export function defaultModel(): string {
  return process.env.PIPELINE_MODEL || "google/gemini-3.8-flash";
}

export function writerModel(): string {
  return process.env.WRITER_MODEL || defaultModel();
}

export type AgentCallOptions = {
  /** نام ایجنت — فقط برای پیام‌های خطای خواناتر */
  agent: string;
  system: string;
  prompt: string;
  model?: string;
  temperature?: number;
  maxOutputTokens?: number;
  /** سقف زمانی این فراخوانی؛ پیش‌فرض CALL_TIMEOUT_MS */
  timeoutMs?: number;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** پیام خطای خوانا — تایم‌اوت/لغو را از خطاهای دیگر جدا می‌کند */
function describeError(err: unknown, timeoutMs: number): string {
  const name = (err as { name?: string } | null)?.name ?? "";
  const message = err instanceof Error ? err.message : String(err);
  if (/^(Timeout|Abort)Error$/.test(name) || /abort|timed? ?out/i.test(message)) {
    return `مدل در ${Math.round(timeoutMs / 1000)} ثانیه پاسخ نداد و درخواست لغو شد`;
  }
  return message;
}

/**
 * یک فراخوانی مدل — بدون retry، اما با تایم‌اوت.
 * «پاسخ خالی» را هم خطا می‌شمارد تا مثل بقیه‌ی خطاها retry بخورد.
 */
async function callModel(opts: AgentCallOptions): Promise<string> {
  const openrouter = getOpenRouter();
  const model = openrouter(opts.model ?? defaultModel());
  const result = await generateText({
    model,
    system: opts.system,
    prompt: opts.prompt,
    temperature: opts.temperature ?? 0.7,
    maxOutputTokens: opts.maxOutputTokens ?? 8000,
    abortSignal: AbortSignal.timeout(opts.timeoutMs ?? CALL_TIMEOUT_MS),
  });
  if (!result.text.trim()) {
    throw new Error("پاسخ خالی بود (احتمالاً بودجه‌ی توکن صرف reasoning شد)");
  }
  return result.text;
}

/** اجرای یک ایجنت با خروجی متنی آزاد */
export async function runAgentText(opts: AgentCallOptions): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? CALL_TIMEOUT_MS;
  let lastErr = "";

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await callModel(opts);
    } catch (err) {
      lastErr = describeError(err, timeoutMs);
      if (attempt < MAX_ATTEMPTS) await sleep(attempt * BACKOFF_MS);
    }
  }
  throw new Error(
    `ایجنت «${opts.agent}» بعد از ${MAX_ATTEMPTS} تلاش پاسخ معتبری نداد: ${lastErr}`
  );
}

/** استخراج اولین شیء JSON از متن (مدل‌ها گاهی دور آن توضیح یا ``` می‌گذارند) */
function extractJson(text: string): string {
  const cleaned = text.replace(/```(?:json)?/g, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("هیچ شیء JSON در پاسخ پیدا نشد.");
  }
  return cleaned.slice(start, end + 1);
}

export type AgentJSONOptions<T> = AgentCallOptions & {
  /** اسکیمای Zod برای اعتبارسنجی خروجی */
  schema: z.ZodType<T>;
  /** نمونه‌ی شکل خروجی که داخل پرامپت به مدل نشان داده می‌شود */
  shapeHint: string;
};

/**
 * اجرای یک ایجنت با خروجی JSON اعتبارسنجی‌شده.
 * هر تلاش ناموفق (JSON خراب، اسکیمای نامطابق، پاسخ خالی، تایم‌اوت) خطایش را
 * به‌عنوان بازخورد به تلاش بعدی می‌دهد.
 */
export async function runAgentJSON<T>(opts: AgentJSONOptions<T>): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? CALL_TIMEOUT_MS;
  const jsonInstruction =
    `\n\n— قالب خروجی —\n` +
    `خروجی تو باید «فقط» یک شیء JSON معتبر باشد؛ بدون هیچ توضیح، مقدمه یا \`\`\`.\n` +
    `دقیقاً با این ساختار:\n${opts.shapeHint}`;

  let lastError = "";
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const retryNote = lastError
      ? `\n\nتلاش قبلی‌ات معتبر نبود. خطا: ${lastError}\nاین بار فقط JSON معتبر مطابق ساختار بده.`
      : "";

    try {
      const text = await callModel({
        ...opts,
        prompt: opts.prompt + jsonInstruction + retryNote,
        // خروجی ساخت‌یافته با دمای پایین‌تر پایدارتر است
        temperature: opts.temperature ?? 0.4,
      });
      return opts.schema.parse(JSON.parse(extractJson(text)));
    } catch (err) {
      lastError = describeError(err, timeoutMs).slice(0, 500);
      if (attempt < MAX_ATTEMPTS) await sleep(attempt * BACKOFF_MS);
    }
  }
  throw new Error(
    `ایجنت «${opts.agent}» بعد از ${MAX_ATTEMPTS} تلاش خروجی معتبر نداد: ${lastError}`
  );
}
