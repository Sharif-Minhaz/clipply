import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'co.lazycoders.clipply',
  appName: 'Clipply',
  webDir: 'dist',
  // Bridge logging serializes every plugin result (including encrypted rows) into logcat: slow and noisy.
  loggingBehavior: 'none',
  plugins: {
    // History rows are already ciphertext; SQLCipher would add a second key to manage for no gain.
    CapacitorSQLite: { androidIsEncryption: false },
    // Kept until the app has drawn its first screen (App hides it); the duration only caps a start that never gets there.
    SplashScreen: { launchAutoHide: true, launchShowDuration: 10_000, launchFadeOutDuration: 150 },
  },
};

export default config;
