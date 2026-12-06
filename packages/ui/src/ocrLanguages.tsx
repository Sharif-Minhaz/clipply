import { Languages } from 'lucide-react';
import { OCR_LANGUAGE_LABEL, OcrLanguage } from '@clipply/shared-schemas';

import { ActionSelect } from './components';
import { useStoredChoice } from './hooks';
import { SwitchRow } from './settings';

/** Which scripts text recognition looks for. The language data is in the app; nothing is downloaded. */
export function OcrLanguageRows({ value, onChange }: { value: readonly OcrLanguage[]; onChange: (v: OcrLanguage[]) => void }) {
  return (
    <>
      {OcrLanguage.options.map((l) => (
        <SwitchRow key={l} label={OCR_LANGUAGE_LABEL[l]} checked={value.includes(l)} onChange={(on) => onChange(OcrLanguage.options.filter((x) => (x === l ? on : value.includes(x))))} />
      ))}
    </>
  );
}

export const OCR_LANGUAGES_NOTE = 'English is always read. Each language adds a pass over the image, so a scan takes longer. Everything runs on this device.';

/** What one scan reads: the languages from Settings, English only, or one language (English is always read too). */
export type ScanLanguage = 'default' | 'eng' | OcrLanguage;

const SCAN_LANGUAGES: ReadonlyArray<{ value: ScanLanguage; label: string }> = [
  { value: 'default', label: 'Default languages' },
  { value: 'eng', label: 'English only' },
  ...OcrLanguage.options.map((l) => ({ value: l, label: OCR_LANGUAGE_LABEL[l] })),
];

/** The `languages` argument of a scan; undefined leaves it to the device's setting. */
export const scanLanguages = (choice: ScanLanguage): OcrLanguage[] | undefined => (choice === 'default' ? undefined : choice === 'eng' ? [] : [choice]);

/** The language last picked for a scan on this device; the next image starts with it. */
export const useScanLanguage = (): [ScanLanguage, (v: ScanLanguage) => void] =>
  useStoredChoice('clipply.scanLanguage', SCAN_LANGUAGES.map((l) => l.value), 'default');

export function ScanLanguagePicker({ value, onChange, disabled }: { value: ScanLanguage; onChange: (v: ScanLanguage) => void; disabled?: boolean }) {
  return (
    <ActionSelect
      icon={Languages}
      label="Language to read"
      value={value}
      disabled={disabled ?? false}
      groups={[{ options: SCAN_LANGUAGES }]}
      onPick={(v) => onChange(SCAN_LANGUAGES.find((l) => l.value === v)?.value ?? 'default')}
    />
  );
}
