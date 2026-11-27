import { getRequestConfig } from 'next-intl/server';
import { cookies } from 'next/headers';
import {
  DEFAULT_LOCALE,
  isValidLocale,
  LOCALE_COOKIE_NAME,
  getIntlLocaleTag,
  type AppLocale,
} from './config';

export async function getActiveLocale(): Promise<AppLocale> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(LOCALE_COOKIE_NAME)?.value;
  return isValidLocale(raw) ? raw : DEFAULT_LOCALE;
}

export default getRequestConfig(async () => {
  const locale = await getActiveLocale();
  const messages = (await import(`../../../messages/${locale}.json`)).default;

  return {
    locale,
    messages,
    timeZone: 'UTC',
    now: new Date(),
    formats: {
      number: {
        western: {
          numberingSystem: 'latn',
        },
      },
      dateTime: {
        editorial: {
          day: 'numeric',
          month: locale === 'ar' ? 'long' : 'short',
          year: 'numeric',
          numberingSystem: 'latn',
        },
      },
    },
  };
});

export { getIntlLocaleTag };
