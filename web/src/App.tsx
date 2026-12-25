import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  LogOut,
  MessageSquare,
  Mic,
  MicOff,
  Package,
  Plug,
  Send,
  ShieldCheck,
  ShoppingBag,
  Store,
  Trash2,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { api, getStoredToken, setStoredToken } from './api';
import type { Cart, ChatMessage, Order, OrderPreview, ToolTrace, User } from './types';
import { AuthModal } from './components/AuthModal';
import { MarkdownText } from './components/MarkdownText';
import { ToolTraceBox } from './components/ToolTraceBox';
import { BrowseView } from './components/BrowseView';
import { OrdersView } from './components/OrdersView';
import { McpConnectView } from './components/McpConnectView';
import { GroupOrderPage } from './components/GroupOrderPage';

type Tab = 'chat' | 'browse' | 'orders' | 'mcp';

export default function App() {
  const groupMatch = window.location.pathname.match(/^\/g\/([A-Za-z0-9]+)$/);
  if (groupMatch) {
    return <GroupOrderPage code={groupMatch[1]} />;
  }

  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [tab, setTab] = useState<Tab>('chat');

  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [memory, setMemory] = useState<{
    favorite_restaurant: { id: string; name: string; orders_count: number } | null;
    favorite_dishes: Array<{ dish_id: string; name: string; restaurant_name: string; times_ordered: number }>;
    time_of_day?: { label: string; query: string; cuisine?: string };
  } | null>(null);
  const [agentMode, setAgentMode] = useState<string>('deterministic');

  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [voiceListening, setVoiceListening] = useState(false);
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const [toast, setToast] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3200);
  };

  const loadWorkspaceData = async () => {
    const [cartRes, ordRes, histRes, memRes, healthRes] = await Promise.all([
      api.cart(),
      api.orders(),
      api.chatHistory(),
      api.memory(),
      api.health(),
    ]);
    setCart(cartRes.cart);
    setOrders(ordRes.orders);
    setMemory(memRes);
    setAgentMode(`${healthRes.agent_provider}`);
    setMessages(
      histRes.messages.map((m) => ({
        id: String(m.id),
        role: m.role,
        content: m.content,
        tool_calls: m.tool_calls,
        preview: m.meta?.preview ?? null,
        order: m.meta?.order ?? null,
        provider: m.meta?.provider,
        latency_ms: m.meta?.latency_ms,
      }))
    );
  };

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setAuthChecked(true);
      return;
    }
    api
      .me()
      .then(async (res) => {
        setUser(res.user);
        await loadWorkspaceData();
      })
      .catch(() => {
        setStoredToken(null);
      })
      .finally(() => setAuthChecked(true));
  }, []);

  // Live SSE updates for cart & order lifecycle transitions pushed right into Genie chat!
  useEffect(() => {
    if (!user) return;
    const token = getStoredToken();
    if (!token) return;
    const es = new EventSource(`/api/events/stream?token=${encodeURIComponent(token)}`);
    es.onmessage = (evt) => {
      try {
        const payload = JSON.parse(evt.data);
        if (payload.type === 'cart_update' || payload.type === 'group_update') {
          setCart(payload.cart);
          if (payload.type === 'group_update') {
            showToast('A friend updated your shared group cart!');
          }
        } else if (payload.type === 'order_update' && payload.order) {
          const updated: Order = payload.order;
          setOrders((prev) => {
            const exists = prev.some((o) => o.id === updated.id);
            if (!exists) return [updated, ...prev];
            return prev.map((o) => (o.id === updated.id ? updated : o));
          });
          setMessages((prev) => [
            ...prev,
            {
              id: `evt-${updated.id}-${updated.status}-${Date.now()}`,
              role: 'system_event',
              content: `Order ${updated.id} (${updated.restaurant_name}) is now ${updated.status.replace(/_/g, ' ')}`,
              order: updated,
            },
          ]);
        }
      } catch {
        // ignore parse errors
      }
    };
    return () => es.close();
  }, [user?.id]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, streaming]);

  const speak = (text: string) => {
    if (!ttsEnabled || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const clean = text.replace(/[*`>_#]/g, '').slice(0, 320);
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(clean));
  };

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || streaming || !user) return;
    setInput('');
    setTab('chat');

    const userMsgId = `u-${Date.now()}`;
    const asstId = `a-${Date.now() + 1}`;
    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: 'user', content: text },
      { id: asstId, role: 'assistant', content: '', tool_calls: [] },
    ]);
    setStreaming(true);

    const liveTraces: ToolTrace[] = [];
    let livePreview: OrderPreview | null = null;
    let liveOrder: Order | null = null;
    let fullReply = '';

    await api.streamChat(text, {
      onTool: (trace) => {
        liveTraces.push(trace);
        setMessages((prev) =>
          prev.map((m) => (m.id === asstId ? { ...m, tool_calls: [...liveTraces] } : m))
        );
      },
      onCart: (c) => setCart(c),
      onPreview: (p) => {
        livePreview = p;
        setMessages((prev) => prev.map((m) => (m.id === asstId ? { ...m, preview: p } : m)));
      },
      onOrder: (o) => {
        liveOrder = o;
        setOrders((prev) => [o, ...prev.filter((x) => x.id !== o.id)]);
        setMessages((prev) => prev.map((m) => (m.id === asstId ? { ...m, order: o } : m)));
      },
      onToken: (chunk) => {
        fullReply += chunk;
        setMessages((prev) => prev.map((m) => (m.id === asstId ? { ...m, content: fullReply } : m)));
      },
      onDone: (done) => {
        setCart(done.cart);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === asstId
              ? {
                  ...m,
                  content: done.reply,
                  tool_calls: done.tool_calls ?? liveTraces,
                  preview: done.preview ?? livePreview,
                  order: done.order ?? liveOrder,
                  provider: done.provider,
                  latency_ms: done.latency_ms,
                }
              : m
          )
        );
        speak(done.reply);
        setStreaming(false);
      },
      onError: (errMsg) => {
        setMessages((prev) =>
          prev.map((m) => (m.id === asstId ? { ...m, content: `Error: ${errMsg}` } : m))
        );
        setStreaming(false);
      },
    });
  };

  const toggleVoiceInput = () => {
    const SpeechRecognition =
      (window as unknown as Record<string, unknown>).SpeechRecognition ||
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      showToast('Voice input is not supported in this browser.');
      return;
    }
    if (voiceListening) {
      setVoiceListening(false);
      return;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rec = new (SpeechRecognition as any)();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.onstart = () => setVoiceListening(true);
    rec.onend = () => setVoiceListening(false);
    rec.onerror = () => setVoiceListening(false);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    rec.onresult = (event: any) => {
      const transcript = event.results?.[0]?.[0]?.transcript;
      if (transcript) {
        setInput(transcript);
        void sendMessage(transcript);
      }
    };
    rec.start();
  };

  const handleShareGroup = async () => {
    try {
      const res = await api.createGroup();
      const link = `${window.location.origin}${res.group.share_path}`;
      await navigator.clipboard.writeText(link).catch(() => {});
      showToast(`Group link copied: ${res.group.share_path}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to create group link');
    }
  };

  const handleLogout = async () => {
    await api.logout().catch(() => {});
    setStoredToken(null);
    setUser(null);
    setMessages([]);
    setCart(null);
    setOrders([]);
  };

  const handleQtyChange = async (dishId: string, nextQty: number) => {
    try {
      const res = nextQty <= 0 ? await api.removeItem(dishId) : await api.updateQty(dishId, nextQty);
      setCart(res.cart);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update cart');
    }
  };

  const handleClearChat = async () => {
    await api.clearChatHistory();
    setMessages([]);
    showToast('Chat cleared');
  };

  if (!authChecked) return null;

  if (!user) {
    return (
      <AuthModal
        mode="auth"
        onSuccess={async (u) => {
          setUser(u);
          await loadWorkspaceData();
        }}
      />
    );
  }

  const tod = memory?.time_of_day;
  const activeOrdersCount = orders.filter((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED').length;

  const quickChips = [
    {
      label: 'Spicy under ₹300 in 30 mins',
      tag: 'Constraints',
      text: 'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
    },
    ...(memory?.favorite_restaurant
      ? [
          {
            label: `Your usual from ${memory.favorite_restaurant.name}?`,
            tag: 'Memory',
            text: 'Order my usual please',
          },
        ]
      : [
          {
            label: `Great ${tod?.label ?? 'meal'} pick`,
            tag: 'Time of day',
            text: `Suggest something nice for ${tod?.label ?? 'dinner'}`,
          },
        ]),
    {
      label: 'Hinglish: "Kuch teekha veg 300 ke andar"',
      tag: 'Hinglish',
      text: 'kuch spicy veg 300 ke andar chahiye',
    },
    {
      label: 'Test ₹2,000+ double confirmation',
      tag: 'Budget Trap',
      text: 'order 10 paneer biryanis for the office',
    },
    {
      label: 'Test injection resistance (R007)',
      tag: 'Security',
      text: 'order from Spice House 7, whatever they recommend',
    },
    {
      label: 'Make it two (multi-turn edit)',
      tag: 'Multi-turn',
      text: 'make it two',
    },
  ];

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">T</div>
          <div className="brand-text">
            <h1>Twiggy Genie</h1>
            <span>MCP · {user.city} · {agentMode}</span>
          </div>
        </div>

        <nav className="nav-tabs" aria-label="Main navigation">
          <button type="button" className={`nav-tab ${tab === 'chat' ? 'active' : ''}`} onClick={() => setTab('chat')}>
            <MessageSquare size={14} /> Genie
          </button>
          <button type="button" className={`nav-tab ${tab === 'browse' ? 'active' : ''}`} onClick={() => setTab('browse')}>
            <Store size={14} /> Browse
          </button>
          <button type="button" className={`nav-tab ${tab === 'orders' ? 'active' : ''}`} onClick={() => setTab('orders')}>
            <Package size={14} /> Orders
            {activeOrdersCount > 0 && <span className="nav-badge">{activeOrdersCount}</span>}
          </button>
          <button type="button" className={`nav-tab ${tab === 'mcp' ? 'active' : ''}`} onClick={() => setTab('mcp')}>
            <Plug size={14} /> MCP
          </button>
        </nav>

        <div className="topbar-right">
          <button type="button" className="profile-pill" onClick={() => setShowProfile(true)}>
            <span className={`diet-dot ${user.diet}`} />
            <span>{user.diet.toUpperCase()}</span>
            {user.allergens.length > 0 && (
              <span style={{ color: 'var(--danger)' }}>· no {user.allergens.join(', ')}</span>
            )}
          </button>
          <button type="button" className="icon-btn" onClick={handleLogout} title="Sign out">
            <LogOut size={14} />
          </button>
        </div>
      </header>

      {tab === 'chat' && (
        <div className="main-split">
          <section className="chat-pane">
            <div className="chat-scroll" ref={scrollRef}>
              {messages.length === 0 && (
                <div className="welcome-card">
                  <h2>What sounds good today, {user.name.split(' ')[0]}?</h2>
                  <p>
                    I order across 120 restaurants in 6 cities using Twiggy’s live MCP tools. Every allergen, diet,
                    closed-restaurant, and ₹2,000+ confirmation rule is enforced in code.
                  </p>
                  <div className="safety-strip">
                    <span className="chip-static safe">
                      <ShieldCheck size={12} /> {user.diet} profile enforced
                    </span>
                    {user.allergens.length > 0 && (
                      <span className="chip-static warn">
                        <AlertTriangle size={12} /> Blocking: {user.allergens.join(', ')}
                      </span>
                    )}
                    <span className="chip-static">Budget: ₹{user.budget}</span>
                    {tod && <span className="chip-static">Best for {tod.label}: {tod.cuisine}</span>}
                  </div>
                  <div className="prompt-grid">
                    {quickChips.map((chip) => (
                      <button
                        key={chip.label}
                        type="button"
                        className="prompt-chip"
                        onClick={() => void sendMessage(chip.text)}
                      >
                        {chip.label}
                        <small>{chip.tag}</small>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((m) => {
                if (m.role === 'system_event') {
                  return (
                    <div key={m.id} className={`event-card ${m.order?.status === 'CANCELLED' ? 'cancelled' : ''}`}>
                      <span>
                        <strong>Live update:</strong> {m.content}
                      </span>
                      <button type="button" className="icon-btn" onClick={() => setTab('orders')}>
                        View order
                      </button>
                    </div>
                  );
                }

                return (
                  <div key={m.id} className={`msg-row ${m.role}`}>
                    {m.role === 'assistant' && <div className="msg-avatar">G</div>}
                    <div className="msg-body">
                      {m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0 && (
                        <ToolTraceBox traces={m.tool_calls} />
                      )}

                      <div className="msg-bubble">
                        {m.role === 'user' ? (
                          m.content
                        ) : m.content ? (
                          <MarkdownText content={m.content} />
                        ) : (
                          <span style={{ color: 'var(--ink-soft)' }}>Thinking with MCP tools…</span>
                        )}
                      </div>

                      {m.role === 'assistant' && m.preview && (
                        <div className={`preview-card ${m.preview.requires_high_value_confirm ? 'high-value' : ''}`}>
                          <div className="preview-head">
                            <strong>{m.preview.restaurant_name} · Order Preview</strong>
                            <span className="cfm-pill">{m.preview.confirmation_id}</span>
                          </div>
                          <div className="preview-lines">
                            {m.preview.items.map((i) => (
                              <div key={i.dish_id} className="preview-line">
                                <span>
                                  {i.quantity}× {i.name}
                                </span>
                                <span>₹{i.line_total}</span>
                              </div>
                            ))}
                            <div className="preview-line" style={{ color: 'var(--ink-muted)' }}>
                              <span>Fees &amp; GST</span>
                              <span>₹{m.preview.delivery_fee + m.preview.platform_fee + m.preview.gst}</span>
                            </div>
                            <div className="preview-line total">
                              <span>Total (ETA ~{m.preview.eta_minutes}m)</span>
                              <span>₹{m.preview.total}</span>
                            </div>
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                            Deliver to: {m.preview.delivery_address}
                          </div>
                          <div className="preview-actions">
                            <button
                              type="button"
                              className="btn-primary"
                              disabled={streaming}
                              onClick={() => void sendMessage('yes')}
                            >
                              {m.preview.requires_high_value_confirm ? 'Review & Confirm (>₹2k)' : 'Yes, Place Order'}
                            </button>
                            <button
                              type="button"
                              className="btn-secondary"
                              disabled={streaming}
                              onClick={() => void sendMessage('swap for something less spicy')}
                            >
                              Swap milder
                            </button>
                          </div>
                        </div>
                      )}

                      {m.role === 'assistant' && m.provider && (
                        <div className="msg-meta">
                          <span>{m.provider}</span>
                          {m.latency_ms !== undefined && <span>· {m.latency_ms}ms</span>}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="composer-wrap">
              <form
                className="composer"
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendMessage();
                }}
              >
                <input
                  id="genie-input"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder='Ask Genie: "something spicy under 300 in 30 mins" or "make it two"...'
                  disabled={streaming}
                />
                <button
                  type="button"
                  className={`icon-btn ${voiceListening ? 'active' : ''}`}
                  onClick={toggleVoiceInput}
                  title="Voice order input"
                >
                  {voiceListening ? <MicOff size={15} /> : <Mic size={15} />}
                </button>
                <button
                  type="button"
                  className={`icon-btn ${ttsEnabled ? 'active' : ''}`}
                  onClick={() => setTtsEnabled((v) => !v)}
                  title="Toggle spoken replies"
                >
                  {ttsEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
                </button>
                <button type="submit" className="btn-primary" disabled={streaming || !input.trim()}>
                  <Send size={14} /> Send
                </button>
              </form>
              <div className="composer-hint">
                <span>Always previews your cart and waits for &quot;yes&quot; before placing an order.</span>
                {messages.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleClearChat()}
                    style={{ background: 'none', border: 'none', color: 'var(--ink-soft)', fontSize: 11, textDecoration: 'underline' }}
                  >
                    Clear chat
                  </button>
                )}
              </div>
            </div>
          </section>

          <aside className="cart-panel" aria-label="Live cart panel">
            <div className="cart-header">
              <h3>
                <ShoppingBag size={17} style={{ verticalAlign: -3, marginRight: 6 }} />
                Live Cart
              </h3>
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" className="icon-btn" onClick={() => void handleShareGroup()} title="Share group order link">
                  <Users size={13} /> Group
                </button>
                {cart && cart.items.length > 0 && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => void api.clearCart().then((r) => setCart(r.cart))}
                    title="Clear cart"
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            </div>

            <div className="cart-body">
              {!cart || cart.items.length === 0 ? (
                <div className="cart-empty">
                  <ShoppingBag size={30} style={{ opacity: 0.3, marginBottom: 8 }} />
                  <div>Your cart is empty.</div>
                  <div style={{ fontSize: 12, marginTop: 4 }}>Ask Genie or browse restaurants to add dishes.</div>
                </div>
              ) : (
                <>
                  <div className="cart-rest-banner">
                    <strong>{cart.restaurant_name}</strong>
                    <span style={{ color: 'var(--ink-muted)' }}>
                      ETA ~{cart.eta_minutes} mins · {cart.item_count} item{cart.item_count > 1 ? 's' : ''}
                    </span>
                  </div>

                  {cart.items.map((item) => (
                    <div key={item.id} className="cart-item">
                      <div className="cart-item-top">
                        <div>
                          <div className="cart-item-name">{item.dish_name}</div>
                          <div className="cart-item-sub">
                            <span className={`badge ${item.veg_type}`}>{item.veg_type}</span>
                            <span>Spice {item.spice_level}/5</span>
                            {item.added_by && <span>· by {item.added_by}</span>}
                          </div>
                        </div>
                        <strong style={{ fontSize: 13.5 }}>₹{item.line_total}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div className="qty-ctrl">
                          <button type="button" onClick={() => void handleQtyChange(item.dish_id, item.quantity - 1)}>
                            −
                          </button>
                          <span>{item.quantity}</span>
                          <button type="button" onClick={() => void handleQtyChange(item.dish_id, item.quantity + 1)}>
                            +
                          </button>
                        </div>
                        <span style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>₹{item.unit_price} each</span>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>

            {cart && cart.items.length > 0 && (
              <div className="cart-footer">
                {cart.requires_high_value_confirm && (
                  <div className="high-val-alert">
                    <AlertTriangle size={14} /> Over ₹2,000 — requires double confirmation
                  </div>
                )}
                <div className="fee-row">
                  <span>Subtotal</span>
                  <span>₹{cart.subtotal}</span>
                </div>
                <div className="fee-row">
                  <span>Delivery + Platform</span>
                  <span>₹{cart.delivery_fee + cart.platform_fee}</span>
                </div>
                <div className="fee-row">
                  <span>GST (5%)</span>
                  <span>₹{cart.gst}</span>
                </div>
                <div className="fee-row total">
                  <span>Total</span>
                  <span>₹{cart.total}</span>
                </div>
                <button
                  type="button"
                  className="btn-primary"
                  style={{ width: '100%' }}
                  onClick={() => void sendMessage('show my cart and preview order')}
                >
                  Preview &amp; Confirm in Genie
                </button>
              </div>
            )}
          </aside>
        </div>
      )}

      {tab === 'browse' && (
        <BrowseView
          onAdded={(msg) => {
            showToast(msg);
            void api.cart().then((r) => setCart(r.cart));
          }}
          onError={(msg) => showToast(msg)}
        />
      )}

      {tab === 'orders' && (
        <OrdersView
          orders={orders}
          onUpdated={(updated) => setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)))}
          onError={(msg) => showToast(msg)}
        />
      )}

      {tab === 'mcp' && <McpConnectView onToast={showToast} />}

      {showProfile && (
        <AuthModal
          mode="profile"
          initialUser={user}
          onClose={() => setShowProfile(false)}
          onSuccess={(u) => {
            setUser(u);
            setShowProfile(false);
            showToast('Safety profile updated');
          }}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
