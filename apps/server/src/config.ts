import { z } from 'zod';

const list = z.string().transform((s) => s.split(',').map((v) => v.trim()).filter(Boolean));

const CLOUDINARY_VARS = ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'] as const;

export const Config = z.object({
  MONGODB_URI: z.string().regex(/^mongodb(\+srv)?:\/\//),
  MONGODB_DB: z.string().min(1).default('clipply'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  /** Creates accounts and adds devices to them (which then wait for approval); never unlocks clips. */
  SIGNUP_PASSWORD: z.string().min(12, 'SIGNUP_PASSWORD must be at least 12 characters'),
  /** Where encrypted blobs live: Cloudinary (serverless deployments) or this server's disk (self-hosted). */
  STORAGE: z.enum(['cloudinary', 'disk']).default('cloudinary'),
  /** Blob directory when STORAGE=disk; must survive restarts (a Docker volume). */
  STORAGE_DIR: z.string().min(1).default('/data/blobs'),
  CLOUDINARY_CLOUD_NAME: z.string().min(1).optional(),
  CLOUDINARY_API_KEY: z.string().min(1).optional(),
  CLOUDINARY_API_SECRET: z.string().min(1).optional(),
  CRON_SECRET: z.string().min(16),
  CORS_ORIGINS: list.default([]),
}).superRefine((c, ctx) => {
  if (c.STORAGE !== 'cloudinary') return;
  for (const name of CLOUDINARY_VARS) if (!c[name]) ctx.addIssue({ code: 'custom', path: [name], message: 'required when STORAGE=cloudinary' });
});
export type Config = z.infer<typeof Config>;

/** Fails fast with the names of missing variables, never their values. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  // `NAME=` in an env file means unset, not an empty value.
  const parsed = Config.safeParse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== '')));
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`invalid server configuration: ${fields}`);
  }
  return parsed.data;
}
