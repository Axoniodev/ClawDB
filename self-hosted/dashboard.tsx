import { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { LifecyclePanel } from './panel';
import { apiFetch } from './ui';
function Dashboard() {
  const [token, login] = useState('');
  const [spaces, list] = useState([]);
  const [w, select] = useState('');
  const [scope, change] = useState('default');
  const [data, settings] = useState(null);
  const [issued, show] = useState(null);
  const [error, report] = useState('');
  const [version, refresh] = useState(0);
  const base = '/workspaces/' + w;
  const call = (path, body?, method = body ? 'POST' : 'GET') =>
    apiFetch(path, { method, token, body: JSON.stringify(body) });
  async function run(fn) {
    report('');
    try {
      await fn();
    } catch (e) {
      report(e.message);
    }
  }
  function form(fn) {
    return (e) => {
      e.preventDefault();
      const values = Object.fromEntries(new FormData(e.currentTarget));
      run(() => fn(values));
    };
  }
  function choose(id) {
    select(id);
    show(null);
    settings(null);
    change('default');
  }
  useEffect(() => {
    if (token)
      run(async () => {
        const items = await call('/workspaces');
        list(items);
        if (!w && items.length) choose(items[0].id);
      });
  }, [token, version]);
  useEffect(() => {
    let active = true;
    if (w)
      run(async () => {
        const result = await call(base + '/settings');
        if (active) settings(result);
      });
    return () => {
      active = false;
    };
  }, [w, version]);
  async function issue(input) {
    show(null);
    const key = await call(base + '/keys', input);
    if (key.token) show(key);
    refresh((v) => v + 1);
  }
  return (
    <>
      <nav>
        <h1 className="mr-auto">
          Axonio <span className="text-ink-2 font-normal"> / Self-hosted</span>
        </h1>
        {token && (
          <button
            onClick={() =>
              run(async () => {
                await call('/logout', {});
                location.reload();
              })
            }
          >
            Sign out
          </button>
        )}
      </nav>
      {error && (
        <p role="alert" className="text-red-300">
          {error}
        </p>
      )}
      {!token ? (
        <section>
          <h2>Operator sign in</h2>
          <form onSubmit={form(async (input) => login((await call('/login', input)).token))}>
            <input type="email" required name="email" placeholder="Email" />
            <input type="password" name="password" required placeholder="Password" />
            <button>Sign in</button>
          </form>
        </section>
      ) : (
        <>
          <nav>
            {spaces.length > 0 && (
              <select aria-label="Workspace" value={w} onChange={(e) => choose(e.target.value)}>
                {spaces.map((x) => (
                  <option value={x.id} key={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            )}
            <form
              onSubmit={form(async (input) => {
                choose((await call('/workspaces', input)).id);
                refresh((v) => v + 1);
              })}
            >
              <input name="name" required placeholder="Workspace name" />
              <button>Create workspace</button>
            </form>
          </nav>
          {w && (
            <>
              <details open={!!issued || !data?.keys.length}>
                <summary>Clients & keys</summary>
                <form onSubmit={form((input) => issue({ ...input, action: 'create' }))}>
                  <select name="type">
                    {['Agent', 'Robot', 'Application'].map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </select>
                  <input required placeholder="Client name" name="name" />
                  <input required name="scope" placeholder="Namespace" />
                  <button>Issue key</button>
                </form>
                {issued && (
                  <>
                    <p>Copy once and store securely. Set AXONIO_KEY in your client environment.</p>
                    <pre>{issued.token}</pre>
                    <pre>
                      {'curl -G "' +
                        location.origin +
                        '/api/v1' +
                        base +
                        '/memory/history" -H "Authorization: Bearer $AXONIO_KEY" --data scope=' +
                        encodeURIComponent(issued.scopes[0]).replaceAll("'", '%27') +
                        ' --data-urlencode key=example'}
                    </pre>
                    <button onClick={() => show(null)}>Dismiss</button>
                  </>
                )}
                {data?.keys.map((k) => (
                  <nav key={k.id}>
                    <span className="mr-auto text-sm">
                      {k.name} / {k.scopes[0]} · {k.id.slice(0, 8)}
                    </span>
                    {k.revokedAt
                      ? 'Revoked'
                      : ['rotate', 'revoke'].map((action) => (
                          <button
                            key={action}
                            onClick={() =>
                              confirm(action + ' this key immediately?') &&
                              run(() => issue({ action, id: k.id }))
                            }
                          >
                            {action}
                          </button>
                        ))}
                  </nav>
                ))}
              </details>
              <h1>Memory explorer</h1>
              <p className="text-ink-2 text-sm">
                Text search active · Vector search off in dashboard · API accepts local vectors
              </p>
              <details>
                <summary>Branches</summary>
                <form
                  onSubmit={form(async (input) => {
                    await call(base + '/branch', input);
                    change(input.scope);
                    refresh((v) => v + 1);
                  })}
                >
                  <input name="parent" placeholder="Source namespace" required />
                  <input name="scope" placeholder="New branch namespace" required />
                  <button>Fork records</button>
                </form>
                {data?.branches.map((b) => (
                  <p key={b.scope}>
                    {b.parent} → {b.scope} · {b.forked}
                  </p>
                ))}
              </details>
              <LifecyclePanel
                key={w + ':' + version}
                workspaceId={w}
                token={token}
                local={{
                  scope,
                  change,
                  remove: (key) =>
                    call(
                      base + '/record?' + new URLSearchParams({ scope, key }),
                      undefined,
                      'DELETE',
                    ),
                }}
              />
              <details
                onToggle={(e) => {
                  if (e.currentTarget.open)
                    run(async () => settings(await call(base + '/settings')));
                }}
              >
                <summary>Settings & activity</summary>
                <p>
                  Workspace {w} · API {location.origin}/api/v1
                </p>
                {data?.events.map((e, i) => (
                  <p key={i} className="text-xs break-all">
                    {e.at} · {e.email || e.actor} · {e.action} {e.target}
                  </p>
                ))}
              </details>
            </>
          )}
        </>
      )}
    </>
  );
}
createRoot(document.getElementById('root')).render(<Dashboard />);
