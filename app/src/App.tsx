import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { computeExpiresAt, formatRemaining, parseWechatGroupUrl } from '../../shared/rules';
import { api, ApiError, type Group, type Link, type Overview, type Settings, type Token } from './api';
import { decodeQrFile } from './decode';
import { setLang, useI18n, type Dict } from './i18n';

type Page = 'links' | 'tokens' | 'settings';

function usePage(): [Page, (p: Page) => void] {
  const read = (): Page => {
    const h = location.hash.replace(/^#\/?/, '');
    return h === 'tokens' || h === 'settings' ? h : 'links';
  };
  const [page, setPage] = useState<Page>(read);
  useEffect(() => {
    const f = () => setPage(read());
    addEventListener('hashchange', f);
    return () => removeEventListener('hashchange', f);
  }, []);
  return [page, (p) => (location.hash = p === 'links' ? '/' : `/${p}`)];
}

// --- small UI primitives --------------------------------------------------------

let toastTimer: number | undefined;
function useToast() {
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const show = useCallback((text: string, bad = false) => {
    setMsg({ text, bad });
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => setMsg(null), 3200);
  }, []);
  const node = msg ? <div className={`toast ${msg.bad ? 'bad' : ''}`}>{msg.text}</div> : null;
  return { show, node };
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle" />
        <h3>{title}</h3>
        {children}
      </div>
    </div>
  );
}

function fmtTime(ms: number, lang: 'zh' | 'en') {
  return new Date(ms).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function errText(t: Dict, e: unknown): string {
  return e instanceof ApiError ? `${t.error}: ${e.code}` : t.error;
}

// --- auth -----------------------------------------------------------------------

function AuthScreen({ mode, tokenConfigured, onDone }: { mode: 'setup' | 'login'; tokenConfigured: boolean; onDone: () => void }) {
  const { t } = useI18n();
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await api(mode === 'setup' ? '/setup' : '/login', { method: 'POST', json: mode === 'setup' ? { token, password } : { password } });
      onDone();
    } catch (e) {
      setErr(errText(t, e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="auth">
      <div className="brand big">
        <Logo /> qrlive
      </div>
      <p className="muted">{t.appTagline}</p>
      <form className="card" onSubmit={submit}>
        <h2>{mode === 'setup' ? t.setupTitle : t.loginTitle}</h2>
        {mode === 'setup' && !tokenConfigured ? (
          <p className="warn">{t.setupTokenMissing}</p>
        ) : (
          <>
            {mode === 'setup' && <p className="muted small">{t.setupHint}</p>}
            {mode === 'setup' && (
              <label>
                {t.setupToken}
                <input value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" required />
              </label>
            )}
            <label>
              {t.password}
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={mode === 'setup' ? 8 : 1} placeholder={mode === 'setup' ? t.passwordHint : ''} autoComplete={mode === 'setup' ? 'new-password' : 'current-password'} required />
            </label>
            {err && <p className="err">{err}</p>}
            <button className="primary" disabled={busy}>
              {mode === 'setup' ? t.savePassword : t.login}
            </button>
          </>
        )}
      </form>
      <LangToggle />
    </div>
  );
}

function Logo() {
  return <img src="/favicon.svg" width={26} height={26} alt="" />;
}

function LangToggle() {
  const { t, lang } = useI18n();
  return (
    <button className="ghost small" onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}>
      {t.language}
    </button>
  );
}

// --- links page --------------------------------------------------------------------

function StatusChip({ g }: { g: Group }) {
  const { t } = useI18n();
  return <span className={`chip s-${g.display_status}`}>{t[`status_${g.display_status}`]}</span>;
}

function GroupRow({ link, g, idx, now, serving, onChanged, toast }: { link: Link; g: Group; idx: number; now: number; serving: boolean; onChanged: () => void; toast: (s: string, bad?: boolean) => void }) {
  const { t, lang } = useI18n();
  const [menu, setMenu] = useState(false);
  const [upload, setUpload] = useState<{ file: File; url: string; preview: string } | null>(null);
  const [decoding, setDecoding] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const patch = async (body: object) => {
    setMenu(false);
    try {
      await api(`/groups/${g.id}`, { method: 'PATCH', json: body });
      onChanged();
    } catch (e) {
      toast(errText(t, e), true);
    }
  };
  const move = async (dir: -1 | 1) => {
    setMenu(false);
    const ids = link.groups.map((x) => x.id);
    const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j], ids[idx]];
    await api(`/links/${link.id}/order`, { method: 'POST', json: { group_ids: ids } });
    onChanged();
  };
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setDecoding(true);
    try {
      const text = await decodeQrFile(file);
      if (!text) return toast(t.notQr, true);
      const url = parseWechatGroupUrl(text);
      if (!url) return toast(`${t.notWechatGroup} ${text.slice(0, 60)}`, true);
      setUpload({ file, url, preview: URL.createObjectURL(file) });
    } catch {
      toast(t.notQr, true);
    } finally {
      setDecoding(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };
  const doUpload = async () => {
    if (!upload) return;
    const fd = new FormData();
    fd.set('file', upload.file);
    fd.set('url', upload.url);
    try {
      await api(`/groups/${g.id}/qr`, { method: 'POST', body: fd });
      toast(t.uploaded);
      URL.revokeObjectURL(upload.preview);
      setUpload(null);
      onChanged();
    } catch (e) {
      toast(errText(t, e), true);
    }
  };

  const left = g.expires_at != null ? g.expires_at - now : null;
  const urgent = g.status === 'active' && left != null && left < 24 * 3600 * 1000;

  return (
    <li className={`group ${serving ? 'serving' : ''}`}>
      <div className="group-main">
        <span className="pos">{idx + 1}</span>
        <div className="group-info">
          <div className="group-title">
            <strong>{g.name}</strong>
            <StatusChip g={g} />
            {serving && <span className="chip s-serving">● {t.serving}</span>}
          </div>
          <div className="group-meta">
            {left != null && <span className={urgent ? 'urgent' : ''}>{left > 0 ? `${t.remaining} ${formatRemaining(left, lang)}` : `${t.expiredAgo} · ${fmtTime(g.expires_at!, lang)}`}</span>}
            <span>
              {t.views} · {t.today} {g.stats.today} · {t.week} {g.stats.week} · {t.total} {g.stats.total}
            </span>
          </div>
        </div>
      </div>
      <div className="group-actions">
        <button className="primary small" onClick={() => fileRef.current?.click()} disabled={decoding}>
          {decoding ? t.decoding : t.upload}
        </button>
        {g.status === 'active' ? (
          <button className="small" onClick={() => patch({ status: 'full' })}>
            {t.markFull}
          </button>
        ) : (
          <button className="small" onClick={() => patch({ status: 'active' })}>
            {t.markActive}
          </button>
        )}
        <button className="small ghost" onClick={() => setMenu(true)} aria-label={t.more}>
          ⋯
        </button>
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => onFile(e.target.files?.[0])} />
      </div>
      {menu && (
        <Sheet title={g.name} onClose={() => setMenu(false)}>
          <div className="menu">
            {g.status !== 'disabled' && <button onClick={() => patch({ status: 'disabled' })}>{t.disable}</button>}
            {g.status !== 'active' && <button onClick={() => patch({ status: 'active' })}>{t.markActive}</button>}
            {idx > 0 && <button onClick={() => move(-1)}>↑ {t.moveUp}</button>}
            {idx < link.groups.length - 1 && <button onClick={() => move(1)}>↓ {t.moveDown}</button>}
            <button
              onClick={() => {
                const name = prompt(t.groupName, g.name);
                if (name?.trim()) patch({ name: name.trim() });
                else setMenu(false);
              }}
            >
              {t.rename}
            </button>
            {g.qr_image_id && (
              <a className="btn" href={`/admin/api/images/${g.qr_image_id}`} target="_blank" rel="noreferrer">
                {t.viewOriginal}
              </a>
            )}
            {g.url && <code className="small break">{g.url}</code>}
            <button
              className="danger"
              onClick={async () => {
                if (!confirm(t.confirmDelete)) return;
                setMenu(false);
                await api(`/groups/${g.id}`, { method: 'DELETE' });
                onChanged();
              }}
            >
              {t.delete}
            </button>
          </div>
        </Sheet>
      )}
      {upload && (
        <Sheet
          title={t.upload}
          onClose={() => {
            URL.revokeObjectURL(upload.preview);
            setUpload(null);
          }}
        >
          <img className="upload-preview" src={upload.preview} alt="" />
          <dl className="kv">
            <dt>{t.groupName}</dt>
            <dd>{g.name}</dd>
            <dt>{t.decodedLink}</dt>
            <dd>
              <code className="break">{upload.url}</code>
            </dd>
            <dt>{t.expiresAt}</dt>
            <dd>{fmtTime(computeExpiresAt(Date.now()), lang)}</dd>
          </dl>
          <button className="primary block" onClick={doUpload}>
            {t.confirmUpload}
          </button>
        </Sheet>
      )}
    </li>
  );
}

function LinkCard({ link, now, onChanged, toast }: { link: Link; now: number; onChanged: () => void; toast: (s: string, bad?: boolean) => void }) {
  const { t } = useI18n();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const current = link.groups.find((g) => g.id === link.current_group_id);
  const addGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api(`/links/${link.id}/groups`, { method: 'POST', json: { name } });
      setName('');
      setAdding(false);
      onChanged();
    } catch (err) {
      toast(errText(t, err), true);
    }
  };
  return (
    <section className="card link">
      <header className="link-head">
        <div>
          <h2>{link.name}</h2>
          <code className="muted small">/{link.slug}</code>
        </div>
        <button className="ghost small" onClick={() => setEditing(true)}>
          {t.edit}
        </button>
      </header>
      <div className={`now-serving ${current ? '' : 'none'}`}>
        {current ? (
          <>
            <span className="dot" /> {t.serving}：<strong>{current.name}</strong>
          </>
        ) : (
          <>⚠ {t.noneServing}</>
        )}
      </div>
      <div className="stats">
        {(
          [
            [link.stats.today, t.viewsToday],
            [link.stats.week, t.viewsWeek],
            [link.stats.total, t.viewsTotal],
            [link.stats.fetches_today, t.fetchesToday],
          ] as const
        ).map(([n, label]) => (
          <div key={label}>
            <b>{n}</b>
            <span>{label}</span>
          </div>
        ))}
      </div>
      {link.groups.length === 0 ? (
        <p className="muted">{t.noGroups}</p>
      ) : (
        <ul className="groups">
          {link.groups.map((g, i) => (
            <GroupRow key={g.id} link={link} g={g} idx={i} now={now} serving={g.id === link.current_group_id} onChanged={onChanged} toast={toast} />
          ))}
        </ul>
      )}
      {adding ? (
        <form className="inline-form" onSubmit={addGroup}>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t.groupName} required />
          <button className="primary small">{t.create}</button>
          <button type="button" className="ghost small" onClick={() => setAdding(false)}>
            {t.cancel}
          </button>
        </form>
      ) : (
        <button className="dashed block" onClick={() => setAdding(true)}>
          + {t.addGroup}
        </button>
      )}
      {editing && <LinkForm link={link} onClose={() => setEditing(false)} onSaved={onChanged} toast={toast} />}
    </section>
  );
}

function LinkForm({ link, onClose, onSaved, toast }: { link?: Link; onClose: () => void; onSaved: () => void; toast: (s: string, bad?: boolean) => void }) {
  const { t } = useI18n();
  const [slug, setSlug] = useState(link?.slug ?? '');
  const [name, setName] = useState(link?.name ?? '');
  const origin = location.origin;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api(link ? `/links/${link.id}` : '/links', { method: link ? 'PATCH' : 'POST', json: { slug, name } });
      onClose();
      onSaved();
    } catch (err) {
      toast(errText(t, err), true);
    }
  };
  return (
    <Sheet title={link ? link.name : t.newLink} onClose={onClose}>
      <form onSubmit={submit}>
        <label>
          {t.name}
          <input value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <label>
          {t.slug}
          <input value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} pattern="[a-z0-9][a-z0-9-]{0,31}" placeholder={t.slugHint} required />
        </label>
        {link && (
          <div className="urls">
            <p className="muted small">{t.publicUrls}</p>
            <code className="break small">GET {origin}/api/v1/links/{link.slug}/current</code>
            <code className="break small">POST {origin}/api/v1/links/{link.slug}/view</code>
            <code className="break small">{origin}/g/{link.slug}.png</code>
            <code className="break small">{origin}/g/{link.slug}</code>
          </div>
        )}
        <button className="primary block">{link ? t.save : t.create}</button>
        {link && (
          <button
            type="button"
            className="danger block"
            onClick={async () => {
              if (!confirm(t.confirmDelete)) return;
              await api(`/links/${link.id}`, { method: 'DELETE' });
              onClose();
              onSaved();
            }}
          >
            {t.delete}
          </button>
        )}
      </form>
    </Sheet>
  );
}

function LinksPage({ toast }: { toast: (s: string, bad?: boolean) => void }) {
  const { t } = useI18n();
  const [data, setData] = useState<Overview | null>(null);
  const [creating, setCreating] = useState(false);
  const load = useCallback(() => {
    api<Overview>('/overview').then(setData, (e) => toast(errText(t, e), true));
  }, [t, toast]);
  useEffect(load, [load]);
  if (!data) return <div className="loading" />;
  return (
    <>
      {data.links.length === 0 && <p className="empty-hint">{t.noLinks}</p>}
      {data.links.map((l) => (
        <LinkCard key={l.id} link={l} now={data.now} onChanged={load} toast={toast} />
      ))}
      <button className="dashed block big" onClick={() => setCreating(true)}>
        + {t.newLink}
      </button>
      {creating && <LinkForm onClose={() => setCreating(false)} onSaved={load} toast={toast} />}
    </>
  );
}

// --- tokens page -------------------------------------------------------------------

function TokensPage({ toast }: { toast: (s: string, bad?: boolean) => void }) {
  const { t, lang } = useI18n();
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'read' | 'write'>('read');
  const [created, setCreated] = useState<string | null>(null);
  const load = useCallback(() => {
    api<Token[]>('/tokens').then(setTokens, (e) => toast(errText(t, e), true));
  }, [t, toast]);
  useEffect(load, [load]);
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await api<{ token: string }>('/tokens', { method: 'POST', json: { name, scope } });
    setCreated(r.token);
    setName('');
    load();
  };
  return (
    <>
      <section className="card">
        <p className="muted small">{t.tokensHelp}</p>
        <p className="muted small">
          {t.mcpHelp} <code className="break">{location.origin}/mcp</code>
        </p>
        <form onSubmit={create}>
          <label>
            {t.tokenName}
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="ai-sentry" required />
          </label>
          <div className="seg">
            <button type="button" className={scope === 'read' ? 'on' : ''} onClick={() => setScope('read')}>
              {t.scopeRead}
            </button>
            <button type="button" className={scope === 'write' ? 'on' : ''} onClick={() => setScope('write')}>
              {t.scopeWrite}
            </button>
          </div>
          <button className="primary block">{t.createToken}</button>
        </form>
        {created && (
          <div className="created">
            <p className="small">{t.tokenCreated}</p>
            <code className="break">{created}</code>
            <button
              className="small"
              onClick={() => {
                navigator.clipboard.writeText(created);
                toast(t.copied);
              }}
            >
              {t.copy}
            </button>
          </div>
        )}
      </section>
      <section className="card">
        {tokens?.length === 0 && <p className="muted">{t.noTokens}</p>}
        <ul className="tokens">
          {tokens?.map((tk) => (
            <li key={tk.id}>
              <div>
                <strong>{tk.name}</strong> <span className={`chip ${tk.scope === 'write' ? 's-full' : 's-active'}`}>{tk.scope === 'write' ? t.scopeWrite : t.scopeRead}</span>
                <div className="muted small">
                  <code>{tk.prefix}…</code> · {t.lastUsed}: {tk.last_used_at ? fmtTime(tk.last_used_at, lang) : t.never}
                </div>
              </div>
              <button
                className="small danger"
                onClick={async () => {
                  if (!confirm(t.confirmDelete)) return;
                  await api(`/tokens/${tk.id}`, { method: 'DELETE' });
                  load();
                }}
              >
                {t.revoke}
              </button>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

// --- settings page -----------------------------------------------------------------

function SettingsPage({ toast }: { toast: (s: string, bad?: boolean) => void }) {
  const { t } = useI18n();
  const [s, setS] = useState<Settings | null>(null);
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const load = useCallback(() => {
    api<Settings>('/settings').then(setS, (e) => toast(errText(t, e), true));
  }, [t, toast]);
  useEffect(load, [load]);
  if (!s) return <div className="loading" />;
  const label = { bark: 'Bark', telegram: 'Telegram', email: 'Email' } as const;
  return (
    <>
      <section className="card">
        <h2>{t.channels}</h2>
        <p className="muted small">{t.schedule.replace('{hour}', String(s.reminder_hour)).replace('{tz}', s.timezone)}</p>
        <ul className="channels">
          {s.channels.map((c) => (
            <li key={c.channel}>
              <div>
                <strong>{label[c.channel]}</strong>
                <div className={`small ${c.configured ? 'ok' : 'muted'}`}>{c.configured ? t.configured : t.notConfigured}</div>
              </div>
              <div className="row">
                <button
                  className="small ghost"
                  disabled={!c.configured || !c.enabled}
                  onClick={async () => {
                    const r = await api<{ results: { ok: boolean; error?: string }[] }>('/notify/test', { method: 'POST', json: { channel: c.channel } });
                    const res = r.results[0];
                    toast(res?.ok ? t.done : `${t.error}: ${res?.error ?? ''}`, !res?.ok);
                  }}
                >
                  {t.test}
                </button>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={c.enabled && c.configured}
                    disabled={!c.configured}
                    onChange={async (e) => {
                      await api(`/settings/channels/${c.channel}`, { method: 'POST', json: { enabled: e.target.checked } });
                      load();
                    }}
                  />
                  <span />
                </label>
              </div>
            </li>
          ))}
        </ul>
        <button
          className="block"
          onClick={async () => {
            const r = await api<{ sent: boolean }>('/notify/digest', { method: 'POST', json: {} });
            toast(r.sent ? t.digestSent : t.digestEmpty);
          }}
        >
          {t.sendDigestNow}
        </button>
      </section>
      <section className="card">
        <h2>{t.changePassword}</h2>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api('/password', { method: 'POST', json: { current: cur, next } });
              setCur('');
              setNext('');
              toast(t.done);
            } catch (err) {
              toast(errText(t, err), true);
            }
          }}
        >
          <label>
            {t.currentPassword}
            <input type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" required />
          </label>
          <label>
            {t.newPassword}
            <input type="password" value={next} onChange={(e) => setNext(e.target.value)} minLength={8} autoComplete="new-password" required />
          </label>
          <button className="block">{t.save}</button>
        </form>
      </section>
    </>
  );
}

// --- shell -------------------------------------------------------------------------

export default function App() {
  const { t } = useI18n();
  const [status, setStatus] = useState<{ setup: boolean; authed: boolean; setup_token_configured: boolean } | null>(null);
  const [page, go] = usePage();
  const { show, node } = useToast();
  const refresh = useCallback(() => {
    api<{ setup: boolean; authed: boolean; setup_token_configured: boolean }>('/status').then(setStatus);
  }, []);
  useEffect(refresh, [refresh]);
  if (!status) return <div className="loading" />;
  if (!status.setup) return <AuthScreen mode="setup" tokenConfigured={status.setup_token_configured} onDone={refresh} />;
  if (!status.authed) return <AuthScreen mode="login" tokenConfigured onDone={refresh} />;
  return (
    <div className="shell">
      <header className="top">
        <div className="brand">
          <Logo /> qrlive
        </div>
        <div className="row">
          <LangToggle />
          <button
            className="ghost small"
            onClick={async () => {
              await api('/logout', { method: 'POST', json: {} });
              refresh();
            }}
          >
            {t.logout}
          </button>
        </div>
      </header>
      <nav className="tabs">
        {(['links', 'tokens', 'settings'] as Page[]).map((p) => (
          <button key={p} className={page === p ? 'on' : ''} onClick={() => go(p)}>
            {t[p]}
          </button>
        ))}
      </nav>
      <main>
        {page === 'links' && <LinksPage toast={show} />}
        {page === 'tokens' && <TokensPage toast={show} />}
        {page === 'settings' && <SettingsPage toast={show} />}
      </main>
      {node}
    </div>
  );
}
