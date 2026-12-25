export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type VegType = 'veg' | 'egg' | 'nonveg';
export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export const ORDER_FLOW: OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

export const CANCELLABLE_STATUSES: ReadonlySet<OrderStatus> = new Set([
  'PLACED',
  'ACCEPTED',
]);

export const HIGH_VALUE_THRESHOLD_INR = 2000;
export const CONFIRMATION_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const DELIVERY_FEE_INR = 35;
export const PLATFORM_FEE_INR = 10;
export const GST_RATE = 0.05;

export interface User {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number;
  is_eval: boolean;
  created_at: string;
}

export type PublicUser = Omit<User, 'password_hash'>;

export interface RestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: number;
  price_band: number;
}

export interface RestaurantView {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  description_safe: string;
  untrusted_data_flagged: boolean;
  injection_signals: string[];
  lat: number;
  lng: number;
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

export interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: number;
  spice_level: number;
  allergens: string; // JSON string
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface DishView {
  id: string;
  restaurant_id: string;
  restaurant_name?: string;
  name: string;
  veg_type: VegType;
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

export interface CartItemView {
  id: number;
  dish_id: string;
  dish_name: string;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_is_open: boolean;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
  added_by?: string | null;
}

export interface CartView {
  user_id: string;
  restaurant_id: string | null;
  restaurant_name: string | null;
  restaurant_is_open: boolean | null;
  items: CartItemView[];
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
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  delivery_address: string;
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }>;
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

export interface OrderView {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  status: OrderStatus;
  delivery_address: string;
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }>;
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

export interface ToolTraceEntry {
  id: string;
  tool: string;
  input: Record<string, unknown>;
  output_summary: string;
  ok: boolean;
  duration_ms: number;
  blocked_by_guardrail?: boolean;
}
