const request = require('supertest');
const { app } = require('../src/index');
const { pool, initializeSchema } = require('../src/config/database');
const { getRedisClient } = require('../src/config/redis');

describe('Auth Endpoints', () => {
  const testUser = {
    name: 'Test Developer',
    username: 'testdev_' + Date.now().toString().slice(-6),
    email: `testdev_${Date.now()}@example.com`,
    password: 'Password123!',
  };

  beforeAll(async () => {
    await initializeSchema();
  });

  afterAll(async () => {
    const [users] = await pool.execute('SELECT id FROM users WHERE email = ?', [testUser.email]);
    if (users.length > 0) {
      const userId = users[0].id;
      await pool.execute('DELETE FROM workspaces WHERE owner_id = ?', [userId]);
      await pool.execute('DELETE FROM users WHERE id = ?', [userId]);
    }
    await pool.end();
    const redis = getRedisClient();
    if (redis && redis.status !== 'end') {
      await redis.quit().catch(() => {});
    }
  });

  describe('POST /api/auth/register', () => {
    it('should register a new user successfully', async () => {
      const res = await request(app)
        .post('/api/auth/register')
        .send(testUser);

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.user).toHaveProperty('id');
      expect(res.body.data.user.email).toBe(testUser.email);
      expect(res.headers['set-cookie']).toBeDefined();
    });

    it('should reject duplicate registration with 409', async () => {
      const res = await request(app)
        .post('/api/auth/register')
        .send(testUser);

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
    });
  });

  describe('POST /api/auth/login', () => {
    it('should login successfully with valid credentials', async () => {
      const res = await request(app)
        .post('/api/auth/login')
        .send({
          email: testUser.email,
          password: testUser.password,
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.user.email).toBe(testUser.email);
      expect(res.headers['set-cookie']).toBeDefined();
    });

    it('should reject login with wrong password', async () => {
      const res = await request(app)
        .post('/api/auth/login')
        .send({
          email: testUser.email,
          password: 'WrongPassword!',
        });

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
    });
  });

  describe('GET /api/auth/me', () => {
    it('should return 401 when unauthenticated', async () => {
      const res = await request(app).get('/api/auth/me');
      expect(res.status).toBe(401);
    });
  });
});
