'use strict';

// Index the parent id of a fork, for fork lists.
//
// `/api/getblueprints?forkedFrom=<id>` had no index to use: it walked the whole
// published feed (about 4,750 documents on production, most of them fetched
// from disk) and for most parents returned nothing. On 2026-12-23 these were
// the largest source of slow queries on production.
//
// Partial, so only forks have an entry. The options match the schema's
// (app/api/models/blueprint.ts): a second index with the same key and other
// options would make mongoose's autoIndex fail.
//
// up:   createIndex (idempotent).
// down: drop it if it exists.

const NAME = 'forkedFrom.blueprintId_1';

module.exports = {
  async up(db) {
    await db.collection('blueprints').createIndex(
      { 'forkedFrom.blueprintId': 1 },
      { name: NAME, partialFilterExpression: { 'forkedFrom.blueprintId': { $exists: true } } }
    );
  },

  async down(db) {
    try {
      await db.collection('blueprints').dropIndex(NAME);
    } catch (err) {
      if (err.codeName !== 'IndexNotFound' && err.codeName !== 'NamespaceNotFound') throw err;
    }
  },
};
