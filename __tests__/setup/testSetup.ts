import request from 'supertest';
import app from '../../app/app';
import { TestDbHelper } from '../helpers/testDb';
import { drainBackgroundTasks } from '../../app/api/services/background-tasks';
import { facetsCache } from '../../app/api/services/facets-cache';
import { reconcileFacetRows } from '../../app/api/services/facet-rows-service';

export class TestSetup {
  static async beforeEach() {
    // Facet answers cached by an earlier test describe a database that is
    // about to be wiped.
    facetsCache.clear();
    await TestDbHelper.cleanDatabase();
    const seeded = await TestDbHelper.seedDatabase();
    // What the server does at boot: from here on this process answers facets
    // from the slim rows, kept in step by the Blueprint model's hooks.
    await reconcileFacetRows();
    return seeded;
  }

  static async afterEach() {
    // Let the test's fire-and-forget writes finish before wiping what they
    // write to, so none of them lands in the next test.
    await drainBackgroundTasks();
    await TestDbHelper.cleanDatabase();
  }

  static request() {
    return request(app);
  }
}

export { TestDbHelper };
