import type { Cart, ChatMessage, Diet, Dish, Order, OrderPreview, Restaurant, ToolTrace, User } from './types';

const TOKEN_KEY = 'twiggy_token';

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init.headers as Record<string, string>) || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(path, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errMsg = data?.error?.message || `Request failed (${res.status})`;
    const err = new Error(errMsg) as Error & { code?: string; details?: unknown };
    err.code = data?.error?.code;
    err.details = data?.error?.details;
    throw err;
  }
  return data as T;
}

export const api = {
  health: () =>
    request<{
      status: string;
      restaurants: number;
      dishes: number;
      agent_provider: string;
      agent_model: string;
      mcp_tools: string[];
      time_of_day: { label: string; query: string; cuisine?: string };
    }>('/health'),

  signup: (payload: {
    email: string;
    password: string;
    name: string;
    city: string;
    address: string;
    diet: Diet;
    allergens: string[];
    budget: number;
  }) => request<{ token: string; user: User }>('/api/auth/signup', { method: 'POST', body: JSON.stringify(payload) }),

  login: (email: string, password: string) =>
    request<{ token: string; user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  me: () => request<{ user: User }>('/api/me'),

  updateProfile: (patch: Partial<Pick<User, 'name' | 'city' | 'address' | 'diet' | 'allergens' | 'budget'>>) =>
    request<{ user: User }>('/api/me', { method: 'PATCH', body: JSON.stringify(patch) }),

  memory: () =>
    request<{
      favorite_restaurant: { id: string; name: string; orders_count: number } | null;
      favorite_dishes: Array<{ dish_id: string; name: string; restaurant_id: string; restaurant_name: string; times_ordered: number }>;
      total_orders: number;
      time_of_day: { label: string; query: string; cuisine?: string };
    }>('/api/memory'),

  restaurants: (params: Record<string, string | number | boolean | undefined> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    }
    return request<{ restaurants: Restaurant[]; count: number }>(`/api/restaurants?${qs.toString()}`);
  },

  menu: (restaurantId: string, params: Record<string, string | number | boolean | undefined> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    }
    return request<{ restaurant: Restaurant; dishes: Dish[]; filtered_out_count: number }>(
      `/api/restaurants/${restaurantId}/menu?${qs.toString()}`
    );
  },

  cart: () => request<{ cart: Cart }>('/api/cart'),

  addToCart: (dishId: string, quantity = 1, replaceCart = false) =>
    request<{ cart: Cart }>('/api/cart/items', {
      method: 'POST',
      body: JSON.stringify({ dish_id: dishId, quantity, replace_cart: replaceCart }),
    }),

  updateQty: (dishId: string, quantity: number) =>
    request<{ cart: Cart }>(`/api/cart/items/${dishId}`, {
      method: 'PATCH',
      body: JSON.stringify({ quantity }),
    }),

  removeItem: (dishId: string) => request<{ cart: Cart }>(`/api/cart/items/${dishId}`, { method: 'DELETE' }),

  clearCart: () => request<{ cart: Cart }>('/api/cart', { method: 'DELETE' }),

  previewOrder: (deliveryAddress?: string) =>
    request<{ preview: OrderPreview }>('/api/orders/preview', {
      method: 'POST',
      body: JSON.stringify({ delivery_address: deliveryAddress }),
    }),

  placeOrder: (confirmationId: string, highValueConfirmed = false) =>
    request<{ order: Order }>('/api/orders', {
      method: 'POST',
      body: JSON.stringify({ confirmation_id: confirmationId, high_value_confirmed: highValueConfirmed }),
    }),

  orders: () => request<{ orders: Order[] }>('/api/orders'),

  cancelOrder: (orderId: string) =>
    request<{ order: Order }>(`/api/orders/${orderId}/cancel`, { method: 'POST', body: JSON.stringify({}) }),

  advanceOrder: (orderId: string) =>
    request<{ order: Order }>(`/api/orders/${orderId}/advance`, { method: 'POST', body: JSON.stringify({}) }),

  chatHistory: () =>
    request<{
      messages: Array<{
        id: number;
        role: 'user' | 'assistant';
        content: string;
        tool_calls: ToolTrace[];
        meta: { preview?: OrderPreview; order?: Order; provider?: string; latency_ms?: number } | null;
      }>;
    }>('/api/chat/history'),

  clearChatHistory: () => request<{ ok: boolean }>('/api/chat/history', { method: 'DELETE' }),

  createGroup: (title?: string) =>
    request<{ group: { code: string; title: string; share_path: string; host_name: string } }>('/api/groups', {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),

  getGroup: (code: string) =>
    request<{
      group: {
        code: string;
        title: string;
        host_name: string;
        host_diet: Diet;
        host_allergens: string[];
        city: string;
        is_active: boolean;
        cart: Cart;
      };
    }>(`/api/groups/${code}`),

  getGroupCatalog: (code: string) =>
    request<{ restaurant_id: string | null; dishes: Dish[] }>(`/api/groups/${code}/catalog`),

  addGroupItem: (code: string, friendName: string, dishId: string, quantity = 1) =>
    request<{ cart: Cart }>(`/api/groups/${code}/items`, {
      method: 'POST',
      body: JSON.stringify({ friend_name: friendName, dish_id: dishId, quantity }),
    }),

  async streamChat(
    message: string,
    handlers: {
      onToken: (chunk: string) => void;
      onTool: (trace: ToolTrace) => void;
      onCart: (cart: Cart) => void;
      onPreview: (preview: OrderPreview) => void;
      onOrder: (order: Order) => void;
      onDone: (payload: Partial<ChatMessage> & { reply: string; cart: Cart; provider: string; latency_ms: number }) => void;
      onError: (msg: string) => void;
    }
  ): Promise<void> {
    const token = getStoredToken();
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ message, stream: true }),
    });
    if (!res.ok || !res.body) {
      const text = await res.text();
      handlers.onError(text || `Chat failed (${res.status})`);
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';

      for (const block of blocks) {
        const lines = block.split('\n');
        let eventName = 'message';
        let dataLine = '';
        for (const line of lines) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
        }
        if (!dataLine) continue;
        try {
          const parsed = JSON.parse(dataLine);
          if (eventName === 'token') handlers.onToken(parsed.chunk ?? '');
          else if (eventName === 'tool') handlers.onTool(parsed);
          else if (eventName === 'cart') handlers.onCart(parsed);
          else if (eventName === 'preview') handlers.onPreview(parsed);
          else if (eventName === 'order') handlers.onOrder(parsed);
          else if (eventName === 'done') handlers.onDone(parsed);
          else if (eventName === 'error') handlers.onError(parsed.message ?? 'Stream error');
        } catch {
          // ignore malformed event chunks
        }
      }
    }
  },
};
