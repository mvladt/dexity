import { z } from 'zod';

const isProd = process.env.NODE_ENV === 'production';

const envSchema = z
  .object({
    PORT: z.coerce.number().int().positive().default(3000),
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    DEEPSEEK_API_KEY: z.string().min(1),
    DEEPSEEK_BASE_URL: z.string().url().default('https://api.deepseek.com'),
    DATABASE_PATH: z.string().min(1),
    SMTP_USER: z.string().min(1).optional(),
    SMTP_PASSWORD: z.string().min(1).optional(),
    SMTP_HOST: z.string().min(1).default('smtp.yandex.ru'),
    LIMIT_FREE_USD: z.coerce.number().positive().default(0.05),
    LIMIT_PRO_USD: z.coerce.number().positive().default(0.5),
    LIMIT_TOTAL_USD: z.coerce.number().positive().default(1),
  })
  .superRefine((data, ctx) => {
    const hasUser = Boolean(data.SMTP_USER);
    const hasPassword = Boolean(data.SMTP_PASSWORD);
    if (isProd && (!hasUser || !hasPassword)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SMTP_USER'],
        message: 'SMTP_USER и SMTP_PASSWORD обязательны в production',
      });
    } else if (hasUser !== hasPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SMTP_PASSWORD'],
        message: 'SMTP_USER и SMTP_PASSWORD задаются вместе',
      });
    }
  });

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment variables:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = parsed.data;
