import { test as base, expect, type Locator } from '@playwright/test';

/** `mask` covers elements such as passwords or personal data before the screenshot is taken. */
type StepOptions = { mask?: Locator[] };
type Step = (title: string, action: () => Promise<unknown>, options?: StepOptions) => Promise<void>;

export const test = base.extend<{ manualStep: Step }>({
  manualStep: async ({ page }, use, info) => {
    await use(async (title, action, options) => {
      await base.step(title, async () => {
        await action();
        await info.attach('boom-doc:' + title, {
          body: await page.screenshot({ animations: 'disabled', mask: options?.mask }),
          contentType: 'image/png',
        });
      });
    });
  },
});
export { expect };
