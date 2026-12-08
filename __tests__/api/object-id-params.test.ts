import { describe, it, beforeEach, afterEach } from 'mocha';
import { expect } from 'chai';
import { Types } from 'mongoose';

import { TestSetup } from '../setup/testSetup';
import { BlueprintModel } from '../../app/api/models/blueprint';
import { isObjectIdString } from '../../app/api/utils/object-id';
import { StaticController } from '../../app/static-controller';

const SLACKBOT = 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)';

// Paths a crawler sent on 2026-12-08: numbers and tokens lifted from the
// site's own HTML. Each was a CastError and a 500 on /blueprint/:blueprintId.
// `details-spec` is 12 characters, which `ObjectId.isValid` accepts.
const MALFORMED = ['62', 'lazy', 'ng-star-inserted', 'details-spec'];

describe('Document ids in routes', function () {
  let testData: any;
  let blueprintId: string;

  beforeEach(async function () {
    this.timeout(5000);
    testData = await TestSetup.beforeEach();
    blueprintId = testData.blueprints.popularBlueprint._id.toString();
  });

  afterEach(async function () {
    this.timeout(5000);
    await TestSetup.afterEach();
  });

  describe('isObjectIdString', function () {
    it('accepts 24 hex digits only', function () {
      expect(isObjectIdString(new Types.ObjectId().toString())).to.equal(true);
      expect(isObjectIdString('0123456789ABCDEF01234567')).to.equal(true);
      for (const value of [...MALFORMED, '0123456789abcdef012345678', 62, null, { $ne: null }]) {
        expect(isObjectIdString(value), String(value)).to.equal(false);
      }
    });
  });

  describe('blueprint page', function () {
    for (const prefix of ['/blueprint', '/b']) {
      it(`${prefix}/:id is 400 with the site for a malformed id`, async function () {
        for (const id of MALFORMED) {
          const res = await TestSetup.request().get(`${prefix}/${id}`).set('User-Agent', SLACKBOT);
          expect(res.status, id).to.equal(400);
          expect(res.text, id).to.include('<html');
        }
      });

      it(`${prefix}/:id is 404 with the site for an unknown blueprint`, async function () {
        const res = await TestSetup.request()
          .get(`${prefix}/${new Types.ObjectId()}`)
          .set('User-Agent', SLACKBOT);
        expect(res.status).to.equal(404);
        expect(res.text).to.include('<html');
      });
    }

    it('still serves a real blueprint', async function () {
      const res = await TestSetup.request()
        .get(`/blueprint/${blueprintId}`)
        .set('User-Agent', SLACKBOT);
      expect(res.status).to.equal(200);
      expect(res.text).to.include('Super Coal Generator Setup');
    });

    it('serves the site without byte ranges when the status is an error', function () {
      const browser = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131 Safari/537.36';
      const req: any = { path: '/blueprint/62', get: () => browser };
      for (const [status, ranges] of [
        [200, true],
        [400, false],
        [404, false],
        [500, false],
      ] as const) {
        let options: any;
        const res: any = { statusCode: status, sendFile: (_: string, o: any) => (options = o) };
        new StaticController().serveHtml(req, res);
        expect(options.acceptRanges, String(status)).to.equal(ranges);
      }
    });

    it('/b/:id/thumbnail is 400 for a malformed id', async function () {
      expect((await TestSetup.request().get('/b/lazy/thumbnail')).status).to.equal(400);
    });
  });

  describe('API', function () {
    const anonymous = [
      '/api/getblueprint/:id',
      '/api/getblueprintmod/:id',
      '/api/blueprints/:id',
      '/api/blueprints/:id/related',
      '/api/blueprints/:id/summary',
      '/api/blueprints/:id/preview/og.png',
      '/api/blueprints/:id/thumbnail',
      '/api/blueprints/:id/raw',
      '/api/blueprints/:id/comments',
      '/api/blueprints/:id/versions',
      '/api/avatars/:id/image',
    ];

    it('every anonymous GET with an id is 400 for a malformed one', async function () {
      for (const route of anonymous) {
        for (const id of MALFORMED) {
          const res = await TestSetup.request().get(route.replace(':id', id));
          expect(res.status, `${route} ${id}`).to.equal(400);
          expect(res.body.errors?.[0]?.title, `${route} ${id}`).to.equal('Invalid id');
        }
      }
    });

    it('a malformed version id is 400', async function () {
      const token = testData.users.user1.generateJwt();
      const res = await TestSetup.request()
        .delete(`/api/blueprints/${blueprintId}/versions/62`)
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).to.equal(400);
    });

    it('rateblueprint is 400 for a malformed blueprintId', async function () {
      const token = testData.users.user2.generateJwt();
      const res = await TestSetup.request()
        .post('/api/rateblueprint')
        .set('Authorization', `Bearer ${token}`)
        .send({ blueprintId: '62', rating: 5 });
      expect(res.status).to.equal(400);
    });

    it('deleteblueprint refuses a query operator as the id', async function () {
      const token = testData.users.user1.generateJwt();
      for (const bad of [{ $ne: null }, '62']) {
        const res = await TestSetup.request()
          .post('/api/deleteblueprint')
          .set('Authorization', `Bearer ${token}`)
          .send({ blueprintId: bad });
        expect(res.status, JSON.stringify(bad)).to.equal(400);
      }
      const deleted = await BlueprintModel.model.countDocuments({ deletedAt: { $ne: null } });
      expect(deleted).to.equal(0);
    });
  });
});
