// Local operator CLI. Never serializes credentials, sessions or workspace metadata.
const { PrismaClient } = require('@prisma/client');
const { readFileSync } = require('node:fs');
const { z } = require('zod');
const db = new PrismaClient();
const version = 'axonio/lifecycle/1';
const uuid = z.string().uuid();
const object = z.record(z.string(), z.unknown());
const record = z
  .object({
    id: uuid,
    scope: z.string(),
    key: z.string(),
    revision: z.number().int().positive(),
    kind: z.string(),
    content: z.string(),
    evidence: z.array(object),
    entities: z.array(z.string()),
    relations: z.array(object),
    embedding: z.array(z.number()),
    embeddingModel: z.string().nullable(),
    validFrom: z.string(),
    validTo: z.string().nullable(),
    recordedAt: z.string(),
    sourceIds: z.array(uuid),
    experience: object.nullable(),
    confidence: z.number(),
  })
  .strict();
const format = z
  .object({
    version: z.literal(version),
    records: z.array(record),
    tasks: z.array(
      z
        .object({
          scope: z.string(),
          taskId: z.string(),
          revision: z.number(),
          state: object,
          updatedAt: z.string(),
        })
        .strict(),
    ),
    branches: z.array(
      z.object({ scope: z.string(), parent: z.string(), forked: z.string() }).strict(),
    ),
  })
  .strict();
async function run() {
  const [, , mode, workspace] = process.argv;
  const w = uuid.parse(workspace);
  if (!['export', 'import'].includes(mode)) throw Error('Expected export or import');
  const input = mode === 'import' ? format.parse(JSON.parse(readFileSync(0, 'utf8'))) : null;
  await db
    .$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${w},0))`;
        const { ownerId } = await tx.workspace.findUniqueOrThrow({ where: { id: w } });
        const rows =
          await tx.$queryRaw`SELECT to_jsonb(m)-'workspaceId' AS data FROM agent_memories m WHERE "workspaceId"=${w}::uuid`;
        const tasks =
          await tx.$queryRaw`SELECT to_jsonb(t)-'workspaceId' AS data FROM agent_checkpoints t WHERE "workspaceId"=${w}::uuid`;
        const branches =
          await tx.$queryRaw`SELECT to_jsonb(b)-'workspace' AS data FROM local_branches b WHERE workspace=${w}::uuid`;
        const data =
          input ??
          format.parse({
            version,
            records: rows.map((r) => r.data),
            tasks: tasks.map((r) => r.data),
            branches: branches.map((r) => r.data),
          });
        if (data.records.some((r) => r.evidence.some((e) => e.objectKey)))
          throw Error('Unsupported object evidence');
        if (input) {
          if (
            rows.length ||
            tasks.length ||
            branches.length ||
            (await tx.apiKey.count({ where: { workspaceId: w } }))
          )
            throw Error('Conflict: use a fresh workspace without keys');
          const encoded = JSON.stringify(input);
          await tx.$executeRaw`INSERT INTO agent_memories SELECT (jsonb_populate_record(NULL::agent_memories,r||jsonb_build_object('workspaceId',${w}::uuid))).* FROM jsonb_array_elements(${encoded}::jsonb->'records') r`;
          await tx.$executeRaw`INSERT INTO agent_checkpoints SELECT (jsonb_populate_record(NULL::agent_checkpoints,r||jsonb_build_object('workspaceId',${w}::uuid))).* FROM jsonb_array_elements(${encoded}::jsonb->'tasks') r`;
          await tx.$executeRaw`INSERT INTO local_branches SELECT (jsonb_populate_record(NULL::local_branches,r||jsonb_build_object('workspace',${w}::uuid))).* FROM jsonb_array_elements(${encoded}::jsonb->'branches') r`;
        }
        await tx.$executeRaw`INSERT INTO local_audit(actor,action,workspace) VALUES (${ownerId}::uuid,${'operator CLI ' + mode},${w}::uuid)`;
        return data;
      },
      { timeout: 60000 },
    )
    .then((data) => {
      if (!input) console.log(JSON.stringify(data));
    });
}
run()
  .catch((e) => {
    console.error(
      e instanceof z.ZodError
        ? 'Unsupported fields or format at ' + e.issues.map((i) => i.path.join('.')).join(', ')
        : /^(Conflict:|Unsupported object|Expected export)/.test(e.message)
          ? e.message
          : 'Transfer failed. Check workspace, JSON, database and conflicting record IDs.',
    );
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
