import type { ClipLibrary } from '@clipply/sync-engine';
import { deletesAt, TEXT_KINDS } from '@clipply/sync-engine/flags';
import { blanksIn } from '@clipply/ui/blanks';

import type { WidgetItem } from './native';

const LATEST = 8;
const SNIPPETS = 30;
const MAX_CHARS = 10_000;
const LABEL_CHARS = 160;

/**
 * What the home screen widget shows. Left out: clips that delete themselves (the widget could not take them off in
 * time while the app is closed), very long ones, and snippets with blanks, which only the app can ask for.
 */
export async function widgetItems(library: Pick<ClipLibrary, 'page' | 'plainText'>): Promise<WidgetItem[]> {
  const section = async (heading: string, snippet: boolean, count: number): Promise<WidgetItem[]> => {
    const items: WidgetItem[] = [];
    for (const { id, meta, preview } of library.page({ kinds: [...TEXT_KINDS], snippet, limit: count * 2 }).items) {
      if (items.length === count) break;
      if (deletesAt(meta) !== undefined || meta.size > MAX_CHARS) continue;
      const text = await library.plainText(id);
      if (!text.trim() || (snippet && blanksIn(text).length > 0)) continue;
      items.push({ id, text, label: (meta.title ?? preview).trim().slice(0, LABEL_CHARS) });
    }
    return items.length > 0 ? [{ label: heading }, ...items] : [];
  };
  return [...(await section('Latest', false, LATEST)), ...(await section('Snippets', true, SNIPPETS))];
}
