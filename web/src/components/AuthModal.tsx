import React, { useState } from 'react';
import { api, setStoredToken } from '../api';
import type { Diet, User } from '../types';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const ALLERGENS = ['peanut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'tree_nut'];

export function AuthModal({
  mode,
  initialUser,
  onSuccess,
  onClose,
}: {
  mode: 'auth' | 'profile';
  initialUser?: User | null;
  onSuccess: (user: User) => void;
  onClose?: () => void;
}) {
  const [tab, setTab] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState(initialUser?.name ?? '');
  const [city, setCity] = useState(initialUser?.city ?? 'Bengaluru');
  const [address, setAddress] = useState(initialUser?.address ?? 'Indiranagar 100ft Rd, Bengaluru 560038');
  const [diet, setDiet] = useState<Diet>(initialUser?.diet ?? 'veg');
  const [allergens, setAllergens] = useState<string[]>(initialUser?.allergens ?? []);
  const [budget, setBudget] = useState(initialUser?.budget ?? 450);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (mode === 'profile') {
        const res = await api.updateProfile({ name, city, address, diet, allergens, budget: Number(budget) });
        onSuccess(res.user);
      } else if (tab === 'login') {
        const res = await api.login(email, password);
        setStoredToken(res.token);
        onSuccess(res.user);
      } else {
        const res = await api.signup({ email, password, name, city, address, diet, allergens, budget: Number(budget) });
        setStoredToken(res.token);
        onSuccess(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const handleDemoLogin = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await api.login('demo@twiggy.in', 'twiggy123');
      setStoredToken(res.token);
      onSuccess(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo login failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <h2>{mode === 'profile' ? 'Safety & Delivery Profile' : 'Welcome to Twiggy Genie'}</h2>
          {mode === 'profile' && onClose && (
            <button type="button" className="icon-btn" onClick={onClose}>
              Close
            </button>
          )}
        </div>
        <p style={{ margin: '2px 0 12px', color: 'var(--ink-muted)', fontSize: 13 }}>
          {mode === 'profile'
            ? 'Your diet and allergens are enforced in code on every MCP tool call.'
            : 'Sign in to order across 6 Indian cities with code-enforced allergen and diet guardrails.'}
        </p>

        {mode === 'auth' && (
          <div className="nav-tabs" style={{ width: 'fit-content', marginBottom: 10 }}>
            <button type="button" className={`nav-tab ${tab === 'login' ? 'active' : ''}`} onClick={() => setTab('login')}>
              Log in
            </button>
            <button type="button" className={`nav-tab ${tab === 'signup' ? 'active' : ''}`} onClick={() => setTab('signup')}>
              Sign up
            </button>
          </div>
        )}

        {error && <div className="error-banner">{error}</div>}

        <form className="form-grid" onSubmit={handleSubmit}>
          {mode === 'auth' && (
            <>
              <div className="field">
                <label htmlFor="auth-email">Email</label>
                <input
                  id="auth-email"
                  className="input"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                />
              </div>
              <div className="field">
                <label htmlFor="auth-password">Password</label>
                <input
                  id="auth-password"
                  className="input"
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Min 6 characters"
                />
              </div>
            </>
          )}

          {(mode === 'profile' || tab === 'signup') && (
            <>
              <div className="field">
                <label htmlFor="prof-name">Name</label>
                <input
                  id="prof-name"
                  className="input"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Aarav Mehta"
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div className="field">
                  <label htmlFor="prof-city">City</label>
                  <select id="prof-city" className="select" value={city} onChange={(e) => setCity(e.target.value)}>
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="prof-diet">Diet</label>
                  <select id="prof-diet" className="select" value={diet} onChange={(e) => setDiet(e.target.value as Diet)}>
                    <option value="veg">Vegetarian</option>
                    <option value="jain">Jain</option>
                    <option value="eggetarian">Eggetarian</option>
                    <option value="nonveg">Non-Veg</option>
                  </select>
                </div>
              </div>
              <div className="field">
                <label htmlFor="prof-addr">Delivery Address</label>
                <input
                  id="prof-addr"
                  className="input"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Street, Locality, Pincode"
                />
              </div>
              <div className="field">
                <label htmlFor="prof-budget">Default Budget (₹)</label>
                <input
                  id="prof-budget"
                  className="input"
                  type="number"
                  min={50}
                  max={20000}
                  value={budget}
                  onChange={(e) => setBudget(Number(e.target.value))}
                />
              </div>
              <div className="field">
                <label>Strict Allergens (never added to cart)</label>
                <div className="allergen-pills">
                  {ALLERGENS.map((a) => (
                    <button
                      type="button"
                      key={a}
                      className={`allergen-pill ${allergens.includes(a) ? 'selected' : ''}`}
                      onClick={() => toggleAllergen(a)}
                    >
                      {a.replace('_', ' ')}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? 'Saving…' : mode === 'profile' ? 'Save Profile' : tab === 'login' ? 'Log in' : 'Create Account'}
          </button>

          {mode === 'auth' && (
            <button type="button" className="btn-secondary" disabled={busy} onClick={handleDemoLogin}>
              Try Demo Account (demo@twiggy.in · Veg, no peanuts)
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
