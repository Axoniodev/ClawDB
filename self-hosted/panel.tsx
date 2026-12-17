import { useState, useEffect } from 'react';
import { apiFetch } from './ui';

const blank = { key: '', content: '', source: '', kind: 'semantic', revision: 0 };
export function LifecyclePanel({ workspaceId, token, local }) {
  const { scope } = local;
  const [items, display] = useState([]);
  const [draft, edit] = useState(blank);
  const [available, options] = useState([]);
  const [notice, status] = useState('');
  const [waiting, pending] = useState(false);
  const [task, resume] = useState(null);
  const request = (path, body?) =>
    apiFetch('/workspaces/' + workspaceId + '/memory/' + path, {
      token,
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
    });
  const refresh = () => request('scopes').then(options);
  useEffect(() => {
    refresh().catch((e) => status(e.message));
  }, [workspaceId]);
  async function perform(work) {
    pending(true);
    status('');
    try {
      await work();
    } catch (e) {
      status(e.message);
    } finally {
      pending(false);
    }
  }
  const field = (name) => ({
    value: draft[name],
    onChange: (e) => edit({ ...draft, [name]: e.target.value }),
  });
  function save(e) {
    e.preventDefault();
    perform(async () => {
      const { now } = await apiFetch('/time', { token });
      const { key, kind, content, revision, source } = draft;
      const entry = await request('records', {
        scope,
        key,
        kind,
        content,
        expectedRevision: revision,
        validFrom: now,
        evidence: [{ source, observedAt: now }],
      });
      display([entry]);
      edit({ ...blank, key });
      status('Saved revision ' + entry.revision + '.');
      await refresh();
    });
  }
  function search(e) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const at = form.get('when');
    perform(async () => {
      const result = await request('retrieve', {
        scope,
        query: form.get('query'),
        asOf: at ? new Date(String(at)).toISOString() : undefined,
      });
      display(result.hits);
      if (!result.hits.length) status('No matching records.');
    });
  }
  return (
    <section>
      <fieldset disabled={waiting} className="space-y-4">
        <label>
          Memory scope{' '}
          <input
            list="namespaces"
            value={scope}
            maxLength={128}
            onChange={(e) => {
              local.change(e.target.value);
              display([]);
              edit(blank);
              status('');
              resume(null);
            }}
          />
        </label>
        <datalist id="namespaces">
          {available.map((s) => (
            <option key={s.scope} value={s.scope} />
          ))}
        </datalist>
        <form onSubmit={search}>
          <label>
            Search evidence <input name="query" required />
          </label>
          <label>
            At time <input name="when" type="datetime-local" />
          </label>
          <button>Search</button>
        </form>
        <details id="editor">
          <summary>Save a fact or observation</summary>
          <form onSubmit={save}>
            <label>
              Fact key <input required readOnly={!!draft.revision} {...field('key')} />
            </label>
            <label>
              Type{' '}
              <select {...field('kind')}>
                {['semantic', 'preference', 'episodic', 'spatial', 'procedural'].map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
            </label>
            <label className="w-full">
              What happened?
              <textarea className="block w-full mt-1" required {...field('content')} />
            </label>
            <label>
              Source <input required {...field('source')} />
            </label>
            <button>Save revision</button>
            <button
              type="button"
              onClick={() =>
                perform(async () =>
                  display(
                    await request('history?' + new URLSearchParams({ scope, key: draft.key })),
                  ),
                )
              }
            >
              View history
            </button>
            <button type="button" onClick={() => edit(blank)}>
              Reset
            </button>
          </form>
        </details>
        {notice && <p role="status">{notice}</p>}
        {items.map((item) => (
          <article key={item.id} className="border border-border p-4 rounded-lg space-y-3">
            <h2>
              {item.key} · revision {item.revision}
            </h2>
            <p className="whitespace-pre-wrap break-words">{item.content}</p>
            <p className="text-ink-2 text-sm">
              {item.validFrom} — {item.validTo || 'current'}
            </p>
            <details>
              <summary>Evidence</summary>
              <pre>
                {JSON.stringify({ evidence: item.evidence, sources: item.sourceIds }, null, 2)}
              </pre>
            </details>
            {!item.validTo && (
              <nav>
                <button
                  onClick={() => {
                    edit({ ...item, source: '' });
                    const editor = document.getElementById('editor') as HTMLDetailsElement;
                    editor.open = true;
                    editor.scrollIntoView();
                  }}
                >
                  Correct
                </button>
                <button
                  onClick={() => {
                    if (confirm('Remove all revisions of ' + item.key + '?'))
                      perform(async () => {
                        await local.remove(item.key);
                        display([]);
                        edit(blank);
                        await refresh();
                      });
                  }}
                >
                  Delete record
                </button>
              </nav>
            )}
          </article>
        ))}
        <details>
          <summary>Task and namespace details</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const id = new FormData(e.currentTarget).get('task');
              perform(async () =>
                resume(
                  await request(
                    'checkpoints/' +
                      encodeURIComponent(String(id)) +
                      '?' +
                      new URLSearchParams({ scope }),
                  ),
                ),
              );
            }}
          >
            <input placeholder="Task ID" name="task" required />
            <button>Resume</button>
            <button
              type="button"
              onClick={() =>
                perform(async () =>
                  resume(await request('metrics?' + new URLSearchParams({ scope }))),
                )
              }
            >
              Metrics
            </button>
          </form>
          {task && <pre>{JSON.stringify(task, null, 2)}</pre>}
        </details>
      </fieldset>
    </section>
  );
}
