import { createHash, randomBytes } from 'node:crypto';
export class HttpException extends Error {
  constructor(
    message,
    readonly status,
  ) {
    super(message);
  }
}
export class UnauthorizedException extends HttpException {
  constructor() {
    super('Sign in required', 401);
  }
}
export class ForbiddenException extends HttpException {
  constructor() {
    super('Access denied', 403);
  }
}
export class ConflictException extends HttpException {
  constructor(reason) {
    super(reason, 409);
  }
}
export const hash = (value) => createHash('sha256').update(value).digest('hex');
export const secret = () => randomBytes(32).toString('hex');
export const audit = (db, actor, action, workspace = null, target = null) =>
  db.$executeRaw`INSERT INTO local_audit(actor,action,workspace,target) VALUES (${actor}::uuid,${action},${workspace}::uuid,${target}::uuid)`;
export async function identify(db, req) {
  const token = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!token) throw new UnauthorizedException();
  const digest = hash(token);
  const session = await db.session.findUnique({ where: { tokenHash: digest } });
  if (session && session.expiresAt > new Date())
    return { id: session.userId, actor: session.userId };
  const key = await db.apiKey.findUnique({ where: { keyHash: digest } });
  if (!key || key.revokedAt || key.scopes.length !== 1 || !key.scopes[0])
    throw new UnauthorizedException();
  return { id: key.createdById, actor: key.id, scope: key.scopes[0], workspace: key.workspaceId };
}
export function check(user, workspace, scope) {
  if (user.workspace && (user.workspace !== workspace || user.scope !== scope))
    throw new ForbiddenException();
}
