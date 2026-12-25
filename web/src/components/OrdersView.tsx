import { FastForward, XCircle } from 'lucide-react';
import { api } from '../api';
import type { Order, OrderStatus } from '../types';

const FLOW: OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

export function OrdersView({
  orders,
  onUpdated,
  onError,
}: {
  orders: Order[];
  onUpdated: (order: Order) => void;
  onError: (msg: string) => void;
}) {
  const handleAdvance = async (id: string) => {
    try {
      const res = await api.advanceOrder(id);
      if (res.order) onUpdated(res.order);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to advance');
    }
  };

  const handleCancel = async (id: string) => {
    try {
      const res = await api.cancelOrder(id);
      onUpdated(res.order);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to cancel');
    }
  };

  return (
    <div className="main-single" style={{ maxWidth: 860 }}>
      <h2 style={{ fontFamily: 'var(--font-serif)', margin: '0 0 14px', fontSize: 24 }}>Your Orders</h2>
      {orders.length === 0 ? (
        <div className="panel-card">
          <p style={{ margin: 0, color: 'var(--ink-muted)' }}>No orders yet. Ask Genie to find something delicious!</p>
        </div>
      ) : (
        orders.map((o) => {
          const curIdx = FLOW.indexOf(o.status);
          return (
            <div key={o.id} className="order-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                <div>
                  <strong style={{ fontSize: 16 }}>{o.restaurant_name}</strong>{' '}
                  <span className="cfm-pill">{o.id}</span>
                  <div style={{ fontSize: 12.5, color: 'var(--ink-muted)', marginTop: 3 }}>
                    {o.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')} · <strong>₹{o.total}</strong>
                  </div>
                </div>
                <span className={`badge ${o.status === 'CANCELLED' ? 'closed' : 'veg'}`}>{o.status}</span>
              </div>

              {o.status !== 'CANCELLED' && (
                <div className="stepper">
                  {FLOW.map((step, idx) => (
                    <div
                      key={step}
                      className={`step-item ${idx < curIdx ? 'done' : idx === curIdx ? 'current' : ''}`}
                    >
                      <div className="step-bar" />
                      <span>{step.replace(/_/g, ' ')}</span>
                    </div>
                  ))}
                </div>
              )}

              <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginBottom: 10 }}>
                Delivering to: {o.delivery_address} · ETA ~{o.eta_minutes} min
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {o.status !== 'DELIVERED' && o.status !== 'CANCELLED' && (
                  <button type="button" className="btn-secondary" onClick={() => void handleAdvance(o.id)}>
                    <FastForward size={14} /> Advance Status (Sim)
                  </button>
                )}
                {o.can_cancel && (
                  <button type="button" className="btn-danger" onClick={() => void handleCancel(o.id)}>
                    <XCircle size={14} /> Cancel Order
                  </button>
                )}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
