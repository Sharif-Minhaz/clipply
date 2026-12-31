import type { ClipplyClient } from '@clipply/ui';

/** ClipplyClient over the preload bridge; all work happens in the main process. */
export const desktopClient: ClipplyClient = {
  list: (f) => window.clipply.list(f),
  subscribe: (cb) => window.clipply.onChanged(cb),
  readThumb: (id) => window.clipply.readThumb(id),
  readBody: (id) => window.clipply.readBody(id),
  openUrl: (id) => window.clipply.openUrl(id),
  openLink: (link) => window.clipply.openLink(link),
  linkPreview: (id) => window.clipply.linkPreview(id),
  copy: (id) => window.clipply.copy(id),
  copyText: (text) => window.clipply.copyText(text),
  pasteInOrder: (ids) => window.clipply.pasteInOrder(ids),
  shareClip: (id) => window.clipply.shareClip(id),
  // Linux apps paste images as PNG; JPG and WebP are offered by Save as.
  copyImageTypes: ['image/png'],
  copyImage: (data) => window.clipply.copyImage(data),
  recognizeText: (id, languages) => window.clipply.recognizeText(id, languages),
  recognizeImage: (png, languages) => window.clipply.recognizeImage(png, languages),
  imageText: (id) => window.clipply.imageText(id),
  similarTexts: () => window.clipply.similarTexts(),
  saveFile: (id) => window.clipply.saveFile(id),
  saveBytes: (name, data) => window.clipply.saveBytes(name, data),
  setFlags: (id, flags) => window.clipply.setFlags(id, flags),
  editText: (id, text) => window.clipply.editText(id, text),
  add: (input) => window.clipply.add(input),
  remove: (ids) => window.clipply.remove(ids),
  storage: () => window.clipply.storage(),
  clear: (kinds) => window.clipply.clear(kinds),
  restore: (ids) => window.clipply.restore(ids),
  removeForGood: (ids) => window.clipply.removeForGood(ids),
  emptyTrash: () => window.clipply.emptyTrash(),
};
