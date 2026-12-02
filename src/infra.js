
import 'dotenv/config';
import pg from 'pg';
import Redis from 'ioredis';
import { createHash } from 'node:crypto';
import { pipeline } from '@huggingface/transformers';

const required = ['DATABASE_URL', 'REDIS_URL'];

for (const key of required) {
  if (!process.env[key]) {
    throw new Error(`Missing ${key} in .env`);
  }
}

export const embeddingModel =
  process.env.EMBEDDING_MODEL || 'Xenova/all-MiniLM-L6-v2';

export const generationModel =
  process.env.QA_MODEL || 'Xenova/distilbert-base-cased-distilled-squad';

export const db = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
});

export const redis = new Redis(process.env.REDIS_URL, {
  maxRetriesPerRequest: 1,
});

redis.on('error', error => {
  console.error('Redis connection error:', error.message);
});

// Load the local embedding model.
let embeddingPipeline;

async function getEmbeddingPipeline() {
  if (!embeddingPipeline) {
    embeddingPipeline = pipeline(
      'feature-extraction',
      embeddingModel
    );
  }

  return embeddingPipeline;
}

// Load the local question-answering model.
let qaPipeline;

async function getQAPipeline() {
  if (!qaPipeline) {
    qaPipeline = pipeline(
      'question-answering',
      generationModel
    );
  }

  return qaPipeline;
}

// Generate an embedding and cache it in Redis.
export async function embed(text) {
  const key =
    'emb:' +
    embeddingModel +
    ':' +
    createHash('sha256').update(text).digest('hex');

  try {
    const cached = await redis.get(key);

    if (cached) {
      return JSON.parse(cached);
    }
  } catch {
    // Continue if Redis is temporarily unavailable.
  }

  const extractor = await getEmbeddingPipeline();

  const output = await extractor(text, {
    pooling: 'mean',
    normalize: true,
  });

  const vector = output.tolist()[0];

  try {
    await redis.set(key, JSON.stringify(vector));
  } catch {
    // The embedding can still be used without Redis caching.
  }

  return vector;
}

// Keep the interface expected by rag.js and its tests.
export const llm = {
  chat: {
    completions: {
      async create({ messages }) {
        const userMessage = messages.find(
          message => message.role === 'user'
        );

        const { question, passages } = JSON.parse(
          userMessage.content
        );

        const abstain =
          'I cannot answer this from the supplied passages.';

        if (!Array.isArray(passages) || passages.length === 0) {
          return {
            choices: [
              {
                message: {
                  content: abstain,
                },
              },
            ],
          };
        }

        const qa = await getQAPipeline();

        let bestAnswer = null;

        // Check passages in retrieval order.
        // PostgreSQL returns the closest matching passage first.
        for (const passage of passages) {
          const result = await qa(question, passage.text);

          if (
            result &&
            typeof result.answer === 'string' &&
            result.answer.trim() &&
            result.score >= 0.15
          ) {
            bestAnswer = {
              answer: result.answer.trim(),
              score: result.score,
              postId: passage.post_id,
            };

            // Use the first confident answer.
            // Do not let a later passage override it.
            break;
          }
        }

        // Abstain if no passage produced a confident answer.
        if (!bestAnswer) {
          return {
            choices: [
              {
                message: {
                  content: abstain,
                },
              },
            ],
          };
        }

        // Return the answer with its passage ID.
        return {
          choices: [
            {
              message: {
                content: `${bestAnswer.answer} [${bestAnswer.postId}]`,
              },
            },
          ],
        };
      },
    },
  },
};
