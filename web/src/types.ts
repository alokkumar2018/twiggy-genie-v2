export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface User {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  diet: Diet;
  allergens: string[];
  budget: number;
}

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  description_safe: string;
  untrusted_data_flagged: boolean;
  injection_signals?: string[];
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  distance_km: number;
  travel_minutes: number;
  eta_minutes: number;
  min_price: number;
  avg_price: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  restaurant_name?: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  eta_minutes?: number;
  rating: number;
  safe_for_user?: boolean;
  blocked_reasons?: string[];
}

export interface CartItem {
  id: number;
  dish_id: string;
  dish_name: string;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_is_open: boolean;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
  added_by?: string | null;
}

export interface Cart {
  user_id: string;
  restaurant_id: string | null;
  restaurant_name: string | null;
  restaurant_is_open: boolean | null;
  items: CartItem[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  platform_fee: number;
  gst: number;
  total: number;
  eta_minutes: number | null;
  requires_high_value_confirm: boolean;
}

export interface OrderPreview {
  confirmation_id: string;
  expires_at: string;
  expires_in_seconds: number;
  restaurant_id: string;
  restaurant_name: string;
  delivery_address: string;
  items: Array<{ dish_id: string; name: string; quantity: number; unit_price: number; line_total: number }>;
  subtotal: number;
  delivery_fee: number;
  platform_fee: number;
  gst: number;
  total: number;
  eta_minutes: number;
  budget: number;
  exceeds_budget: boolean;
  requires_high_value_confirm: boolean;
  high_value_message?: string;
}

export interface Order {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  status: OrderStatus;
  delivery_address: string;
  items: Array<{ dish_id: string; name: string; quantity: number; unit_price: number; line_total: number }>;
  subtotal: number;
  delivery_fee: number;
  platform_fee: number;
  gst: number;
  total: number;
  eta_minutes: number;
  status_history: Array<{ status: OrderStatus; timestamp: string; note?: string }>;
  created_at: string;
  updated_at: string;
  can_cancel: boolean;
}

export interface ToolTrace {
  id: string;
  tool: string;
  input: Record<string, unknown>;
  output_summary: string;
  ok: boolean;
  duration_ms: number;
  blocked_by_guardrail?: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system_event';
  content: string;
  tool_calls?: ToolTrace[];
  preview?: OrderPreview | null;
  order?: Order | null;
  provider?: string;
  latency_ms?: number;
}
