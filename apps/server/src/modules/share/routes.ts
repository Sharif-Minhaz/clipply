import { Router } from 'express';
import { CreateShareRequest, OpenShareRequest, type OpenShareResponse } from '@clipply/shared-schemas';

import type { Store } from '../../db';
import { HttpError, parse } from '../../errors';
import { rateLimit } from '../../middleware/rateLimit';
import { SHARE_PAGE, SHARE_PAGE_CSP } from './page';
import { createShare, openShare } from './shares';

/** What the person with the link uses, without an account. Loading the page uses nothing up: chat apps load links to preview them. */
export function publicShareRoutes(store: Store, now: () => number): Router {
  const r = Router();
  r.get('/', (_req, res) => {
    res.setHeader('content-security-policy', SHARE_PAGE_CSP);
    res.setHeader('x-robots-tag', 'noindex');
    res.type('html').send(SHARE_PAGE);
  });
  r.post('/open', rateLimit(store, 'share-open', 30, 60, now), async (req, res) => {
    const { id } = parse(OpenShareRequest, req.body);
    const box = await openShare(store, id, now());
    if (box === null) throw new HttpError(404, 'share_gone');
    const out: OpenShareResponse = { box };
    res.json(out);
  });
  return r;
}

/** Making a link: for devices that can read the vault. */
export function shareRoutes(store: Store, now: () => number): Router {
  const r = Router();
  r.post('/', rateLimit(store, 'share', 50, 86_400, now, 'share_limit'), async (req, res) => {
    const { box } = parse(CreateShareRequest, req.body);
    res.json(await createShare(store, box, now()));
  });
  return r;
}
