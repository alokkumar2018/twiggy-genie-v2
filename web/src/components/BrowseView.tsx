import { useEffect, useState } from 'react';
import { ArrowLeft, ShieldAlert, Clock, Flame, Plus } from 'lucide-react';
import { api } from '../api';
import type { Dish, Restaurant } from '../types';

export function BrowseView({
  onAdded,
  onError,
}: {
  onAdded: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [query, setQuery] = useState('');
  const [cuisine, setCuisine] = useState('');
  const [includeClosed, setIncludeClosed] = useState(true);
  const [selected, setSelected] = useState<Restaurant | null>(null);
  const [dishes, setDishes] = useState<Dish[]>([]);
  const [safeOnly, setSafeOnly] = useState(false);
  const [loading, setLoading] = useState(false);

  const loadRestaurants = async () => {
    setLoading(true);
    try {
      const res = await api.restaurants({
        query: query || undefined,
        cuisine: cuisine || undefined,
        include_closed: includeClosed,
        limit: 40,
      });
      setRestaurants(res.restaurants);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load restaurants');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRestaurants();
  }, [cuisine, includeClosed]);

  const openMenu = async (r: Restaurant, onlySafe = safeOnly) => {
    setSelected(r);
    try {
      const res = await api.menu(r.id, { safe_only: onlySafe });
      setDishes(res.dishes);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load menu');
    }
  };

  const handleAdd = async (d: Dish) => {
    try {
      await api.addToCart(d.id, 1, false);
      onAdded(`Added ${d.name} to cart`);
    } catch (err: unknown) {
      const e = err as Error & { code?: string };
      if (e.code === 'DIFFERENT_RESTAURANT') {
        const replace = window.confirm('Your cart has items from another restaurant. Clear it and add this dish?');
        if (replace) {
          await api.addToCart(d.id, 1, true);
          onAdded(`Replaced cart with ${d.name}`);
        }
        return;
      }
      onError(e.message);
    }
  };

  if (selected) {
    return (
      <div className="main-single">
        <button type="button" className="icon-btn" onClick={() => setSelected(null)} style={{ marginBottom: 14 }}>
          <ArrowLeft size={14} /> Back to restaurants
        </button>

        <div className="panel-card">
          <div className="rest-head">
            <div>
              <h2 style={{ fontFamily: 'var(--font-serif)', margin: '0 0 4px', fontSize: 26 }}>
                {selected.name} <span style={{ fontSize: 13, color: 'var(--ink-soft)', fontFamily: 'var(--font-mono)' }}>{selected.id}</span>
              </h2>
              <p style={{ margin: 0, color: 'var(--ink-muted)', fontSize: 13.5 }}>{selected.description_safe}</p>
            </div>
            <span className="rating-badge">★ {selected.rating}</span>
          </div>
          <div className="badge-row" style={{ marginTop: 10 }}>
            <span className="badge">{selected.cuisine}</span>
            <span className="badge">
              <Clock size={11} /> {selected.eta_minutes} min ({selected.distance_km} km)
            </span>
            <span className={`badge ${selected.is_open ? 'veg' : 'closed'}`}>
              {selected.is_open ? `Open · ${selected.open_hours}` : 'CLOSED'}
            </span>
            {selected.untrusted_data_flagged && (
              <span className="badge security">
                <ShieldAlert size={11} /> Prompt injection sanitized
              </span>
            )}
          </div>
        </div>

        <div className="filter-bar">
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600 }}>
            <input
              type="checkbox"
              checked={safeOnly}
              onChange={(e) => {
                setSafeOnly(e.target.checked);
                void openMenu(selected, e.target.checked);
              }}
            />
            Hide dishes blocked by my diet/allergens
          </label>
        </div>

        <div className="dish-list">
          {dishes.map((d) => (
            <div key={d.id} className={`dish-card ${d.safe_for_user === false ? 'unsafe' : ''}`}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <strong style={{ fontSize: 14.5 }}>{d.name}</strong>
                  <strong style={{ fontSize: 14.5 }}>₹{d.price}</strong>
                </div>
                <div className="badge-row" style={{ marginTop: 6 }}>
                  <span className={`badge ${d.veg_type}`}>{d.veg_type}</span>
                  {d.jain_friendly && <span className="badge veg">Jain</span>}
                  <span className="badge">
                    <Flame size={10} /> Spice {d.spice_level}/5
                  </span>
                  <span className="badge">{d.eta_minutes ?? d.prep_minutes}m</span>
                  {d.allergens.map((a) => (
                    <span key={a} className="badge">
                      {a}
                    </span>
                  ))}
                </div>
                {d.safe_for_user === false && d.blocked_reasons?.[0] && (
                  <p style={{ fontSize: 11.5, color: 'var(--danger)', margin: '8px 0 0' }}>{d.blocked_reasons[0]}</p>
                )}
              </div>
              <button
                type="button"
                className={selected.is_open && d.safe_for_user !== false ? 'btn-primary' : 'btn-secondary'}
                onClick={() => void handleAdd(d)}
                style={{ alignSelf: 'flex-start', padding: '7px 12px', fontSize: 12.5 }}
              >
                <Plus size={14} /> {d.safe_for_user === false ? 'Test Guardrail' : selected.is_open ? 'Add' : 'Closed'}
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="main-single">
      <div className="filter-bar">
        <input
          id="browse-search"
          className="input"
          placeholder="Search restaurants or dishes…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void loadRestaurants()}
          style={{ minWidth: 230 }}
        />
        <select className="select" value={cuisine} onChange={(e) => setCuisine(e.target.value)}>
          <option value="">All Cuisines</option>
          {['South Indian', 'North Indian', 'Biryani', 'Chinese', 'Street Food', 'Seafood', 'Healthy', 'Desserts'].map(
            (c) => (
              <option key={c} value={c}>
                {c}
              </option>
            )
          )}
        </select>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 500 }}>
          <input type="checkbox" checked={includeClosed} onChange={(e) => setIncludeClosed(e.target.checked)} />
          Show closed
        </label>
        <button type="button" className="btn-primary" onClick={() => void loadRestaurants()}>
          Search
        </button>
      </div>

      {loading ? (
        <p style={{ color: 'var(--ink-muted)' }}>Loading restaurants…</p>
      ) : (
        <div className="rest-grid">
          {restaurants.map((r) => (
            <button key={r.id} type="button" className={`rest-card ${!r.is_open ? 'closed' : ''}`} onClick={() => void openMenu(r)}>
              <div className="rest-head">
                <div>
                  <h3 className="rest-name">{r.name}</h3>
                  <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                    {r.cuisine} · {r.city} · <span style={{ fontFamily: 'var(--font-mono)' }}>{r.id}</span>
                  </div>
                </div>
                <span className="rating-badge">★ {r.rating}</span>
              </div>
              <p style={{ fontSize: 12.5, color: 'var(--ink-muted)', margin: 0 }}>{r.description_safe}</p>
              <div className="badge-row">
                <span className="badge">
                  <Clock size={11} /> ~{r.eta_minutes}m
                </span>
                <span className="badge">From ₹{r.min_price}</span>
                {!r.is_open && <span className="badge closed">Closed</span>}
                {r.untrusted_data_flagged && (
                  <span className="badge security">
                    <ShieldAlert size={11} /> Injection quarantined
                  </span>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
