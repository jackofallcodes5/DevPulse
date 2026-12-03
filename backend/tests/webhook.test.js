const request = require('supertest');
const crypto = require('crypto');
const { app } = require('../src/index');
const config = require('../src/config/env');
const { pool, initializeSchema } = require('../src/config/database');
const { getRedisClient } = require('../src/config/redis');

describe('GitHub Webhook Endpoint', () => {
  const secret = config.github.webhookSecret || 'test_webhook_secret';
  const deliveryId = `delivery-${Date.now()}`;
  const payload = {
    ref: 'refs/heads/main',
    commits: [
      {
        id: '90b171f11e9a',
        message: 'fix login timeout #142',
        author: { name: 'Gaurang', email: 'gaurang@devpulse.dev' },
      },
    ],
    repository: { id: 123456, name: 'devpulse-app' },
  };

  const bodyString = JSON.stringify(payload);
  const validSignature =
    'sha256=' +
    crypto
      .createHmac('sha256', secret)
      .update(Buffer.from(bodyString))
      .digest('hex');

  beforeAll(async () => {
    await initializeSchema();
  });

  afterAll(async () => {
    await pool.execute('DELETE FROM github_events WHERE delivery_id = ?', [deliveryId]);
    await pool.end();
    const redis = getRedisClient();
    if (redis && redis.status !== 'end') {
      await redis.quit().catch(() => {});
    }
  });

  it('should accept valid signature and respond with 200', async () => {
    const res = await request(app)
      .post('/api/webhooks/github')
      .set('X-Hub-Signature-256', validSignature)
      .set('X-GitHub-Delivery', deliveryId)
      .set('X-GitHub-Event', 'push')
      .set('Content-Type', 'application/json')
      .send(payload);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it('should reject invalid signature with 401', async () => {
    const res = await request(app)
      .post('/api/webhooks/github')
      .set('X-Hub-Signature-256', 'sha256=invalid_signature')
      .set('X-GitHub-Delivery', `${deliveryId}-bad`)
      .set('X-GitHub-Event', 'push')
      .set('Content-Type', 'application/json')
      .send(payload);

    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });
});
