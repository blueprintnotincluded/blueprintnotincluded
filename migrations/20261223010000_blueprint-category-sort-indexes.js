'use strict';

// Two indexes for sorted reads within one category.
//
// - category + hotScore: Discover's default (trending) sort with a category
//   chosen. No index gave that order, so every page fetched the whole category
//   and sorted it in memory (886 documents for `power` on production,
//   2026-12-23, p50 120 ms).
// - category + rating: the related shelf's category pool, read on every
//   details page, and "Top rated" with a category chosen.
//
// The keys and (default) names match the schema's indexes in
// app/api/models/blueprint.ts.
//
// up:   createIndex, twice (idempotent).
// down: drop both if they exist.

const INDEXES = [
  { deletedAt: 1, isPublished: 1, category: 1, hotScore: -1, createdAt: -1 },
  { deletedAt: 1, isPublished: 1, category: 1, ratingAverage: -1, ratingCount: -1, createdAt: -1 },
];
const nameOf = keys =>
  Object.entries(keys)
    .map(([field, direction]) => `${field}_${direction}`)
    .join('_');

module.exports = {
  async up(db) {
    for (const keys of INDEXES) await db.collection('blueprints').createIndex(keys, { name: nameOf(keys) });
  },

  async down(db) {
    for (const keys of INDEXES) {
      try {
        await db.collection('blueprints').dropIndex(nameOf(keys));
      } catch (err) {
        if (err.codeName !== 'IndexNotFound' && err.codeName !== 'NamespaceNotFound') throw err;
      }
    }
  },
};
