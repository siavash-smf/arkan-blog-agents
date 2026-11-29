import "server-only";
import { MAX_STEP_MS } from "@/lib/ai";
import { getStore, type PipelineRun } from "@/lib/store";

/**
 * تشخیص «اجرای مرده» — دومین نیمه‌ی درمانِ همان باگِ گیرکردن در لودینگ.
 *
 * تایم‌اوت در lib/ai.ts وقتی جواب می‌دهد که *پروسه زنده باشد*: درخواست لغو
 * می‌شود، خطا بالا می‌آید و ارکستریتور آن را در دیتابیس ثبت می‌کند.
 *
 * ولی اگر خودِ پروسه بمیرد — دیو سرور ری‌استارت شود، لپ‌تاپ بخوابد، یا
 * تابع Vercel به سقف maxDuration بخورد — هیچ کدی اجرا نمی‌شود که ردیف را
 * به‌روز کند. ردیف تا ابد `running` می‌ماند و استودیو تا ابد اسپینر نشان
 * می‌دهد، چون polling فقط با status غیر از running متوقف می‌شود.
 *
 * پس وضعیت «مرده» را باید موقع *خواندن* تشخیص داد، نه موقع نوشتن.
 *
 * نکته‌ی آموزشی: این الگو در هر سیستم کارِ پس‌زمینه‌ای لازم است. هیچ کارگری
 * نمی‌تواند مرگ خودش را گزارش کند؛ کسی که وضعیت را می‌خواند باید بتواند
 * «سکوت طولانی» را از «هنوز در حال کار» تشخیص بدهد.
 */

/**
 * آستانه‌ی سکوت. از سقف زمانی یک گام حساب می‌شود، نه عدد جادویی: یک گام
 * می‌تواند در بدترین حالت MAX_STEP_MS طول بکشد (همه‌ی تلاش‌ها تایم‌اوت)، پس
 * فقط بعد از آن + یک حاشیه‌ی امن می‌توانیم مطمئن باشیم کسی پشت این اجرا نیست.
 */
export const STALE_AFTER_MS = MAX_STEP_MS + 2 * 60_000;

/** آخرین نشانه‌ی حیات اجرا: جدیدترین زمانی که چیزی در آن ثبت شده */
function lastActivityAt(run: PipelineRun): number {
  const stamps = [
    run.createdAt,
    ...run.steps.flatMap((s) => [s.startedAt, s.finishedAt]),
  ].filter((s): s is string => Boolean(s));

  return stamps.reduce((newest, s) => {
    const t = Date.parse(s);
    return Number.isNaN(t) ? newest : Math.max(newest, t);
  }, 0);
}

export function isStalled(run: PipelineRun, now = Date.now()): boolean {
  if (run.status !== "running") return false;
  return now - lastActivityAt(run) > STALE_AFTER_MS;
}

const STALE_MESSAGE =
  "اجرا نیمه‌کاره متوقف شد — پروسه‌ی پایپ‌لاین بدون ثبت نتیجه از بین رفت " +
  "(ری‌استارت سرور، خواب سیستم، یا رسیدن به سقف زمانی تابع). دوباره اجرا کنید.";

/**
 * اگر اجرا مرده باشد، وضعیتش را در دیتابیس اصلاح می‌کند و نسخه‌ی اصلاح‌شده
 * را برمی‌گرداند؛ وگرنه همان اجرا را دست‌نخورده پس می‌دهد.
 */
export async function reconcileStalledRun(run: PipelineRun): Promise<PipelineRun> {
  if (!isStalled(run)) return run;

  const finishedAt = new Date().toISOString();
  const steps = run.steps.map((s) =>
    s.status === "running"
      ? { ...s, status: "error" as const, summary: STALE_MESSAGE, finishedAt }
      : s
  );
  const patch = { status: "error" as const, error: STALE_MESSAGE, steps, finishedAt };

  // اگر نوشتن شکست بخورد هم نباید خواندن را بشکند؛ دفعه‌ی بعد دوباره تلاش می‌شود.
  try {
    await getStore().updateRun(run.id, patch);
  } catch {
    /* بی‌صدا — خروجیِ اصلاح‌شده را در هر صورت به کلاینت می‌دهیم */
  }
  return { ...run, ...patch };
}

export async function reconcileStalledRuns(runs: PipelineRun[]): Promise<PipelineRun[]> {
  return Promise.all(runs.map(reconcileStalledRun));
}
