/// <reference types="electron-vite/node" />

/** Build-time configuration (apps/desktop/.env, see .env.example). Unset = no default server: people enter theirs. */
interface ImportMetaEnv {
  readonly MAIN_VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
