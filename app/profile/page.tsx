'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { api, ProfileFields, readForm, type ProfileForm } from '../profile-fields';

export default function Profile() {
  const [profile, setProfile] = useState<ProfileForm | null>(null);
  const [message, setMessage] = useState('');
  const [token, setToken] = useState('');

  useEffect(() => { api('/api/profile').then(setProfile).catch((e) => setMessage(e.message)); }, []);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try { await api('/api/profile', 'PUT', readForm(e.currentTarget)); setMessage('Profile saved.'); }
    catch (err) { setMessage((err as Error).message); }
  }

  return (
    <main className="sheet">
      <p><a href="/">Back to chat</a></p>
      <h1>Your profile</h1>
      {profile && (
        <form className="form" onSubmit={save}>
          <ProfileFields value={profile} />
          <button className="primary">Save profile</button>
        </form>
      )}
      <p role="status">{message}</p>
      <h2>Use Twiggy in another assistant</h2>
      <p className="muted">Connect Cursor, Claude Desktop or MCP Inspector to the address below, with your token as the bearer token. Anyone with the token can order as you.</p>
      {profile && <p className="token">{location.origin}/mcp</p>}
      {token ? <p className="token">{token}</p> : <button className="quiet" onClick={() => api('/api/token').then((r) => setToken(r.token)).catch((e) => setMessage(e.message))}>Show my MCP token</button>}
    </main>
  );
}
