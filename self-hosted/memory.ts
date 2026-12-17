import { z } from 'zod';
import { audit, check, ConflictException, HttpException } from './local';

const scope = z.string().trim().min(1).max(128);
const key = z.string().trim().min(1).max(256);
const revision = z.number().int().nonnegative().default(0);
const uuid = z.string().uuid();
const time = z.string().datetime({ offset: true });
const vector = {
  embedding: z.array(z.number().finite().min(-1e6).max(1e6)).min(1).max(4096).optional(),
  embeddingModel: key.optional(),
  entities: z.array(key).max(100).default([]),
};
const body = {
  scope,
  key,
  kind: z.enum(['semantic', 'episodic', 'procedural', 'preference', 'spatial']),
  expectedRevision: revision,
  content: z.string().trim().min(1).max(64000),
  validFrom: time,
};
const schemas = {
  write: {
    ...body,
    ...vector,
    confidence: z.number().min(0).max(1).default(1),
    evidence: z
      .array(
        z
          .object({ source: z.string().min(1), observedAt: time, objectKey: z.never().optional() })
          .passthrough(),
      )
      .min(1)
      .max(100),
    relations: z.array(z.record(z.string(), z.unknown())).default([]),
    experience: z.record(z.string(), z.unknown()).optional(),
  },
  history: { scope, key, beforeRevision: z.coerce.number().int().positive().optional() },
  evidence: { scope, memoryId: uuid },
  retrieve: {
    ...vector,
    scope,
    query: z.string().trim().max(4096).default(''),
    kind: body.kind.optional(),
    asOf: time.optional(),
    topK: z.number().int().min(1).max(50).default(5),
  },
  consolidate: {
    scope,
    key,
    expectedRevision: revision,
    validFrom: time,
    content: body.content,
    sourceIds: z.array(uuid).min(2).max(30),
  },
  feedback: { scope, queryId: uuid, supportedIds: z.array(uuid).max(50) },
  checkpoint: { scope, taskId: key, state: z.record(z.string(), z.unknown()), expectedRevision: revision },
  resume: { scope, taskId: key },
  metrics: { scope },
};
const limit = Number(process.env.REVISION_LIMIT || Number.MAX_SAFE_INTEGER);
if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Invalid REVISION_LIMIT');
function requireValid(ok, message) {
  if (!ok) throw new HttpException(message, 400);
}
function found(row) {
  if (!row) throw new HttpException('Not found', 404);
  return row;
}

// Both transports pass through the same validation and authorization boundary.
export function createMemory(db) {
  async function run(user, workspaceId, op, input) {
    const data = z.object(schemas[op]).strict().parse(input);
    check(user, workspaceId, data.scope);
    const where = { workspaceId, scope: data.scope };
    if (data.embedding || data.embeddingModel)
      requireValid(
        data.embeddingModel && data.embedding?.some(Boolean),
        'Supply a nonzero vector and model',
      );
    return db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${workspaceId},0))`;
      const table = tx.agentMemory;
      const sources = (ids) => table.findMany({ where: { ...where, id: { in: ids } } });
      switch (op) {
        case 'history': {
          const rows = await table.findMany({
            where: { ...where, key: data.key, revision: { lt: data.beforeRevision } },
            orderBy: { revision: 'desc' },
            take: 100,
          });
          return rows.reverse();
        }
        case 'evidence': {
          const record = found(await table.findFirst({ where: { ...where, id: data.memoryId } }));
          return { record, sources: await sources(record.sourceIds), media: [] };
        }
        case 'write':
        case 'consolidate': {
          const { expectedRevision, ...fields } = data;
          const validFrom = new Date(data.validFrom);
          requireValid(validFrom.getTime() <= Date.now(), 'Future observation');
          const current = await table.findFirst({
            where: { ...where, key: data.key, validTo: null },
          });
          if ((current?.revision ?? 0) !== expectedRevision)
            throw new ConflictException('Reload the latest revision');
          if (current)
            requireValid(
              validFrom > current.validFrom,
              'Observation must follow previous revision',
            );
          if ((await table.count({ where: { workspaceId } })) >= limit)
            throw new HttpException('Revision limit reached', 429);
          if (op === 'consolidate') {
            const records = await sources(data.sourceIds);
            requireValid(
              records.length === data.sourceIds.length &&
                records.every((r) => r.key !== data.key && r.validFrom <= validFrom),
              'Invalid sources',
            );
            Object.assign(fields, {
              kind: 'procedural',
              confidence: Math.min(...records.map((r) => r.confidence)),
              evidence: records.flatMap((r) => r.evidence),
              relations: [],
              entities: [...new Set(records.flatMap((r) => r.entities))],
            });
          }
          if (current)
            await table.update({ where: { id: current.id }, data: { validTo: validFrom } });
          const entry = await table.create({
            data: {
              embedding: [],
              sourceIds: [],
              ...fields,
              workspaceId,
              revision: expectedRevision + 1,
              validFrom,
            },
          });
          await audit(tx, user.actor, op, workspaceId, entry.id);
          return entry;
        }
        case 'retrieve': {
          const at = data.asOf ? new Date(data.asOf) : new Date();
          requireValid(
            at.getTime() <= Date.now() && (data.query || data.embedding || data.entities.length),
            'Provide search terms, entities or vector and a valid time',
          );
          const hits = await tx.$queryRaw`
 WITH input AS (SELECT plainto_tsquery('english',${data.query}) AS terms,
 ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(data.embedding ?? [])}::jsonb)::float8) AS v,
 ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(data.entities)}::jsonb)) AS names),
 matches AS (SELECT m.*,
 ts_rank(to_tsvector('english',content),terms) AS "lexicalScore",
 (entities && names)::int AS "entityScore",
 CASE WHEN "embeddingModel"=${data.embeddingModel ?? null} AND cardinality(embedding)=cardinality(v)
 THEN (SELECT sum(x*y)/nullif(sqrt(sum(x*x)*sum(y*y)),0) FROM unnest(embedding,v) pair(x,y)) END AS "semanticScore"
 FROM agent_memories m,input WHERE "workspaceId"=${workspaceId}::uuid AND scope=${data.scope}
 AND kind=coalesce(${data.kind ?? null}::text,kind)
 AND "validFrom"<=${at} AND ("validTo" IS NULL OR "validTo">${at})),
 ranked AS (SELECT *, "lexicalScore"+"entityScore"+greatest(0,"semanticScore") score FROM matches)
 SELECT * FROM ranked WHERE score>0 ORDER BY score DESC,"validFrom" DESC,id LIMIT ${data.topK}`;
          const query = await tx.agentMemoryQuery.create({
            data: { ...where, retrievedIds: hits.map((h) => h.id), supportedIds: [] },
          });
          return { hits, abstain: !hits.length, asOf: at, queryId: query.id };
        }
        case 'feedback': {
          const query = found(
            await tx.agentMemoryQuery.findFirst({ where: { ...where, id: data.queryId } }),
          );
          requireValid(
            data.supportedIds.every((id) => query.retrievedIds.includes(id)),
            'Unknown hit',
          );
          if (query.rated) throw new ConflictException('Feedback already recorded');
          await tx.agentMemoryQuery.update({
            where: { id: query.id },
            data: { rated: true, supportedIds: data.supportedIds },
          });
          return { recorded: true };
        }
        case 'checkpoint':
        case 'resume': {
          const task = { ...where, taskId: data.taskId };
          const unique = { workspaceId_scope_taskId: task };
          const prior = await tx.agentCheckpoint.findUnique({ where: unique });
          if (op === 'resume') return found(prior);
          if (
            (prior?.revision ?? 0) !== data.expectedRevision ||
            prior?.state.status === 'completed'
          )
            throw new ConflictException('Task changed or completed');
          const ids = [
            ...new Set((data.state.completedActions ?? []).flatMap((a) => a.evidenceIds ?? [])),
          ];
          requireValid((await sources(ids)).length === ids.length, 'Unknown evidence');
          const update = { state: data.state, revision: data.expectedRevision + 1 };
          await audit(tx, user.actor, op, workspaceId);
          return tx.agentCheckpoint.upsert({
            where: unique,
            update,
            create: { ...task, ...update },
          });
        }
        case 'metrics':
          return {
            revisions: await table.count({ where }),
            queries: await tx.agentMemoryQuery.count({ where }),
            tasks: await tx.agentCheckpoint.count({ where }),
          };
      }
    });
  }
  function install(route, prefix, admin) {
    for (const [method, path, op] of [
      ['post', 'records', 'write'],
      ['get', 'records/:memoryId', 'evidence'],
      ['get', 'history', 'history'],
      ['post', 'retrieve', 'retrieve'],
      ['post', 'checkpoints', 'checkpoint'],
      ['get', 'checkpoints/:taskId', 'resume'],
      ['post', 'feedback', 'feedback'],
      ['post', 'consolidate', 'consolidate'],
      ['get', 'metrics', 'metrics'],
    ]) {
      route(method, prefix + path, (req, user, w) => {
        const { id, ...params } = req.params;
        return run(user, w, op, method === 'get' ? { ...req.query, ...params } : req.body);
      });
    }
    route('get', prefix + 'scopes', async (_, user, workspaceId) => {
      admin(user);
      return db.agentMemory.findMany({
        where: { workspaceId },
        select: { scope: true },
        distinct: ['scope'],
      });
    });
    route('delete', prefix + 'scope', async (req, user, workspaceId) => {
      admin(user);
      const where = { workspaceId, scope: scope.parse(req.query.scope) };
      return db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${workspaceId},0))`;
        await tx.agentMemoryQuery.deleteMany({ where });
        await tx.agentCheckpoint.deleteMany({ where });
        const result = await tx.agentMemory.deleteMany({ where });
        await audit(tx, user.actor, 'clear namespace', workspaceId);
        return { deleted: result.count };
      });
    });
  }
  function tools(server, user) {
    for (const [op, shape] of Object.entries(schemas)) {
      const name = (['checkpoint', 'resume'].includes(op) ? 'axonio_task_' : 'axonio_memory_') + op;
      const nested = !['history', 'evidence', 'resume', 'metrics'].includes(op);
      server.tool(
        name,
        'Scoped memory ' + op,
        nested
          ? { input: z.object(shape).strict() }
          : op === 'history'
            ? { scope, key, before_revision: schemas.history.beforeRevision }
            : shape,
        async (args) => {
          try {
            const input = nested ? args.input : args;
            if (op === 'history' && input.before_revision !== undefined) {
              input.beforeRevision = input.before_revision;
              delete input.before_revision;
            }
            const result = await run(user, user.workspace, op, input);
            return { content: [{ type: 'text', text: JSON.stringify(result) }] };
          } catch (e) {
            throw Error(e instanceof HttpException ? e.message : 'Check input and scope');
          }
        },
      );
    }
  }
  return { run, install, tools };
}
