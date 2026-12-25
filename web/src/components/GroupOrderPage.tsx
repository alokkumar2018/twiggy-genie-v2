import { useEffect, useState } from 'react';
import { Plus, Users } from 'lucide-react';
import { api } from '../api';
import type { Cart, Diet, Dish } from '../types';

export function GroupOrderPage({ code }: { code: string }) {
  const [friendName, setFriendName] = useState('');
  const [group, setGroup] = useState<{
    code: string;
    title: string;
    host_name: string;
    host_diet: Diet;
    host_allergens: string[];
    city: string;
    cart: Cart;
  } | null>(null);
  const [dishes, setDishes] = useState<Dish[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = async () => {
    try {
      const [gRes, cRes] = await Promise.all([api.getGroup(code), api.getGroupCatalog(code)]);
      setGroup(gRes.group);
      setDishes(cRes.dishes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Group order not found');
    }
  };

  useEffect(() => {
    void load();
  }, [code]);

  const handleAdd = async (d: Dish) => {
    setError('');
    try {
      const res = await api.addGroupItem(code, friendName || 'Guest', d.id, 1);
      setGroup((prev) => (prev ? { ...prev, cart: res.cart } : prev));
      setNotice(`Added ${d.name} for ${friendName || 'Guest'}!`);
      setTimeout(() => setNotice(''), 2600);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add dish');
    }
  };

  return (
    <div className="main-single" style={{ maxWidth: 960 }}>
      <div className="panel-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Users size={22} color="var(--accent)" />
          <div>
            <h2 style={{ fontFamily: 'var(--font-serif)', margin: 0 }}>
              {group ? group.title : `Group Order ${code}`}
            </h2>
            {group && (
              <p style={{ margin: '2px 0 0', fontSize: 13, color: 'var(--ink-muted)' }}>
                Hosted by <strong>{group.host_name}</strong> · {group.city} · Host guardrails enforced ({group.host_diet}
                {group.host_allergens.length ? `, no ${group.host_allergens.join(', ')}` : ''})
              </p>
            )}
          </div>
        </div>
        <div className="filter-bar" style={{ marginTop: 14, marginBottom: 0 }}>
          <input
            className="input"
            placeholder="Your name (e.g. Priya)"
            value={friendName}
            onChange={(e) => setFriendName(e.target.value)}
          />
          <a href="/" className="btn-secondary" style={{ textDecoration: 'none' }}>
            Open Genie App
          </a>
        </div>
      </div>

      {error && <div className="error-banner" style={{ marginBottom: 14 }}>{error}</div>}
      {notice && <div className="event-card" style={{ marginBottom: 14 }}>{notice}</div>}

      {group && group.cart.items.length > 0 && (
        <div className="panel-card">
          <h3>Shared Cart · {group.cart.restaurant_name} (₹{group.cart.total})</h3>
          {group.cart.items.map((i) => (
            <div key={i.id} className="fee-row" style={{ padding: '4px 0' }}>
              <span>
                {i.quantity}× {i.dish_name} {i.added_by ? `· added by ${i.added_by}` : ''}
              </span>
              <strong>₹{i.line_total}</strong>
            </div>
          ))}
        </div>
      )}

      <div className="dish-list">
        {dishes.map((d) => (
          <div key={d.id} className="dish-card">
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <strong>{d.name}</strong>
                <strong>₹{d.price}</strong>
              </div>
              <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 3 }}>
                {d.restaurant_name} · spice {d.spice_level}/5
              </div>
            </div>
            <button type="button" className="btn-primary" style={{ alignSelf: 'flex-start' }} onClick={() => void handleAdd(d)}>
              <Plus size={14} /> Add for {friendName || 'me'}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
