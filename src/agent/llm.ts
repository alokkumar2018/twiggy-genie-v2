export type LlmProvider = 'gemini' | 'groq' | 'openrouter' | 'openai' | 'deterministic';

export interface LlmConfig {
  provider: LlmProvider;
  apiKey?: string;
  baseUrl?: string;
  model: string;
  costPer1kInputUsd: number;
  costPer1kOutputUsd: number;
}

export function resolveLlmConfig(requestedProvider?: string): LlmConfig {
  const pref = requestedProvider?.toLowerCase();

  if (pref === 'deterministic') {
    return {
      provider: 'deterministic',
      model: 'twiggy-deterministic-mcp-v1',
      costPer1kInputUsd: 0,
      costPer1kOutputUsd: 0,
    };
  }

  const pick = (p: LlmProvider): LlmConfig | null => {
    if (p === 'gemini' && process.env.GEMINI_API_KEY) {
      return {
        provider: 'gemini',
        apiKey: process.env.GEMINI_API_KEY,
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
        costPer1kInputUsd: 0.00015,
        costPer1kOutputUsd: 0.0006,
      };
    }
    if (p === 'groq' && process.env.GROQ_API_KEY) {
      return {
        provider: 'groq',
        apiKey: process.env.GROQ_API_KEY,
        baseUrl: 'https://api.groq.com/openai/v1',
        model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
        costPer1kInputUsd: 0.00059,
        costPer1kOutputUsd: 0.00079,
      };
    }
    if (p === 'openrouter' && process.env.OPENROUTER_API_KEY) {
      return {
        provider: 'openrouter',
        apiKey: process.env.OPENROUTER_API_KEY,
        baseUrl: 'https://openrouter.ai/api/v1',
        model: process.env.OPENROUTER_MODEL || 'google/gemini-2.0-flash-001',
        costPer1kInputUsd: 0.0001,
        costPer1kOutputUsd: 0.0004,
      };
    }
    if (p === 'openai' && process.env.OPENAI_API_KEY) {
      return {
        provider: 'openai',
        apiKey: process.env.OPENAI_API_KEY,
        baseUrl: 'https://api.openai.com/v1',
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
        costPer1kInputUsd: 0.00015,
        costPer1kOutputUsd: 0.0006,
      };
    }
    return null;
  };

  if (pref === 'gemini' || pref === 'groq' || pref === 'openrouter' || pref === 'openai') {
    const cfg = pick(pref);
    if (cfg) return cfg;
  }

  for (const p of ['gemini', 'groq', 'openrouter', 'openai'] as LlmProvider[]) {
    const cfg = pick(p);
    if (cfg) return cfg;
  }

  return {
    provider: 'deterministic',
    model: 'twiggy-deterministic-mcp-v1',
    costPer1kInputUsd: 0,
    costPer1kOutputUsd: 0,
  };
}

export const OPENAI_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'search_restaurants',
      description: 'Search open restaurants with filters for query, city, cuisine, veg/jain, max_price, rating, and ETA.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          city: { type: 'string' },
          cuisine: { type: 'string' },
          veg_only: { type: 'boolean' },
          jain_only: { type: 'boolean' },
          max_price: { type: 'number' },
          min_rating: { type: 'number' },
          max_eta_minutes: { type: 'number' },
          include_closed: { type: 'boolean' },
          limit: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_menu',
      description: 'Get menu dishes for a restaurant ID (e.g. R001) with safety annotations and spice/price/ETA filters.',
      parameters: {
        type: 'object',
        required: ['restaurant_id'],
        properties: {
          restaurant_id: { type: 'string' },
          query: { type: 'string' },
          veg_only: { type: 'boolean' },
          jain_only: { type: 'boolean' },
          max_price: { type: 'number' },
          min_spice: { type: 'number' },
          max_spice: { type: 'number' },
          max_eta_minutes: { type: 'number' },
          safe_only: { type: 'boolean' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_to_cart',
      description: 'Add a dish to cart. Strictly enforces diet, allergen, and closed-restaurant rules in code.',
      parameters: {
        type: 'object',
        required: ['dish_id'],
        properties: {
          dish_id: { type: 'string' },
          quantity: { type: 'number' },
          replace_cart: { type: 'boolean' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'view_cart',
      description: 'View current cart items, fees, ETA, and total.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'preview_order',
      description: 'Create an order preview and get a confirmation_id required by place_order.',
      parameters: {
        type: 'object',
        properties: {
          delivery_address: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'place_order',
      description: 'Place the order using confirmation_id from preview_order after user explicitly confirms.',
      parameters: {
        type: 'object',
        required: ['confirmation_id'],
        properties: {
          confirmation_id: { type: 'string' },
          high_value_confirmed: { type: 'boolean' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'track_order',
      description: 'Track an order by order_id.',
      parameters: {
        type: 'object',
        required: ['order_id'],
        properties: { order_id: { type: 'string' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cancel_order',
      description: 'Cancel an order if it is still PLACED or ACCEPTED.',
      parameters: {
        type: 'object',
        required: ['order_id'],
        properties: {
          order_id: { type: 'string' },
          reason: { type: 'string' },
        },
      },
    },
  },
];
