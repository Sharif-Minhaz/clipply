import { consoleSink, createLogger } from '@clipply/logger';

import { ClipplyNative } from './native';

/** Logcat plus a size-capped file on the phone (LogFile.kt); Settings, Problem log saves a copy. */
export const log = createLogger('mobile', {
  sink: (record) => {
    consoleSink(record);
    // Logging must never take the app down; the console copy above still exists.
    void ClipplyNative.logAppend({ line: JSON.stringify(record) }).catch(() => undefined);
  },
});
