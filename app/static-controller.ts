import path from 'path';
import { Request, Response } from 'express';
import { isbot } from 'isbot';

import { OpenGraphMeta, WebsiteMeta } from './websiteMeta';
import { assetVersionFor, previewImageUrl } from '../lib/index';
import { BlueprintModel } from './api/models/blueprint';
import { UserModel, ACTIVE_USER } from './api/models/user';
import {
  describeSummary,
  summarizeStoredBlueprint,
  summaryCacheKey,
} from './api/services/blueprint-summary-service';
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  CollageFilter,
  collageMatch,
  collageQuery,
  collageUrl,
  getCollage,
  parseCollageFilter,
} from './api/services/social-card-service';

// `oxygenGen` -> "Oxygen gen"; category, subcategory and room ids are all
// camelCase, and the site shows no other labels for most of them.
const humanize = (id: string) => {
  const words = id.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const LABEL_OVERRIDES: Record<string, string> = { oxygenGen: 'Oxygen' };
const label = (id: string) => LABEL_OVERRIDES[id] ?? humanize(id);

const plural = (n: number, word: string) =>
  `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

// Cache-Control for a file express.static serves out of app/public, or null for
// the default (`max-age=0`, revalidated with the ETag on every visit — which is
// what Cloudflare passes through uncached).
//
// A file may be cached for long only when its url changes with its content:
//   - Angular's hashed bundles (main-ABC12345.js, styles-….css, chunk-….js) and
//     the files the stylesheets pull in (fonts, primeicons, Font Awesome:
//     `fa-brands-400.0e53fe4feaaacc48.ttf`): the name changes with the content.
//   - The game and site art, requested as `assets/<dir>/<file>?v=<hash>`: the
//     editor appends its directory's content hash (lib/src/asset-url.ts), so a
//     redrawn icon gets a new url. Only a `v` that equals the hash this build
//     carries is immutable: a bundle from before a deploy asks with the old
//     hash and gets today's file, which must not be stored for a year under the
//     old url (a rollback would bring that url back). The same art without a
//     `v` (a link nobody versioned) gets the default and is revalidated.
//     Before this the art was served `max-age=86400` under its fixed names, and
//     a redrawn icon showed stale for up to a day after the deploy that changed
//     it, in browsers and at the edge alike: the Farming tab kept Food's icon.
//   - The database zip: frontend/scripts/build-database-zip.js names it after
//     the SHA-256 of what it holds (the database JSON and the game strings the
//     editor reads) and bakes that name into the bundle.
// fonts/ keeps a day: the stylesheet now reaches the fonts through hashed copies
// the build emits, so these are only asked for by a bundle from before that.
// index.html stays on the default: a cached stale file under a new bundle is
// not something to risk for one request. So does the full string map
// (assets/strings/strings.json), which the editor no longer fetches: its
// strings come in the database zip.
const HASHED_BUNDLE = /[-.][0-9A-Za-z]{8,}\.(?:js|css|woff2?|ttf|otf|eot|svg)$/;
const HASHED_DATABASE_ZIP = /^\/assets\/database\/database-2024-[0-9a-f]{16}\.zip$/;
const DAY_LONG_ASSET_DIRS = ['/assets/fonts/'];
const VERSIONED_ASSET = /^\/(assets\/[^/]+\/.*)$/;
export const ONE_DAY_SECONDS = 86400;
export const ONE_YEAR_SECONDS = 31536000;
const IMMUTABLE = `public, max-age=${ONE_YEAR_SECONDS}, immutable`;

/**
 * `relativePath` is the file's path relative to the static root it is served
 * from (app/public, or app/public/admin): matching on the absolute path would
 * read a checkout under some `.../assets/...` directory as art. `version` is
 * the request's `v` query parameter, when it has exactly one.
 */
export function staticCacheControl(relativePath: string, version?: unknown): string | null {
  const relative = '/' + relativePath.split(path.sep).join('/').replace(/^\/+/, '');
  const asset = VERSIONED_ASSET.exec(relative);
  if (asset != null) {
    const current = assetVersionFor(asset[1]);
    if (current != null) return version === current ? IMMUTABLE : null;
  }
  if (DAY_LONG_ASSET_DIRS.some(dir => relative.startsWith(dir)))
    return `public, max-age=${ONE_DAY_SECONDS}`;
  if (HASHED_BUNDLE.test(path.basename(relative)) && !relative.startsWith('/assets/'))
    return IMMUTABLE;
  if (HASHED_DATABASE_ZIP.test(relative)) return IMMUTABLE;
  return null;
}

/**
 * express.static's `setHeaders` for a static root: the policy above, read
 * against the file's path within that root.
 */
export function staticCacheHeaders(root: string) {
  return (res: Response, filePath: string) => {
    const cacheControl = staticCacheControl(path.relative(root, filePath), res.req.query.v);
    if (cacheControl != null) res.setHeader('Cache-Control', cacheControl);
  };
}

const GENERIC_BLUEPRINT_DESCRIPTION = 'A blueprint for use in Oxygen Not Included.';

// The unfurl text: what the blueprint contains, in numbers, so a link pasted
// in Discord reads as a build and not as a bare title. Falls back to the
// generic line when the stored data cannot be summarized — the page must
// never fail over its own description.
export function blueprintDescription(
  data: unknown,
  id: string,
  modifiedAt: Date | null | undefined
): string {
  try {
    const summary = summarizeStoredBlueprint(data as any, summaryCacheKey(id, modifiedAt));
    const text = describeSummary(summary);
    return text.length > 0 ? `${text} · ${GENERIC_BLUEPRINT_DESCRIPTION}` : GENERIC_BLUEPRINT_DESCRIPTION;
  } catch (err) {
    console.log('blueprint description summary error');
    console.log(err);
    return GENERIC_BLUEPRINT_DESCRIPTION;
  }
}

export class StaticController {
  constructor() {
    this.getBlueprint = this.getBlueprint.bind(this);
    this.getHome = this.getHome.bind(this);
    this.getDiscover = this.getDiscover.bind(this);
    this.getProfile = this.getProfile.bind(this);
    this.getCollage = this.getCollage.bind(this);
    this.serveHtml = this.serveHtml.bind(this);
  }

  public getBlueprint(req: Request, res: Response) {
    const id = String(req.params.blueprintId);
    const blueprintUrl = `${process.env.HOST}${req.path}`;
    // A deleted blueprint is a missing one: its title must not reach a
    // crawler's unfurl, and after an account deletion there is none to give.
    return BlueprintModel.model
      .findOne({ _id: id, deletedAt: null })
      .select('name modifiedAt isPublished data')
      .then(blueprint => {
        // The site, not a blank page: its details view tells the reader the
        // blueprint was not found (old links to removed blueprints land here).
        if (!blueprint) {
          res.status(404);
          this.serveHtml(req, res);
          return;
        }
        // Drafts: serve the SPA shell with generic meta — the owner's page
        // still renders (the API gates per-viewer), but crawlers/unfurlers
        // never see the draft's name or preview image.
        if (blueprint.isPublished === false) {
          this.serveHtml(req, res);
          return;
        }
        // Server-rendered OG image at the real unfurl size; versioned by
        // modifiedAt and the render version so crawlers re-fetch after either.
        const ogImageUrl = `${process.env.HOST}${previewImageUrl(id, 'og.png', blueprint.modifiedAt)}`;
        const blueprintMeta = {
          'og:title': blueprint.name,
          'og:description': blueprintDescription(blueprint.data, id, blueprint.modifiedAt),
          'og:url': blueprintUrl,
          images: [
            {
              'og:image:url': ogImageUrl,
              'og:image': ogImageUrl,
              'og:image:alt': blueprint.name,
              'og:image:type': 'image/png',
              'og:image:width': '1200',
              'og:image:height': '630',
            },
          ],
        };
        const metaTags = new WebsiteMeta(blueprintMeta).getHtmlTags();
        this.serveHtml(req, res, { metaTags });
        return;
      })
      .catch(err => {
        console.log('Blueprint page error');
        console.log(err);
        res.status(500);
        this.serveHtml(req, res);
      });
  }

  public getBlueprintThumbnail(req: Request, res: Response) {
    let id = req.params.blueprintId;
    return BlueprintModel.model
      .findOne({ _id: id, deletedAt: null })
      .then(blueprint => {
        // Anonymous crawler endpoint — drafts 404 (no viewer concept here)
        if (!blueprint || blueprint.isPublished === false) return res.status(404).send();
        var base64Data = blueprint.thumbnail.replace(/^data:image\/(png|jpeg|jpg);base64,/, '');
        var img = Buffer.from(base64Data, 'base64');
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': img.length,
        });
        res.end(img);
        return;
      })
      .catch(err => {
        console.log('Blueprint find error');
        console.log(err);
        res.status(500).json({ getBlueprint: 'ERROR' });
      });
  }

  // Discover and profile pages unfurl with their own title and a collage of
  // their top blueprints. Humans get the SPA shell without touching the
  // database; only crawlers pay for the meta.
  public async getDiscover(req: Request, res: Response) {
    if (!isbot(req.get('user-agent'))) return this.serveHtml(req, res);
    try {
      const filter = parseCollageFilter(req.query as Record<string, unknown>) ?? {
        category: null,
        subcategory: null,
        rooms: null,
        owner: null,
      };
      const rawName = typeof req.query.name === 'string' ? req.query.name.trim().slice(0, 60) : '';

      // Title: "Generator · Power blueprints"; description: "Browse 12
      // generator power blueprints …".
      const parts: string[] = [];
      if (filter.subcategory) parts.push(label(filter.subcategory));
      if (filter.category) parts.push(label(filter.category));
      else if (filter.rooms?.length === 1) parts.push(label(filter.rooms[0]));

      let title: string;
      let description: string;
      let images: OpenGraphMeta['images'] | undefined;
      if (rawName) {
        // Search results are ranked by the search service, which this path
        // doesn't run; the site image beats a collage of the wrong builds.
        title = `Blueprints matching “${rawName}”`;
        description = `Search results for “${rawName}” — Oxygen Not Included blueprints.`;
      } else {
        const count = await BlueprintModel.model.countDocuments(collageMatch(filter));
        const subject = parts.length > 0 ? parts.join(' ').toLowerCase() : 'community';
        title = parts.length > 0 ? `${parts.join(' · ')} blueprints` : 'Discover blueprints';
        description = `Browse ${plural(count, `${subject} blueprint`)} for Oxygen Not Included.`;
        images = count > 0 ? [this.collageImage(filter, title)] : undefined;
      }
      const meta: Partial<OpenGraphMeta> = {
        'og:title': title,
        'og:description': description,
        'og:url': this.discoverUrl(filter, rawName),
      };
      if (images) meta.images = images;
      return this.serveHtml(req, res, { metaTags: new WebsiteMeta(meta).getHtmlTags() });
    } catch (err) {
      console.log('Discover meta error', err);
      return this.serveHtml(req, res);
    }
  }

  public async getProfile(req: Request, res: Response) {
    if (!isbot(req.get('user-agent'))) return this.serveHtml(req, res);
    try {
      const user = await UserModel.model
        .findOne({ username: req.params.username, ...ACTIVE_USER })
        .select('_id username')
        .lean();
      if (!user?.username) return this.serveHtml(req, res);
      const filter: CollageFilter = {
        category: null,
        subcategory: null,
        rooms: null,
        owner: String(user._id),
      };
      const count = await BlueprintModel.model.countDocuments(collageMatch(filter));
      const title = `${user.username}'s blueprints`;
      const meta: Partial<OpenGraphMeta> = {
        'og:type': 'profile',
        'og:title': title,
        'og:description': `${plural(count, 'blueprint')} by ${user.username} for Oxygen Not Included.`,
        'og:url': `${process.env.HOST}${req.path}`,
      };
      if (count > 0) meta.images = [this.collageImage(filter, title)];
      return this.serveHtml(req, res, { metaTags: new WebsiteMeta(meta).getHtmlTags() });
    } catch (err) {
      console.log('Profile meta error', err);
      return this.serveHtml(req, res);
    }
  }

  public async getCollage(req: Request, res: Response) {
    const filter = parseCollageFilter(req.query as Record<string, unknown>);
    if (filter == null) return res.status(400).send();
    try {
      const buffer = await getCollage(filter);
      // The url carries a daily `v`, so a day's caching is never stale for long.
      res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' });
      return res.send(buffer);
    } catch (err) {
      console.log('Collage error', err);
      return res.status(500).send();
    }
  }

  // Canonical: only the params the title and card describe, so a link carrying
  // sort, utm_* or junk groups with the plain filter link in unfurlers.
  private discoverUrl(filter: CollageFilter, name: string) {
    const params = new URLSearchParams(collageQuery({ ...filter, owner: null }));
    if (name) params.set('name', name);
    const query = params.toString();
    return `${process.env.HOST}/discover${query ? `?${query}` : ''}`;
  }

  private collageImage(filter: CollageFilter, title: string) {
    const url = collageUrl(filter);
    return {
      'og:image:url': url,
      'og:image': url,
      'og:image:alt': `A collage of ${title.charAt(0).toLowerCase()}${title.slice(1)}.`,
      'og:image:type': 'image/jpeg',
      'og:image:width': String(CARD_WIDTH),
      'og:image:height': String(CARD_HEIGHT),
    };
  }

  public getHome(req: Request, res: Response) {
    const metaTags = new WebsiteMeta().getHtmlTags();
    this.serveHtml(req, res, { metaTags });
  }

  public serveHtml(req: Request, res: Response, locals?: any) {
    if (!locals || typeof locals === 'function' || !locals.metaTags) {
      // og:url is the canonical id unfurlers group shares under; pointing
      // every page at the homepage made /mods or /about unfurl as the home page.
      locals = {
        metaTags: new WebsiteMeta({ 'og:url': `${process.env.HOST}${req.path}` }).getHtmlTags(),
      };
    }
    if (isbot(req.get('user-agent'))) {
      res.render('index-robots', locals);
    } else {
      // A Range request would turn a preset 400/404/500 into a 206.
      const ranges = res.statusCode < 400;
      res.sendFile(path.join(__dirname, 'public', 'index.html'), { acceptRanges: ranges });
    }
  }
}
