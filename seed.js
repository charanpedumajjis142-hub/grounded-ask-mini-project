
import 'dotenv/config';
import { db, redis, embed, embeddingModel } from './src/infra.js';

const posts = [
  {
    id: 1,
    title: 'Understanding Cache Invalidation',
    body: 'Cache invalidation is the process of removing or updating outdated data in a cache. It helps applications return fresh and correct information. Common strategies include time-to-live expiration, manual deletion, and updating cached values when the original data changes.',
  },
  {
    id: 2,
    title: 'Preventing Stale Cached Pages',
    body: 'A website can prevent stale cached pages by setting an appropriate time-to-live, invalidating cache entries after updates, and using versioned cache keys. When a post changes, the application should remove or refresh the corresponding cached page so users see the latest content.',
  },
  {
    id: 3,
    title: 'Redis vs Memcached',
    body: 'Redis and Memcached are both in-memory data stores used for caching. Redis supports data structures such as lists, sets, and hashes, and can provide persistence. Memcached focuses on simple key-value caching. The best choice depends on application requirements and the features needed.',
  },
  {
    id: 4,
    title: 'How Database Indexes Affect Writes',
    body: 'Database indexes can make read queries faster by helping the database locate rows efficiently. However, indexes require storage and must be updated when data changes. Too many indexes can slow down INSERT, UPDATE, and DELETE operations. Developers should use query plans to decide which indexes are useful.',
  },
];

async function main() {
  console.log('Seeding grounded-ask passages...');

  // Process passages in batches of 50.
  for (let start = 0; start < posts.length; start += 50) {
    const batch = posts.slice(start, start + 50);

    for (const post of batch) {
      const text = `${post.title}\n${post.body.slice(0, 200)}`;

      console.log(`Embedding passage ${post.id}: ${post.title}`);

      const vector = await embed(text);

      await db.query(
        `INSERT INTO posts_embeddings
           (id, text, embedding, model_version)
         VALUES ($1, $2, $3::vector, $4)
         ON CONFLICT (id) DO UPDATE SET
           text = EXCLUDED.text,
           embedding = EXCLUDED.embedding,
           model_version = EXCLUDED.model_version`,
        [
          post.id,
          text,
          JSON.stringify(vector),
          embeddingModel,
        ]
      );

      console.log(`Saved passage ${post.id}`);
    }
  }

  console.log('Seeding complete!');
}

main()
  .catch(error => {
    console.error('Seed failed:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.end();
    await redis.quit();
  });
