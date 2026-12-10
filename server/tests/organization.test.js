import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { Duplex } from 'node:stream';
import { beforeEach, describe, it } from 'node:test';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_secret_key_that_is_at_least_32_characters_long';

const { createApp } = await import('../src/app.js');
const { signJwt } = await import('../src/utils/jwt.js');

const ORG_A_ID = '11111111-1111-4111-8111-111111111111';
const ORG_B_ID = '22222222-2222-4222-8222-222222222222';
const MISSING_ORG_ID = '99999999-9999-4999-8999-999999999999';

const USER_OWNER_A = 'aaaa1111-1111-4111-8111-111111111111';
const USER_ADMIN_A = 'aaaa2222-2222-4222-8222-222222222222';
const USER_MEMBER_A = 'aaaa3333-3333-4333-8333-333333333333';
const USER_GUEST_A = 'aaaa4444-4444-4444-8444-444444444444';
const USER_OWNER_B = 'bbbb1111-1111-4111-8111-111111111111';

function clone(value) {
  return structuredClone(value);
}

/**
 * In-memory transactional Prisma test double that enforces relation-scoped
 * where clauses and rolls back state if a $transaction callback throws.
 */
function createInMemoryPrisma(initialState) {
  let state = clone(initialState);
  const queryLog = [];
  let failNextAuditLog = false;

  function matchesMembershipSome(orgId, someFilter) {
    return state.memberships.some((m) => {
      if (m.organizationId !== orgId) return false;
      if (someFilter.userId !== undefined && m.userId !== someFilter.userId) return false;
      if (someFilter.role?.in && !someFilter.role.in.includes(m.role)) return false;
      return true;
    });
  }

  function applyOrgSelect(org, select) {
    if (!select) return clone(org);
    const out = {};
    for (const [key, val] of Object.entries(select)) {
      if (!val) continue;
      if (key === 'memberships') {
        const whereUserId = val.where?.userId;
        out.memberships = state.memberships
          .filter((m) => m.organizationId === org.id && (whereUserId === undefined || m.userId === whereUserId))
          .map((m) => ({ role: m.role }));
      } else {
        out[key] = clone(org[key]);
      }
    }
    return out;
  }

  function buildClient(targetState) {
    return {
      organization: {
        async findFirst({ where, select }) {
          queryLog.push({ model: 'organization', op: 'findFirst', where: clone(where) });
          const org = targetState.organizations.find((o) => {
            if (where?.id !== undefined && o.id !== where.id) return false;
            if (where?.memberships?.some && !matchesMembershipSome(o.id, where.memberships.some)) {
              return false;
            }
            return true;
          });
          return org ? applyOrgSelect(org, select) : null;
        },

        async update({ where, data, select }) {
          queryLog.push({ model: 'organization', op: 'update', where: clone(where), data: clone(data) });
          const idx = targetState.organizations.findIndex((o) => {
            if (where?.id !== undefined && o.id !== where.id) return false;
            if (where?.memberships?.some && !matchesMembershipSome(o.id, where.memberships.some)) {
              return false;
            }
            return true;
          });
          if (idx === -1) {
            throw new Error('Record to update not found.');
          }
          const current = targetState.organizations[idx];
          const updated = {
            ...current,
            ...(data.name !== undefined ? { name: data.name } : {}),
            ...(data.settings !== undefined ? { settings: clone(data.settings) } : {}),
            updatedAt: new Date()
          };
          targetState.organizations[idx] = updated;
          return applyOrgSelect(updated, select);
        }
      },

      auditLog: {
        async create({ data }) {
          queryLog.push({ model: 'auditLog', op: 'create', data: clone(data) });
          if (failNextAuditLog) {
            failNextAuditLog = false;
            throw new Error('Simulated audit log write failure');
          }
          const entry = {
            id: crypto.randomUUID(),
            ...clone(data),
            createdAt: new Date()
          };
          targetState.auditLogs.push(entry);
          return clone(entry);
        }
      }
    };
  }

  return {
    ...buildClient(state),
    async $transaction(fn) {
      const snapshot = clone(state);
      try {
        const txClient = buildClient(state);
        return await fn(txClient);
      } catch (err) {
        state = snapshot;
        throw err;
      }
    },
    _getState: () => state,
    _getQueryLog: () => queryLog,
    _failNextAuditLog: () => {
      failNextAuditLog = true;
    }
  };
}

function createSeedState() {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    organizations: [
      {
        id: ORG_A_ID,
        name: 'Acme Engineering',
        slug: 'acme-engineering',
        settings: {
          description: 'Core engineering workspace',
          timezone: 'UTC',
          defaultProjectVisibility: 'ORGANIZATION',
          defaultTaskPriority: 'MEDIUM',
          allowMemberProjectCreate: true,
          allowMemberInvites: false,
          requireTaskDueDate: false
        },
        createdAt: now,
        updatedAt: now
      },
      {
        id: ORG_B_ID,
        name: 'Beta Labs',
        slug: 'beta-labs',
        settings: {
          description: 'Confidential tenant B',
          timezone: 'America/New_York',
          defaultProjectVisibility: 'PRIVATE',
          defaultTaskPriority: 'HIGH',
          allowMemberProjectCreate: false,
          allowMemberInvites: false,
          requireTaskDueDate: true
        },
        createdAt: now,
        updatedAt: now
      }
    ],
    memberships: [
      { id: 'm1', userId: USER_OWNER_A, organizationId: ORG_A_ID, role: 'OWNER' },
      { id: 'm2', userId: USER_ADMIN_A, organizationId: ORG_A_ID, role: 'ADMIN' },
      { id: 'm3', userId: USER_MEMBER_A, organizationId: ORG_A_ID, role: 'MEMBER' },
      { id: 'm4', userId: USER_GUEST_A, organizationId: ORG_A_ID, role: 'GUEST' },
      { id: 'm5', userId: USER_OWNER_B, organizationId: ORG_B_ID, role: 'OWNER' }
    ],
    auditLogs: []
  };
}

describe('Organization update & tenant isolation API', () => {
  let prismaMock;
  let app;

  function makeToken(userId, options = {}) {
    return signJwt({ sub: userId, email: `${userId}@example.com` }, options);
  }

  async function apiRequest(method, path, { token, body } = {}) {
    const rawBody = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const headers = { host: 'localhost' };
    if (token !== undefined) headers.authorization = token;
    if (rawBody !== null) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(rawBody.length);
    }

    const socket = new Duplex({
      read() {},
      write(_chunk, _encoding, cb) {
        cb();
      }
    });
    socket.remoteAddress = '127.0.0.1';

    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = path;
    req.headers = headers;

    const res = new http.ServerResponse(req);
    const chunks = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    return new Promise((resolve, reject) => {
      res.write = (chunk, encoding, cb) => {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
        return origWrite(chunk, encoding, cb);
      };

      res.end = (chunk, encoding, cb) => {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
        const result = origEnd(chunk, encoding, cb);
        const text = Buffer.concat(chunks).toString('utf8');
        try {
          resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null });
        } catch (err) {
          reject(err);
        }
        return result;
      };

      app.handle(req, res, (err) => {
        if (err) reject(err);
      });

      if (rawBody !== null) {
        req.push(rawBody);
      }
      req.push(null);
    });
  }

  beforeEach(() => {
    prismaMock = createInMemoryPrisma(createSeedState());
    app = createApp({ prisma: prismaMock });
  });

  describe('Success cases', () => {
    it('allows OWNER to update organization name only and preserves existing safe settings', async () => {
      const token = `Bearer ${makeToken(USER_OWNER_A)}`;
      const res = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { name: '  Acme Platform  ' }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.organization.name, 'Acme Platform');
      assert.equal(res.body.data.organization.slug, 'acme-engineering');
      assert.equal(res.body.data.organization.role, 'OWNER');
      assert.equal(res.body.data.organization.settings.description, 'Core engineering workspace');
      assert.equal(res.body.data.organization.settings.timezone, 'UTC');

      const logs = prismaMock._getState().auditLogs;
      assert.equal(logs.length, 1);
      assert.equal(logs[0].organizationId, ORG_A_ID);
      assert.equal(logs[0].actorId, USER_OWNER_A);
      assert.equal(logs[0].action, 'ORGANIZATION_UPDATED');
      assert.deepEqual(logs[0].metadata.updatedFields, ['name']);
      assert.equal(logs[0].metadata.previous.name, 'Acme Engineering');
      assert.equal(logs[0].metadata.current.name, 'Acme Platform');
    });

    it('allows OWNER to update safe settings only and merges partial settings', async () => {
      const token = `Bearer ${makeToken(USER_OWNER_A)}`;
      const res = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: {
          settings: {
            allowMemberInvites: true,
            requireTaskDueDate: true
          }
        }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.data.organization.name, 'Acme Engineering');
      assert.equal(res.body.data.organization.settings.allowMemberInvites, true);
      assert.equal(res.body.data.organization.settings.requireTaskDueDate, true);
      assert.equal(res.body.data.organization.settings.allowMemberProjectCreate, true);
      assert.equal(res.body.data.organization.settings.defaultTaskPriority, 'MEDIUM');
    });

    it('allows ADMIN to update both organization name and all safe settings', async () => {
      const token = `Bearer ${makeToken(USER_ADMIN_A)}`;
      const res = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: {
          name: 'Acme Admin Updated',
          settings: {
            description: 'Updated by admin',
            timezone: 'Asia/Kolkata',
            defaultProjectVisibility: 'PRIVATE',
            defaultTaskPriority: 'URGENT',
            allowMemberProjectCreate: false,
            allowMemberInvites: true,
            requireTaskDueDate: true
          }
        }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.data.organization.role, 'ADMIN');
      assert.equal(res.body.data.organization.name, 'Acme Admin Updated');
      assert.deepEqual(res.body.data.organization.settings, {
        description: 'Updated by admin',
        timezone: 'Asia/Kolkata',
        defaultProjectVisibility: 'PRIVATE',
        defaultTaskPriority: 'URGENT',
        allowMemberProjectCreate: false,
        allowMemberInvites: true,
        requireTaskDueDate: true
      });
    });

    it('allows OWNER to clear settings.description by passing null', async () => {
      const token = `Bearer ${makeToken(USER_OWNER_A)}`;
      const res = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { settings: { description: null } }
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.data.organization.settings.description, null);
    });

    it('allows any tenant member to GET their own organization', async () => {
      const token = `Bearer ${makeToken(USER_MEMBER_A)}`;
      const res = await apiRequest('GET', `/api/organizations/${ORG_A_ID}`, { token });

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.organization.id, ORG_A_ID);
      assert.equal(res.body.data.organization.role, 'MEMBER');
      assert.equal(res.body.data.organization.memberships, undefined);
    });
  });

  describe('Authentication & role permissions', () => {
    it('returns 401 when Authorization header is missing', async () => {
      const res = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        body: { name: 'Unauthorized Update' }
      });

      assert.equal(res.status, 401);
      assert.equal(res.body.success, false);
    });

    it('returns 401 for malformed Authorization header', async () => {
      const res = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token: 'Token abc123',
        body: { name: 'Bad Header' }
      });

      assert.equal(res.status, 401);
    });

    it('returns 401 for tampered JWT signature', async () => {
      const valid = makeToken(USER_OWNER_A);
      const parts = valid.split('.');
      const tampered = `${parts[0]}.${parts[1]}.tampered_signature`;

      const res = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token: `Bearer ${tampered}`,
        body: { name: 'Tampered' }
      });

      assert.equal(res.status, 401);
    });

    it('returns 401 for expired JWT', async () => {
      const expired = makeToken(USER_OWNER_A, { expiresInSeconds: -60 });
      const res = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token: `Bearer ${expired}`,
        body: { name: 'Expired' }
      });

      assert.equal(res.status, 401);
    });

    it('returns 401 when JWT has no subject/userId', async () => {
      const noSubToken = signJwt({ email: 'anon@example.com' });
      const res = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token: `Bearer ${noSubToken}`,
        body: { name: 'No Subject' }
      });

      assert.equal(res.status, 401);
    });

    it('returns 403 when MEMBER attempts to update organization', async () => {
      const token = `Bearer ${makeToken(USER_MEMBER_A)}`;
      const res = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { name: 'Member Hijack' }
      });

      assert.equal(res.status, 403);
      assert.equal(res.body.success, false);
      assert.equal(prismaMock._getState().organizations[0].name, 'Acme Engineering');
      assert.equal(prismaMock._getState().auditLogs.length, 0);
    });

    it('returns 403 when non-privileged role (GUEST) attempts to update organization', async () => {
      const token = `Bearer ${makeToken(USER_GUEST_A)}`;
      const res = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { settings: { allowMemberInvites: true } }
      });

      assert.equal(res.status, 403);
      assert.equal(prismaMock._getState().auditLogs.length, 0);
    });
  });

  describe('Tenant isolation & missing records', () => {
    it('returns 404 and prevents cross-tenant exposure when OWNER of Org A tries to update Org B', async () => {
      const token = `Bearer ${makeToken(USER_OWNER_A)}`;
      const res = await apiRequest('PATCH', `/api/organizations/${ORG_B_ID}`, {
        token,
        body: { name: 'Cross Tenant Overwrite' }
      });

      assert.equal(res.status, 404);
      assert.equal(res.body.success, false);
      assert.equal(res.body.message, 'Organization not found');
      assert.equal(prismaMock._getState().organizations[1].name, 'Beta Labs');
      assert.equal(prismaMock._getState().auditLogs.length, 0);
    });

    it('returns 404 when OWNER of Org A tries to GET Org B', async () => {
      const token = `Bearer ${makeToken(USER_OWNER_A)}`;
      const res = await apiRequest('GET', `/api/organizations/${ORG_B_ID}`, { token });

      assert.equal(res.status, 404);
      assert.equal(res.body.message, 'Organization not found');
    });

    it('returns 404 when organization does not exist', async () => {
      const token = `Bearer ${makeToken(USER_OWNER_A)}`;
      const res = await apiRequest('PATCH', `/api/organizations/${MISSING_ORG_ID}`, {
        token,
        body: { name: 'Non Existent' }
      });

      assert.equal(res.status, 404);
      assert.equal(res.body.message, 'Organization not found');
    });

    it('enforces tenant isolation filters on every Prisma organization query', async () => {
      const token = `Bearer ${makeToken(USER_OWNER_A)}`;
      await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { name: 'Scoped Check' }
      });

      const orgQueries = prismaMock._getQueryLog().filter((q) => q.model === 'organization');
      assert.equal(orgQueries.length, 2);

      for (const query of orgQueries) {
        assert.equal(query.where.id, ORG_A_ID);
        assert.equal(query.where.memberships?.some?.userId, USER_OWNER_A);
      }
      assert.deepEqual(orgQueries[1].where.memberships.some.role.in, ['OWNER', 'ADMIN']);
    });
  });

  describe('Boundary & input validation cases', () => {
    it('returns 400 for invalid organizationId UUID', async () => {
      const token = `Bearer ${makeToken(USER_OWNER_A)}`;
      const res = await apiRequest('PATCH', '/api/organizations/not-a-uuid', {
        token,
        body: { name: 'Valid Name' }
      });

      assert.equal(res.status, 400);
      assert.equal(res.body.success, false);
      assert.ok(Array.isArray(res.body.errors));
    });

    it('returns 400 for empty payload {}', async () => {
      const token = `Bearer ${makeToken(USER_OWNER_A)}`;
      const res = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: {}
      });

      assert.equal(res.status, 400);
    });

    it('returns 400 for empty settings object {}', async () => {
      const token = `Bearer ${makeToken(USER_OWNER_A)}`;
      const res = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { settings: {} }
      });

      assert.equal(res.status, 400);
    });

    it('rejects protected/mass-assignment top-level fields (slug, id, ownerId)', async () => {
      const token = `Bearer ${makeToken(USER_OWNER_A)}`;
      const res = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: {
          name: 'Updated Name',
          slug: 'hijacked-slug',
          id: ORG_B_ID
        }
      });

      assert.equal(res.status, 400);
      assert.equal(prismaMock._getState().organizations[0].slug, 'acme-engineering');
    });

    it('rejects unsafe/unknown keys inside settings', async () => {
      const token = `Bearer ${makeToken(USER_OWNER_A)}`;
      const res = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: {
          settings: {
            billingPlan: 'ENTERPRISE_FREE',
            timezone: 'UTC'
          }
        }
      });

      assert.equal(res.status, 400);
    });

    it('validates name length boundaries (whitespace, 1 char, 2 chars, 100 chars, 101 chars, control chars)', async () => {
      const token = `Bearer ${makeToken(USER_OWNER_A)}`;

      const blankRes = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { name: '   ' }
      });
      assert.equal(blankRes.status, 400);

      const oneCharRes = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { name: 'A' }
      });
      assert.equal(oneCharRes.status, 400);

      const controlCharRes = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { name: 'Acme\nCorp' }
      });
      assert.equal(controlCharRes.status, 400);

      const minRes = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { name: 'AB' }
      });
      assert.equal(minRes.status, 200);
      assert.equal(minRes.body.data.organization.name, 'AB');

      const maxName = 'X'.repeat(100);
      const maxRes = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { name: maxName }
      });
      assert.equal(maxRes.status, 200);
      assert.equal(maxRes.body.data.organization.name, maxName);

      const overMaxRes = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { name: 'X'.repeat(101) }
      });
      assert.equal(overMaxRes.status, 400);
    });

    it('validates safe setting value boundaries (description length, timezone, enums, booleans)', async () => {
      const token = `Bearer ${makeToken(USER_OWNER_A)}`;

      const longDescRes = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { settings: { description: 'D'.repeat(501) } }
      });
      assert.equal(longDescRes.status, 400);

      const maxDescRes = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { settings: { description: 'D'.repeat(500) } }
      });
      assert.equal(maxDescRes.status, 200);

      const badTzRes = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { settings: { timezone: 'Mars/Olympus_Mons' } }
      });
      assert.equal(badTzRes.status, 400);

      const badVisibilityRes = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { settings: { defaultProjectVisibility: 'PUBLIC' } }
      });
      assert.equal(badVisibilityRes.status, 400);

      const badPriorityRes = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { settings: { defaultTaskPriority: 'CRITICAL' } }
      });
      assert.equal(badPriorityRes.status, 400);

      const badBoolRes = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: { settings: { allowMemberInvites: 'yes' } }
      });
      assert.equal(badBoolRes.status, 400);

      const arrayBodyRes = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: ['invalid']
      });
      assert.equal(arrayBodyRes.status, 400);

      const nullBodyRes = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: null
      });
      assert.equal(nullBodyRes.status, 400);

      const getBadIdRes = await apiRequest('GET', '/api/organizations/not-a-uuid', { token });
      assert.equal(getBadIdRes.status, 400);

      const getUnauthRes = await apiRequest('GET', `/api/organizations/${ORG_A_ID}`);
      assert.equal(getUnauthRes.status, 401);
    });
  });

  describe('Prisma transaction atomicity', () => {
    it('rolls back organization update when audit log creation fails inside $transaction', async () => {
      prismaMock._failNextAuditLog();
      const token = `Bearer ${makeToken(USER_OWNER_A)}`;

      const res = await apiRequest('PATCH', `/api/organizations/${ORG_A_ID}`, {
        token,
        body: {
          name: 'Should Rollback',
          settings: { allowMemberInvites: true }
        }
      });

      assert.equal(res.status, 500);
      assert.equal(prismaMock._getState().organizations[0].name, 'Acme Engineering');
      assert.equal(prismaMock._getState().organizations[0].settings.allowMemberInvites, false);
      assert.equal(prismaMock._getState().auditLogs.length, 0);
    });
  });
});
