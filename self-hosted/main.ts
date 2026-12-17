import { PrismaClient } from '@prisma/client';
import { createMemory } from './memory';
import {
  UnauthorizedException,
  ForbiddenException,
  ConflictException,
  HttpException,
} from './local';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { identify, check, secret, hash, audit } from './local';
import { scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import express from 'express';
import helmet from 'helmet';
import { z } from 'zod';
const uuid = z.string().uuid();
const label = z.string().trim().min(1).max(128);
const password = z.string().min(16).max(256);
const keyFields = { id: true, name: true, scopes: true, createdAt: true, revokedAt: true };
const api = '/api/v1';
const admin = (user) => {
  if (user.workspace) throw new ForbiddenException();
};
async function start() {
  const app = express();
  app.disable('x-powered-by');
  const db = new PrismaClient();
  const memory = createMemory(db);
  if (process.argv[2] === 'bootstrap') {
    const email = z.string().email().parse(process.argv[3]);
    const pass = password.parse(readFileSync(0, 'utf8').trim());
    const salt = secret();
    const passwordHash = salt + '.' + scryptSync(pass, salt, 64).toString('hex');
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE users IN EXCLUSIVE MODE`;
      if (await tx.user.count()) throw Error('already initialized');
      const owner = await tx.user.create({ data: { email, passwordHash } });
      await audit(tx, owner.id, 'bootstrap');
    });
    await db.$disconnect();
    return;
  }

  app.use(
    helmet({ contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } } }),
    express.json({ limit: '900kb' }),
    express.static('public'),
  );
  function respond(error, res) {
    const code =
      error instanceof HttpException ? error.status : error instanceof z.ZodError ? 400 : 500;
    if (!res.headersSent)
      res.status(code).json({
        message:
          code === 500
            ? 'Database or server error'
            : error instanceof z.ZodError
              ? 'Invalid fields'
              : error.message,
      });
  }
  const router = express.Router();
  const route = (method, path, fn) =>
    router[method](path, async (req, res) => {
      try {
        const user = path === '/login' ? null : await identify(db, req);
        const w = req.params.id;
        if (w) {
          uuid.parse(w);
          if (user.workspace && user.workspace !== w) throw new ForbiddenException();
          if (
            !(await db.workspace.findFirst({
              where: { id: w, ownerId: user.id },
            }))
          )
            throw new ForbiddenException();
        }
        const result = await fn(req, user, w, res);
        if (result !== undefined) res.json(result);
      } catch (e) {
        respond(e, res);
      }
    });
  app.use('/health', (_req, res) => res.sendStatus(200));
  app.use('/ready', async (_req, res) => {
    try {
      await db.$queryRaw`SELECT 1 FROM local_audit,agent_memories LIMIT 0`;
      res.sendStatus(200);
    } catch {
      res.sendStatus(503);
    }
  });
  route('post', '/login', async (req) => {
    const email = z.string().email().parse(req.body.email);
    const owner = await db.user.findUnique({ where: { email } });
    const [salt, digest] = owner?.passwordHash?.split('.') ?? ['', ''];
    const derived = scryptSync(password.parse(req.body.password), salt, 64);
    if (!digest || !timingSafeEqual(derived, Buffer.from(digest, 'hex')))
      throw new UnauthorizedException();
    const token = secret();
    await db.session.create({
      data: {
        userId: owner.id,
        tokenHash: hash(token),
        expiresAt: new Date(Date.now() + 8 * 3600000),
      },
    });
    return { token };
  });
  route('get', '/time', async () => ({ now: new Date().toISOString() }));
  route('post', '/logout', async (req, user) => {
    admin(user);
    return db.session.deleteMany({
      where: { tokenHash: hash(req.headers.authorization.slice(7)) },
    });
  });
  route('get', '/workspaces', async (_, user) => {
    admin(user);
    return db.workspace.findMany({ where: { ownerId: user.id }, select: { id: true, name: true } });
  });
  route('post', '/workspaces', async (req, user) => {
    admin(user);
    return db.$transaction(async (tx) => {
      const w = await tx.workspace.create({
        data: {
          name: label.parse(req.body.name),
          ownerId: user.id,
        },
        select: { id: true, name: true },
      });
      await audit(tx, user.id, 'create workspace', w.id);
      return w;
    });
  });
  const base = '/workspaces/:id';
  route('get', base + '/settings', async (_, user, w) => {
    admin(user);
    return {
      keys: await db.apiKey.findMany({ where: { workspaceId: w }, select: keyFields }),
      events:
        await db.$queryRaw`SELECT a.*,u.email FROM local_audit a LEFT JOIN users u ON u.id=a.actor WHERE workspace=${w}::uuid ORDER BY at DESC LIMIT 100`,
      branches: await db.$queryRaw`SELECT * FROM local_branches WHERE workspace=${w}::uuid`,
    };
  });
  route('post', base + '/keys', async (req, user, w) => {
    admin(user);
    const { action, id } = z
      .object({ action: z.enum(['create', 'rotate', 'revoke']), id: uuid.optional() })
      .parse(req.body);
    return db.$transaction(async (tx) => {
      let name, scopes;
      if (action === 'create') {
        name =
          z.enum(['Agent', 'Robot', 'Application']).parse(req.body.type) +
          ' · ' +
          label.parse(req.body.name);
        scopes = [label.parse(req.body.scope)];
      } else {
        const old = await tx.apiKey.update({
          where: { id: uuid.parse(id), workspaceId: w, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await audit(tx, user.id, 'revoke', w, old.id);
        if (action === 'revoke') return { revoked: true };
        name = old.name;
        scopes = old.scopes;
      }
      const token = secret();
      const key = await tx.apiKey.create({
        data: {
          workspaceId: w,
          createdById: user.id,
          name,
          scopes,
          keyHash: hash(token),
        },
        select: keyFields,
      });
      await audit(tx, user.id, action + ' key', w, key.id);
      return { ...key, token };
    });
  });
  route('post', base + '/branch', async (req, user, w) => {
    admin(user);
    const { scope, parent } = z.object({ scope: label, parent: label }).parse(req.body);
    return db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${w},0))`;
      if (
        scope === parent ||
        (await tx.agentMemory.count({ where: { workspaceId: w, scope } })) ||
        (await tx.agentCheckpoint.count({ where: { workspaceId: w, scope } })) ||
        (await tx.apiKey.count({ where: { workspaceId: w, scopes: { has: scope } } }))
      )
        throw new ConflictException('Use a fresh, unassigned namespace');
      await tx.$executeRaw`INSERT INTO local_branches(workspace,scope,parent) VALUES(${w}::uuid,${scope},${parent})`;
      const copied = await tx.$executeRaw`WITH src AS MATERIALIZED (
 SELECT *,gen_random_uuid() AS replacement FROM agent_memories WHERE "workspaceId"=${w}::uuid AND scope=${parent})
 INSERT INTO agent_memories
 SELECT (jsonb_populate_record(NULL::agent_memories,to_jsonb(s)||jsonb_build_object(
 'scope',${scope}::text,'id',replacement,'sourceIds',ARRAY(SELECT m.replacement FROM unnest(s."sourceIds") WITH ORDINALITY u(id,n) JOIN src m ON m.id=u.id ORDER BY n)))).* FROM src s`;
      if (!copied) throw new ConflictException('Source namespace is empty');
      await audit(tx, user.id, 'branch', w);
      return { copied };
    });
  });
  route('delete', base + '/record', async (req, user, w) => {
    admin(user);
    const { scope, key } = z
      .object({ scope: label, key: z.string().trim().min(1).max(256) })
      .parse(req.query);
    return db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${w},0))`;
      const rows = await tx.agentMemory.findMany({
        where: { workspaceId: w, scope, key },
        select: { id: true },
      });
      if (!rows.length) throw new ConflictException('Record missing');
      const ids = rows.map((r) => r.id);
      if (
        (await tx.agentMemory.count({
          where: { workspaceId: w, scope, sourceIds: { hasSome: ids } },
        })) ||
        (await tx.agentCheckpoint.count({ where: { workspaceId: w, scope } }))
      )
        throw new ConflictException(
          'Derived records or task state exist. Review dependencies before clearing the scope.',
        );
      await tx.agentMemoryQuery.deleteMany({
        where: { workspaceId: w, scope, retrievedIds: { hasSome: ids } },
      });
      const result = await tx.agentMemory.deleteMany({ where: { workspaceId: w, scope, key } });
      await audit(tx, user.id, 'delete revisions', w, ids[0]);
      return result;
    });
  });
  memory.install(route, base + '/memory/', admin);
  route('post', base + '/memory/insert', async (req, user, w) => {
    const scope = label.parse(req.body.store);
    check(user, w, scope);
    const f = z
      .object({
        frame_id: label,
        x: z.number(),
        y: z.number(),
        z: z.number(),
        obstacle_type: label,
        confidence: z.number(),
        timestamp: z.number(),
      })
      .parse(req.body.fields);
    const key = 'route-' + hash(JSON.stringify([f.frame_id, f.x, f.y, f.z])).slice(0, 24);
    const previous = (await memory.run(user, w, 'history', { scope, key })).at(-1);
    const record = await memory.run(user, w, 'write', {
      scope,
      key,
      kind: 'spatial',
      content: f.obstacle_type,
      expectedRevision: previous?.revision ?? 0,
      confidence: f.confidence,
      validFrom: new Date().toISOString(),
      evidence: [
        {
          source: user.actor,
          observedAt: new Date(f.timestamp * 1000).toISOString(),
          modality: 'sensor',
          frame: { coordinateFrame: f.frame_id, x: f.x, y: f.y, z: f.z, uncertaintyMeters: 0 },
        },
      ],
    });

    return { id: record.id, key, status: 'stored' };
  });
  route('post', base + '/memory/search', async (req, user, w) => {
    const scope = label.parse(req.body.store);
    check(user, w, scope);
    const frame = label.parse(req.body.filter?.frame_id);
    const limit = z.number().int().min(1).max(100).parse(req.body.limit);
    const records =
      await db.$queryRaw`SELECT m.id,jsonb_build_object('frame_id',${frame}::text,'x',f->'x','y',f->'y','z',f->'z',
 'timestamp',extract(epoch from m."validFrom"),'confidence',m.confidence,'obstacle_type',m.content,'key',m.key) AS fields
 FROM agent_memories m CROSS JOIN LATERAL (SELECT p.evidence->0->'frame' AS f FROM agent_memories p
 WHERE p."workspaceId"=m."workspaceId" AND p.scope=m.scope AND p.key=m.key AND p.evidence->0->'frame' IS NOT NULL ORDER BY revision DESC LIMIT 1) source
 WHERE m."workspaceId"=${w}::uuid AND m.scope=${scope} AND m."validTo" IS NULL AND f->>'coordinateFrame'=${frame}
 ORDER BY m."validFrom" DESC LIMIT ${limit}`;
    return { records };
  });
  route('post', '/mcp', async (req, user, _, res) => {
    if (!user.workspace) throw new ForbiddenException();
    const server = new McpServer({ name: 'axonio', version: '1.0.0' });
    memory.tools(server, user);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => void server.close());
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.use(api, router);
  app.use((error, req, res, next) => res.status(400).json({ message: 'Malformed request' }));
  const server = app.listen(4000, '0.0.0.0');
  process.on('SIGTERM', () => server.close(() => db.$disconnect()));
}
start().catch((e) => {
  console.error(
    'Startup failed',
    e.constructor.name,
    'Check migrations, database access and bootstrap input. Bootstrap requires an empty user table.',
  );
  process.exit(1);
});
