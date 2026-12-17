# Axonio Self-Hosted

Run a single-owner Axonio memory service on one Docker host. The dashboard and API share one origin. No Cloud account is required. This directory is a standalone build. It uses the PostgreSQL lifecycle API described here. The Rust runtime at the repository root has its own API, database and build process. Neither installation reads the other’s data directory.

Start with a new database volume. To move from a compatible earlier self-hosted installation, use workspace export/import into a fresh project. Do not apply this schema to a managed database or point it at an older installation’s volume.

## Install

Use a recent Docker Compose v2 with --wait, Bash and OpenSSL. From the checkout root, in a fresh directory with no existing self-hosted configuration, run

```sh
cd self-hosted
umask 077
( set -C; printf 'DB_PASSWORD=%s\n' "$(openssl rand -hex 32)" > .env )
docker compose up -d --build --wait
password_file=$(mktemp "$HOME/.axonio-password.XXXXXXXX")
openssl rand -hex 24 > "$password_file"
docker compose exec -T api node server.cjs bootstrap admin@example.test < "$password_file"
printf 'Password file: %s\n' "$password_file"
```

Put the generated password in a password manager and remove the temporary file. Substitute your email before bootstrap. It is a local identifier. No verification email is sent. Alternatively pass a password of 16–256 characters on stdin from a password manager. The command takes an exclusive lock and refuses to run after any account exists. Changing .env does not reset passwords. There is no public registration or reset flow.

Open [the dashboard](http://127.0.0.1:8787). Sign in, create a workspace and expand **Clients & keys**. Pick Agent, Robot or Application, give it a name and assign a namespace (memory scope). Copy the key once. Run the displayed command with AXONIO_KEY set securely. An empty history is expected on first use. In **Memory explorer**, set the matching scope, expand **Save a fact or observation**, enter a key, text and source, save and search for a word in the text. Reload, sign in again and confirm the result.

**Installation downloads** include the pinned base images, npm lockfile dependencies and Prisma engine downloads. The optional test clients need separate downloads below. At runtime there are no external fonts, account, mail, object store, billing, analytics or model services. The API and database use an internal Docker network. Only nginx also joins the ingress network. The disconnected test isolates that network too. This does not establish air-gapped installation.

## Connect clients

| Consumer | URL on the developer host | Credential |
| --- | --- | --- |
| Operator | http://127.0.0.1:8787/ | Local email and password, eight-hour bearer session held in memory |
| REST | http://127.0.0.1:8787/api/v1/workspaces/WORKSPACE_ID/memory | Authorization Bearer client key |
| MCP streamable HTTP | http://127.0.0.1:8787/api/v1/mcp | Bearer client key on each POST |
| Public ClawClient ROS 2 bridge | http://127.0.0.1:8787/api/v1 | endpoint, workspace_id, api_key, store_name equal to scope |

Use Settings & activity to find the workspace ID. Use a distinct credential per client and customer boundary. Two clients with the same workspace and exact scope have deliberate read/write access to each other's data. Type is a label. Client keys cannot administer workspaces, inspect settings, list scopes or erase scopes. Rotate or revoke immediately in Clients & keys. Requests already underway may complete. The operator owns every local workspace. This release has no delegated human accounts. Keep application credentials backend-side and select them using authenticated customer identity.

For a LAN robot, use the server's DNS name, never the robot's loopback. Prefer an HTTPS reverse proxy on the same server forwarding the original paths and Authorization header to 127.0.0.1:8787. Disable buffering and request/body logging, restrict ingress to the intended network and install your CA on each client. Example Caddyfile

```
memory.lab.example {
  tls internal
  reverse_proxy 127.0.0.1:8787
}
```

Use https://memory.lab.example for the dashboard and AXONIO_URL, append /api/v1 for ClawClient and /api/v1/mcp for MCP. For a separate trusted proxy, set BIND_ADDRESS to a private interface address and PORT in .env, firewall access to the proxy and rerun docker compose up -d. Plain HTTP exposes bearer credentials. Never publish PostgreSQL. Keep clocks synchronized for validFrom.

### Contracts and examples

The [runnable example](examples.cjs) creates fake workspaces, uses the MCP SDK in two sessions, runs the [bridge](robots.py) in new Python processes and makes separate customer visits over REST. No client retries against a managed endpoint. For your own app, set AXONIO_URL, WORKSPACE and AXONIO_KEY, then use this example in Node 22 with a key assigned to customer-01

```js
const {AXONIO_URL,WORKSPACE,AXONIO_KEY}=process.env
const root=new URL('/api/v1/workspaces/'+WORKSPACE+'/memory/',AXONIO_URL)
async function post(path,body){
  const r=await fetch(new URL(path,root),{method:'POST',redirect:'error',
    headers:{Authorization:'Bearer '+AXONIO_KEY,'Content-Type':'application/json'},
    body:JSON.stringify(body)})
  if(!r.ok)throw Error('Axonio HTTP '+r.status)
  return r.json()
}
const scope='customer-01'
const now=new Date().toISOString()
await post('records',{scope,key:'contact',kind:'preference',content:'Email receipts',
  validFrom:now,evidence:[{source:'test checkout',observedAt:now}]})
// On a later visit only the retrieval call is needed.
console.log((await post('retrieve',{scope,query:'receipts'})).hits)
```

- REST and MCP share the same local implementation for records, history, evidence, retrieval, feedback, consolidation, checkpoints and counts. Search combines PostgreSQL text ranking, entity matches and optional cosine similarity. Feedback is stored for inspection. It does not tune ranking. Client MCP excludes forget_scope. Use POST, no persistent session required. The Cloud instance gateway, raw gRPC, other SDK transports, sync, media, billing and Cloud-only tools are outside this package. No Cloud import or export has been verified.
- The public Axoniodev/clawdb-ros2 client uses insert and search. The adapter maps store to scope and frame plus coordinates to a stable key. It returns recent observations in that frame. The bridge request omits radius, so this is not a geometric radius service. The adapter uses the standard observation fields only. No fleet sync, custom metadata passthrough, ROS graph or hardware control. A blocked route is context only. The newer gateway-based axonio_ros2 SDK is a different contract.
- Dashboard search is lexical. No embeddings are generated on the server. Supply embedding and embeddingModel together on both records and retrieve to enable PostgreSQL cosine scoring for matching model IDs and dimensions. For example, run sentence-transformers locally with SentenceTransformer('/models/my-model',local_files_only=True) and use model.encode(text).tolist() with a fixed model version. Download weights separately in advance. No model is bundled. Mismatched vectors have no semantic score. Text and entity queries still work. The offline test uses fixture vectors, not model inference.
- The Node 22 service builds from the files in this directory. Express serves the local React dashboard and API. Prisma runs the included migration before startup. There are no separate workers. REVISION_LIMIT optionally caps total revisions per workspace on lifecycle writes. Budget disk separately for forks and imports.
- Metrics are current counts. The service does not implement per-client cost reporting. Object references are unsupported. Task state is supplied by the caller. Completed tasks cannot be updated.

## Security boundaries

The host, Docker administrators, reverse proxy and local owner are trusted. A stolen owner session has full workspace access. A stolen client key permits reading and changing every record in its assigned namespace until revocation. Keep a separate key for each device. The service checks the key on every request and never treats a client-supplied workspace ID as authorization. Memory, evidence and tool output are untrusted input. Validate them before any downstream action. Keep database volumes and backups on encrypted storage. Review local firewall and proxy rules before enabling remote access. This single-host build has no high availability or distributed rate limiter.

## Operate

**Correction and branching.** Search by text or enter the fact key and choose View history. Inspect source and validity times. Correct the current revision and enter a new source. A correction closes the previous interval. Old revisions remain available in history and as-of search. New values need their own evidence and vectors. The dashboard shows the last 100 revisions. Page older ones with GET history?scope=...&key=...&beforeRevision=... . For a trial correction use Branches → Fork records into a fresh namespace. This snapshots all record revisions and remaps source IDs. It excludes tasks, metrics and permissions. Search and correct there, then switch back to the parent to compare. No merge exists for lifecycle rows. Reapply an approved change as a new parent revision.

**Removal.** Delete record removes all revisions for that key and associated retrieval feedback in that scope. References from derived records or existing task state in the scope block this operation. An owner can erase an entire namespace with DELETE /api/v1/workspaces/ID/memory/scope?scope=NAME. This also clears checkpoints and queries. Existing grants, fork lineage, audit entries and independent copies in branches survive. Revoke grants separately before reusing a namespace. PostgreSQL maintains indexes transactionally. Dead tuples and WAL can remain on disk. Neither operation sanitizes old backups or exports. There is no automatic retention expiry. Activity lists the most recent 100 events with time and operator email or client UUID. No memory text or raw keys are written to this audit table.

**Health.** Use docker compose ps -a, docker compose logs migrate api and GET /health (process) or /ready (database tables). The migrate service should exit with 0 before API startup. Check .env, volume ownership and migration output if startup fails. HTTP 401 usually indicates an expired session or revoked key, 403 a credential boundary and 409 a revision or destination conflict. Small synthetic tests on arm64 Docker used about 33 MiB API, 29 MiB DB and 8 MiB proxy at idle. Allow 2 CPUs and 4 GiB for a small trial build and monitor memory, database size and backup space. Exact cosine scoring scans scoped candidates. These figures are not throughput guarantees.

### Backup and restore

Use a private encrypted directory outside the checkout. Quiesce writes and save the release source, .env and any external TLS material separately. The database holds memory, tasks, account hashes, sessions, grants and audit. No additional storage volume is needed.

```sh
umask 077
backup=$(mktemp -d "$HOME/axonio-backup.XXXXXXXX")
docker compose exec -T db pg_dump -U axon -Fc axon > "$backup/db.dump"
cp .env "$backup/config"
docker compose exec -T db pg_restore --list < "$backup/db.dump" > "$backup/contents"
```

Restore the same code version to a **new** project with an empty volume. Set backup to the private folder above. Do not bootstrap again.

```sh
export COMPOSE_PROJECT_NAME=axonio-restored PORT=8788
cp "$backup/config" .env.restore
chmod 600 .env.restore
docker compose --env-file .env.restore up -d --wait db
docker compose --env-file .env.restore exec -T db pg_restore -U axon -d axon --exit-on-error --no-owner < "$backup/db.dump"
docker compose --env-file .env.restore up -d --build --wait
```

Verify records, revision counts, an allowed key and a denied key before switching traffic. A snapshot can revive sessions or keys revoked after capture. Reconcile revocations before reconnecting. Use a new shell to return to the original project. Never use down -v for routine maintenance.

### Workspace portability

For trusted, small self-hosted transfers only. Use a private directory as above. On the source set SOURCE to the workspace UUID. On the destination create an empty workspace with no keys, set TARGET and transfer the file securely.

```sh
docker compose exec -T api node portable.cjs export "$SOURCE" > "$backup/memory.json"
# On destination
docker compose exec -T api node portable.cjs import "$TARGET" < "$backup/memory.json"
```

axonio/lifecycle/1 JSON contains revisions, IDs, evidence, embeddings, source relationships, task state and branch lineage. It excludes credentials, memberships, operational data, audit, query feedback and external objects. Unknown envelope or row fields and attached object references fail validation. Nonempty targets, existing grants and UUID collisions abort import. Import uses a single transaction and loads the file into memory. Create new grants after inspection. Treat arbitrary user content as sensitive, including secrets someone typed into a memory. Review before sharing. There is no automatic redaction of record contents.

**Upgrade.** Take and verify a backup, stop web and api, check out the new release, run docker compose up -d --build --wait. Check migration logs, readiness and synthetic retrieval. For irreversible changes restore the previous release and dump into a fresh volume. Keep the failed volume offline for diagnosis.

## Run the release checks

Use Node 22, Python 3.11+, Git and a disposable installation from the quickstart. Run in self-hosted/. The examples create synthetic workspaces. recovery.test.sh stops and recreates the source project without deleting its volume, then creates two new projects on random ports. Test volumes persist after shutdown. PROOF contains synthetic credentials and must stay private.

```sh
npm ci
npx playwright install chromium
tmp=$(mktemp -d)
git clone https://github.com/Axoniodev/clawdb-ros2.git "$tmp/bridge"
git -C "$tmp/bridge" checkout 2fc12756bf3077b9e44466261a1dc673694f4e27
python3 -m venv "$tmp/venv"
. "$tmp/venv/bin/activate"
python3 -m pip install requests==2.32.5
export PYTHONPATH="$tmp/bridge" AXONIO_URL=http://127.0.0.1:8787
export EMAIL=admin@example.test PASSWORD="$(cat "$password_file")"
export PROOF="$tmp/proof.json" COMPOSE_PROJECT_NAME=axonio-local
node examples.cjs
node dashboard.test.cjs
bash offline.test.sh
bash recovery.test.sh
unset PASSWORD
```

Run the tests before removing the temporary password file or supply the password through your test secret manager.
