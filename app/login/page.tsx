'use client';
import { useState, type FormEvent } from 'react';
import { api, ProfileFields, readForm } from '../profile-fields';

export default function Login() {
  const [isNew, setIsNew] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await api(isNew ? '/api/auth/signup' : '/api/auth/login', 'POST', readForm(e.currentTarget));
      location.href = '/';
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }

  return (
    <main className="sheet">
      <h1>{isNew ? 'Create your Twiggy account' : 'Log in to Twiggy Genie'}</h1>
      <p className="muted">{isNew ? 'Genie never adds a dish that breaks the diet or allergies you set here.' : 'Order food by chatting.'}</p>
      <form className="form" onSubmit={submit}>
        <label>Email <input name="email" type="email" autoComplete="email" required /></label>
        <label>Password <input name="password" type="password" minLength={8} autoComplete={isNew ? 'new-password' : 'current-password'} required /></label>
        {isNew && <ProfileFields />}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{isNew ? 'Create account' : 'Log in'}</button>
        <button type="button" className="quiet" onClick={() => { setIsNew(!isNew); setError(''); }}>
          {isNew ? 'I already have an account' : 'Create an account'}
        </button>
      </form>
    </main>
  );
}
