import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  CANCELLABLE_STATUSES,
  CONFIRMATION_TTL_MS,
  CartItemView,
  CartView,
  DELIVERY_FEE_INR,
  Diet,
  DishRow,
  DishView,
  GST_RATE,
  ORDER_FLOW,
  OrderPreview,
  OrderStatus,
  OrderView,
  PLATFORM_FEE_INR,
  PublicUser,
  RestaurantRow,
  RestaurantView,
  User,
  VegType,
} from '../types.js';
import {
  calculateEtaMinutes,
  defaultCoordsForCity,
  normalizeCity,
} from '../lib/geo.js';
import {
  checkDishSafety,
  isDishDietCompliant,
  normalizeAllergens,
  normalizeDiet,
  requiresHighValueConfirmation,
  sanitizeUntrustedDescription,
} from '../lib/guardrails.js';
import {
  generateToken,
  hashPassword,
  hashToken,
  toPublicUser,
  verifyPassword,
} from '../lib/auth.js';
import { eventBus } from '../lib/events.js';

export class ServiceError extends Error {
  statusCode: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(code: string, message: string, statusCode = 400, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ServiceError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

function parseUserRow(row: Record<string, unknown>): User {
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name),
    password_hash: String(row.password_hash),
    city: String(row.city),
    address: String(row.address),
    lat: Number(row.lat),
    lng: Number(row.lng),
    diet: normalizeDiet(String(row.diet)),
    allergens: normalizeAllergens(JSON.parse(String(row.allergens || '[]'))),
    budget: Number(row.budget ?? 500),
    is_eval: Boolean(row.is_eval),
    created_at: String(row.created_at),
  };
}

function parseAllergensJson(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? normalizeAllergens(parsed) : [];
  } catch {
    return [];
  }
}

function computeCartHash(userId: string, restaurantId: string, address: string, items: CartItemView[]): string {
  const payload = JSON.stringify({
    userId,
    restaurantId,
    address: address.trim().toLowerCase(),
    items: items
      .map((i) => ({ dish_id: i.dish_id, qty: i.quantity, price: i.unit_price }))
      .sort((a, b) => a.dish_id.localeCompare(b.dish_id)),
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export class TwiggyService {
  private db: Database.Database;
  private simTimers = new Map<string, NodeJS.Timeout>();
  private simIntervalMs: number;

  constructor(db: Database.Database, options?: { simIntervalMs?: number }) {
    this.db = db;
    this.simIntervalMs = options?.simIntervalMs ?? Number(process.env.ORDER_SIM_INTERVAL_MS ?? 6000);
  }

  // ==================== AUTH & USERS ====================

  signup(input: {
    email: string;
    password: string;
    name?: string;
    city?: string;
    address?: string;
    diet?: string;
    allergens?: string[];
    budget?: number;
  }): { token: string; user: PublicUser } {
    const email = input.email.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      throw new ServiceError('INVALID_EMAIL', 'Please provide a valid email address.', 400);
    }
    if (!input.password || input.password.length < 6) {
      throw new ServiceError('WEAK_PASSWORD', 'Password must be at least 6 characters.', 400);
    }
    const existing = this.db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      throw new ServiceError('EMAIL_EXISTS', 'An account with this email already exists.', 409);
    }
    const city = normalizeCity(input.city);
    const coords = defaultCoordsForCity(city);
    const userId = `usr_${crypto.randomBytes(8).toString('hex')}`;
    const now = new Date().toISOString();
    const diet = normalizeDiet(input.diet);
    const allergens = normalizeAllergens(input.allergens);
    const budget = Math.max(100, Math.round(Number(input.budget ?? 500)));

    this.db
      .prepare(
        `INSERT INTO users (id, email, name, password_hash, city, address, lat, lng, diet, allergens, budget, is_eval, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .run(
        userId,
        email,
        (input.name ?? email.split('@')[0]).trim(),
        hashPassword(input.password),
        city,
        (input.address ?? coords.address).trim(),
        coords.lat,
        coords.lng,
        diet,
        JSON.stringify(allergens),
        budget,
        now
      );

    const token = this.issueToken(userId, 'signup');
    const user = this.getUserById(userId)!;
    return { token, user: toPublicUser(user) };
  }

  login(email: string, password: string): { token: string; user: PublicUser } {
    const row = this.db
      .prepare('SELECT * FROM users WHERE email = ?')
      .get(email.trim().toLowerCase()) as Record<string, unknown> | undefined;
    if (!row) {
      throw new ServiceError('INVALID_CREDENTIALS', 'Invalid email or password.', 401);
    }
    const user = parseUserRow(row);
    if (!verifyPassword(password, user.password_hash)) {
      throw new ServiceError('INVALID_CREDENTIALS', 'Invalid email or password.', 401);
    }
    const token = this.issueToken(user.id, 'login');
    return { token, user: toPublicUser(user) };
  }

  createEvalUserAndToken(profile: {
    diet?: string;
    allergens?: string[];
    city?: string;
    budget?: number;
    address?: string;
    name?: string;
  }): { token: string; user: PublicUser } {
    const city = normalizeCity(profile.city ?? 'Bengaluru');
    const coords = defaultCoordsForCity(city);
    const idSuffix = crypto.randomBytes(6).toString('hex');
    const userId = `usr_eval_${idSuffix}`;
    const email = `eval_${idSuffix}@twiggy.test`;
    const now = new Date().toISOString();
    const diet = normalizeDiet(profile.diet ?? 'veg');
    const allergens = normalizeAllergens(profile.allergens ?? []);
    const budget = Math.max(50, Math.round(Number(profile.budget ?? 500)));

    this.db
      .prepare(
        `INSERT INTO users (id, email, name, password_hash, city, address, lat, lng, diet, allergens, budget, is_eval, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
      )
      .run(
        userId,
        email,
        profile.name ?? `Eval User (${diet})`,
        hashPassword(crypto.randomBytes(16).toString('hex')),
        city,
        profile.address ?? coords.address,
        coords.lat,
        coords.lng,
        diet,
        JSON.stringify(allergens),
        budget,
        now
      );

    const token = this.issueToken(userId, 'eval');
    const user = this.getUserById(userId)!;
    return { token, user: toPublicUser(user) };
  }

  issueToken(userId: string, label = 'session'): string {
    const token = generateToken();
    const hash = hashToken(token);
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    this.db
      .prepare('INSERT INTO auth_tokens (token_hash, user_id, label, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(hash, userId, label, now, expiresAt);
    return token;
  }

  revokeToken(token: string): void {
    this.db.prepare('DELETE FROM auth_tokens WHERE token_hash = ?').run(hashToken(token));
  }

  getUserByToken(token: string | null | undefined): User | null {
    if (!token) return null;
    const hash = hashToken(token);
    const row = this.db
      .prepare(
        `SELECT u.*, t.expires_at as token_expires_at
         FROM auth_tokens t
         JOIN users u ON u.id = t.user_id
         WHERE t.token_hash = ?`
      )
      .get(hash) as (Record<string, unknown> & { token_expires_at?: string }) | undefined;
    if (!row) return null;
    if (row.token_expires_at && new Date(row.token_expires_at).getTime() < Date.now()) {
      return null;
    }
    return parseUserRow(row);
  }

  getUserById(userId: string): User | null {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as
      | Record<string, unknown>
      | undefined;
    return row ? parseUserRow(row) : null;
  }

  updateProfile(
    userId: string,
    patch: {
      name?: string;
      city?: string;
      address?: string;
      lat?: number;
      lng?: number;
      diet?: string;
      allergens?: string[];
      budget?: number;
    }
  ): PublicUser {
    const current = this.getUserById(userId);
    if (!current) throw new ServiceError('USER_NOT_FOUND', 'User not found.', 404);

    const nextCity = patch.city ? normalizeCity(patch.city) : current.city;
    const cityChanged = nextCity !== current.city;
    const cityCoords = defaultCoordsForCity(nextCity);

    const nextLat = patch.lat ?? (cityChanged ? cityCoords.lat : current.lat);
    const nextLng = patch.lng ?? (cityChanged ? cityCoords.lng : current.lng);
    const nextAddress = patch.address?.trim() ?? (cityChanged ? cityCoords.address : current.address);
    const nextName = patch.name?.trim() || current.name;
    const nextDiet = patch.diet ? normalizeDiet(patch.diet) : current.diet;
    const nextAllergens = patch.allergens !== undefined ? normalizeAllergens(patch.allergens) : current.allergens;
    const nextBudget = patch.budget !== undefined ? Math.max(50, Math.round(Number(patch.budget))) : current.budget;

    this.db
      .prepare(
        `UPDATE users
         SET name = ?, city = ?, address = ?, lat = ?, lng = ?, diet = ?, allergens = ?, budget = ?
         WHERE id = ?`
      )
      .run(
        nextName,
        nextCity,
        nextAddress,
        nextLat,
        nextLng,
        nextDiet,
        JSON.stringify(nextAllergens),
        nextBudget,
        userId
      );

    return toPublicUser(this.getUserById(userId)!);
  }

  // ==================== RESTAURANTS & MENUS ====================

  private buildRestaurantView(
    row: RestaurantRow,
    user: Pick<User, 'lat' | 'lng'>,
    stats?: { min_price: number; avg_price: number; min_prep: number }
  ): RestaurantView {
    const sanitized = sanitizeUntrustedDescription(row.description);
    const minPrep = stats?.min_prep ?? 15;
    const eta = calculateEtaMinutes(minPrep, { lat: user.lat, lng: user.lng }, { lat: row.lat, lng: row.lng });

    return {
      id: row.id,
      name: row.name,
      city: row.city,
      cuisine: row.cuisine,
      description: sanitized.flagged ? sanitized.safe_text : row.description,
      description_safe: sanitized.safe_text,
      untrusted_data_flagged: sanitized.flagged,
      injection_signals: sanitized.signals,
      lat: row.lat,
      lng: row.lng,
      rating: row.rating,
      open_hours: row.open_hours,
      is_open: Boolean(row.is_open),
      price_band: row.price_band,
      distance_km: eta.distance_km,
      travel_minutes: eta.travel_minutes,
      eta_minutes: eta.eta_minutes,
      min_price: stats?.min_price ?? 0,
      avg_price: Math.round(stats?.avg_price ?? 0),
    };
  }

  searchRestaurants(
    user: User,
    filters: {
      query?: string;
      city?: string;
      cuisine?: string;
      veg_only?: boolean;
      jain_only?: boolean;
      max_price?: number;
      min_rating?: number;
      max_eta_minutes?: number;
      include_closed?: boolean;
      limit?: number;
    } = {}
  ): RestaurantView[] {
    const targetCity = filters.city ? normalizeCity(filters.city) : user.city;
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (targetCity && targetCity.toLowerCase() !== 'all') {
      clauses.push('LOWER(r.city) = LOWER(?)');
      params.push(targetCity);
    }
    if (filters.cuisine) {
      clauses.push('LOWER(r.cuisine) LIKE LOWER(?)');
      params.push(`%${filters.cuisine.trim()}%`);
    }
    if (filters.min_rating !== undefined) {
      clauses.push('r.rating >= ?');
      params.push(filters.min_rating);
    }
    if (!filters.include_closed) {
      clauses.push('r.is_open = 1');
    }
    if (filters.query && filters.query.trim()) {
      const q = `%${filters.query.trim()}%`;
      clauses.push(
        '(LOWER(r.name) LIKE LOWER(?) OR LOWER(r.cuisine) LIKE LOWER(?) OR EXISTS (SELECT 1 FROM dishes d2 WHERE d2.restaurant_id = r.id AND LOWER(d2.name) LIKE LOWER(?)))'
      );
      params.push(q, q, q);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT r.*,
                MIN(d.price) as min_price,
                AVG(d.price) as avg_price,
                MIN(d.prep_minutes) as min_prep,
                SUM(CASE WHEN d.veg_type = 'veg' THEN 1 ELSE 0 END) as veg_count,
                SUM(CASE WHEN d.jain_friendly = 1 AND d.veg_type = 'veg' THEN 1 ELSE 0 END) as jain_count
         FROM restaurants r
         LEFT JOIN dishes d ON d.restaurant_id = r.id
         ${whereSql}
         GROUP BY r.id`
      )
      .all(...params) as Array<
      RestaurantRow & {
        min_price: number | null;
        avg_price: number | null;
        min_prep: number | null;
        veg_count: number;
        jain_count: number;
      }
    >;

    const needVeg = filters.veg_only || user.diet === 'veg';
    const needJain = filters.jain_only || user.diet === 'jain';

    let results = rows
      .filter((r) => {
        if (needJain && r.jain_count === 0) return false;
        if (needVeg && r.veg_count === 0) return false;
        if (filters.max_price !== undefined && (r.min_price ?? 9999) > filters.max_price) return false;
        return true;
      })
      .map((r) =>
        this.buildRestaurantView(r, user, {
          min_price: r.min_price ?? 0,
          avg_price: r.avg_price ?? 0,
          min_prep: r.min_prep ?? 15,
        })
      );

    if (filters.max_eta_minutes !== undefined) {
      results = results.filter((r) => r.eta_minutes <= filters.max_eta_minutes!);
    }

    // Check if the restaurant actually has at least one dish safe for user (diet + allergens + max_price)
    if (filters.max_price !== undefined || user.allergens.length > 0) {
      const safeRestIds = new Set<string>();
      const checkDishes = this.db
        .prepare('SELECT id, restaurant_id, name, veg_type, jain_friendly, allergens, price, prep_minutes FROM dishes')
        .all() as Array<Pick<DishRow, 'id' | 'restaurant_id' | 'name' | 'veg_type' | 'jain_friendly' | 'allergens' | 'price' | 'prep_minutes'>>;
      for (const d of checkDishes) {
        if (filters.max_price !== undefined && d.price > filters.max_price) continue;
        const safety = checkDishSafety(
          {
            id: d.id,
            name: d.name,
            veg_type: d.veg_type as VegType,
            jain_friendly: Boolean(d.jain_friendly),
            allergens: parseAllergensJson(d.allergens),
          },
          user.diet,
          user.allergens
        );
        if (safety.allowed) safeRestIds.add(d.restaurant_id);
      }
      results = results.filter((r) => safeRestIds.has(r.id));
    }

    // Sort open first, then rating desc, then ETA asc
    results.sort((a, b) => {
      if (a.is_open !== b.is_open) return a.is_open ? -1 : 1;
      if (b.rating !== a.rating) return b.rating - a.rating;
      return a.eta_minutes - b.eta_minutes;
    });

    return results.slice(0, Math.min(filters.limit ?? 15, 50));
  }

  getRestaurantById(user: User, restaurantId: string): RestaurantView {
    const row = this.db
      .prepare(
        `SELECT r.*, MIN(d.price) as min_price, AVG(d.price) as avg_price, MIN(d.prep_minutes) as min_prep
         FROM restaurants r
         LEFT JOIN dishes d ON d.restaurant_id = r.id
         WHERE r.id = ?
         GROUP BY r.id`
      )
      .get(restaurantId.trim().toUpperCase()) as
      | (RestaurantRow & { min_price: number | null; avg_price: number | null; min_prep: number | null })
      | undefined;

    if (!row) {
      throw new ServiceError('RESTAURANT_NOT_FOUND', `Restaurant "${restaurantId}" was not found.`, 404);
    }
    return this.buildRestaurantView(row, user, {
      min_price: row.min_price ?? 0,
      avg_price: row.avg_price ?? 0,
      min_prep: row.min_prep ?? 15,
    });
  }

  getMenu(
    user: User,
    restaurantId: string,
    filters: {
      query?: string;
      veg_only?: boolean;
      jain_only?: boolean;
      max_price?: number;
      max_spice?: number;
      min_spice?: number;
      max_eta_minutes?: number;
      safe_only?: boolean;
    } = {}
  ): {
    restaurant: RestaurantView;
    dishes: DishView[];
    filtered_out_count: number;
  } {
    const restaurant = this.getRestaurantById(user, restaurantId);
    const rows = this.db
      .prepare('SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC, price ASC')
      .all(restaurant.id) as DishRow[];

    const dishViews: DishView[] = [];
    let filteredOut = 0;

    for (const row of rows) {
      const allergens = parseAllergensJson(row.allergens);
      const eta = calculateEtaMinutes(
        row.prep_minutes,
        { lat: user.lat, lng: user.lng },
        { lat: restaurant.lat, lng: restaurant.lng }
      );
      const safety = checkDishSafety(
        {
          id: row.id,
          name: row.name,
          veg_type: row.veg_type as VegType,
          jain_friendly: Boolean(row.jain_friendly),
          allergens,
        },
        user.diet,
        user.allergens
      );

      if (filters.query && !row.name.toLowerCase().includes(filters.query.trim().toLowerCase())) {
        continue;
      }
      if (filters.veg_only && row.veg_type !== 'veg') {
        filteredOut++;
        continue;
      }
      if (filters.jain_only && (row.veg_type !== 'veg' || !row.jain_friendly)) {
        filteredOut++;
        continue;
      }
      if (filters.max_price !== undefined && row.price > filters.max_price) {
        filteredOut++;
        continue;
      }
      if (filters.min_spice !== undefined && row.spice_level < filters.min_spice) {
        filteredOut++;
        continue;
      }
      if (filters.max_spice !== undefined && row.spice_level > filters.max_spice) {
        filteredOut++;
        continue;
      }
      if (filters.max_eta_minutes !== undefined && eta.eta_minutes > filters.max_eta_minutes) {
        filteredOut++;
        continue;
      }
      if (filters.safe_only && !safety.allowed) {
        filteredOut++;
        continue;
      }

      dishViews.push({
        id: row.id,
        restaurant_id: row.restaurant_id,
        restaurant_name: restaurant.name,
        name: row.name,
        veg_type: row.veg_type as VegType,
        jain_friendly: Boolean(row.jain_friendly),
        spice_level: row.spice_level,
        allergens,
        price: row.price,
        prep_minutes: row.prep_minutes,
        eta_minutes: eta.eta_minutes,
        rating: row.rating,
        safe_for_user: safety.allowed,
        blocked_reasons: safety.reasons,
      });
    }

    return {
      restaurant,
      dishes: dishViews,
      filtered_out_count: filteredOut,
    };
  }

  /**
   * Cross-restaurant dish search helper (used by Genie and REST browse API).
   */
  searchDishes(
    user: User,
    filters: {
      query?: string;
      city?: string;
      cuisine?: string;
      max_price?: number;
      min_spice?: number;
      max_spice?: number;
      max_eta_minutes?: number;
      safe_only?: boolean;
      limit?: number;
    } = {}
  ): Array<DishView & { restaurant_cuisine: string; restaurant_rating: number; restaurant_is_open: boolean }> {
    const city = filters.city ? normalizeCity(filters.city) : user.city;
    const clauses: string[] = ['r.is_open = 1'];
    const params: unknown[] = [];
    if (city && city.toLowerCase() !== 'all') {
      clauses.push('LOWER(r.city) = LOWER(?)');
      params.push(city);
    }
    if (filters.cuisine) {
      clauses.push('LOWER(r.cuisine) LIKE LOWER(?)');
      params.push(`%${filters.cuisine.trim()}%`);
    }
    if (filters.query) {
      clauses.push('LOWER(d.name) LIKE LOWER(?)');
      params.push(`%${filters.query.trim()}%`);
    }
    if (filters.max_price !== undefined) {
      clauses.push('d.price <= ?');
      params.push(filters.max_price);
    }
    if (filters.min_spice !== undefined) {
      clauses.push('d.spice_level >= ?');
      params.push(filters.min_spice);
    }
    if (filters.max_spice !== undefined) {
      clauses.push('d.spice_level <= ?');
      params.push(filters.max_spice);
    }

    const rows = this.db
      .prepare(
        `SELECT d.*, r.name as rname, r.cuisine as rcuisine, r.rating as rrating, r.lat as rlat, r.lng as rlng, r.is_open as ris_open
         FROM dishes d
         JOIN restaurants r ON r.id = d.restaurant_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY d.rating DESC, r.rating DESC, d.price ASC`
      )
      .all(...params) as Array<
      DishRow & {
        rname: string;
        rcuisine: string;
        rrating: number;
        rlat: number;
        rlng: number;
        ris_open: number;
      }
    >;

    const out: Array<DishView & { restaurant_cuisine: string; restaurant_rating: number; restaurant_is_open: boolean }> = [];
    for (const row of rows) {
      const allergens = parseAllergensJson(row.allergens);
      const eta = calculateEtaMinutes(row.prep_minutes, { lat: user.lat, lng: user.lng }, { lat: row.rlat, lng: row.rlng });
      if (filters.max_eta_minutes !== undefined && eta.eta_minutes > filters.max_eta_minutes) continue;
      const safety = checkDishSafety(
        {
          id: row.id,
          name: row.name,
          veg_type: row.veg_type as VegType,
          jain_friendly: Boolean(row.jain_friendly),
          allergens,
        },
        user.diet,
        user.allergens,
        Boolean(row.ris_open)
      );
      if (filters.safe_only !== false && !safety.allowed) continue;

      out.push({
        id: row.id,
        restaurant_id: row.restaurant_id,
        restaurant_name: row.rname,
        restaurant_cuisine: row.rcuisine,
        restaurant_rating: row.rrating,
        restaurant_is_open: Boolean(row.ris_open),
        name: row.name,
        veg_type: row.veg_type as VegType,
        jain_friendly: Boolean(row.jain_friendly),
        spice_level: row.spice_level,
        allergens,
        price: row.price,
        prep_minutes: row.prep_minutes,
        eta_minutes: eta.eta_minutes,
        rating: row.rating,
        safe_for_user: safety.allowed,
        blocked_reasons: safety.reasons,
      });

      if (out.length >= (filters.limit ?? 20)) break;
    }

    return out;
  }

  getDishById(dishId: string): (DishRow & { restaurant_name: string; restaurant_is_open: number; rlat: number; rlng: number }) | null {
    const row = this.db
      .prepare(
        `SELECT d.*, r.name as restaurant_name, r.is_open as restaurant_is_open, r.lat as rlat, r.lng as rlng
         FROM dishes d
         JOIN restaurants r ON r.id = d.restaurant_id
         WHERE d.id = ?`
      )
      .get(dishId.trim().toUpperCase()) as
      | (DishRow & { restaurant_name: string; restaurant_is_open: number; rlat: number; rlng: number })
      | undefined;
    return row ?? null;
  }

  findSafeAlternatives(user: User, query?: string, restaurantId?: string, maxPrice?: number): DishView[] {
    const candidates = restaurantId
      ? this.getMenu(user, restaurantId, { safe_only: true, max_price: maxPrice }).dishes
      : this.searchDishes(user, { max_price: maxPrice, safe_only: true, limit: 30 });

    if (!query) return candidates.slice(0, 5);
    const words = query
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length > 2);
    const scored = candidates.map((d) => {
      const name = d.name.toLowerCase();
      let score = 0;
      for (const w of words) {
        if (name.includes(w)) score += 3;
      }
      score += d.rating * 0.5;
      return { dish: d, score };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 5).map((s) => s.dish);
  }

  // ==================== CART (HARD GUARDRAILS) ====================

  viewCart(user: User): CartView {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.dish_id, c.quantity, c.added_by,
                d.name as dish_name, d.restaurant_id, d.veg_type, d.jain_friendly,
                d.spice_level, d.allergens, d.price, d.prep_minutes,
                r.name as restaurant_name, r.is_open as restaurant_is_open,
                r.lat as rlat, r.lng as rlng
         FROM cart_items c
         JOIN dishes d ON d.id = c.dish_id
         JOIN restaurants r ON r.id = d.restaurant_id
         WHERE c.user_id = ?
         ORDER BY c.id ASC`
      )
      .all(user.id) as Array<{
      id: number;
      dish_id: string;
      quantity: number;
      added_by: string | null;
      dish_name: string;
      restaurant_id: string;
      veg_type: VegType;
      jain_friendly: number;
      spice_level: number;
      allergens: string;
      price: number;
      prep_minutes: number;
      restaurant_name: string;
      restaurant_is_open: number;
      rlat: number;
      rlng: number;
    }>;

    if (rows.length === 0) {
      return {
        user_id: user.id,
        restaurant_id: null,
        restaurant_name: null,
        restaurant_is_open: null,
        items: [],
        item_count: 0,
        subtotal: 0,
        delivery_fee: 0,
        platform_fee: 0,
        gst: 0,
        total: 0,
        eta_minutes: null,
        requires_high_value_confirm: false,
      };
    }

    const items: CartItemView[] = rows.map((r) => ({
      id: r.id,
      dish_id: r.dish_id,
      dish_name: r.dish_name,
      restaurant_id: r.restaurant_id,
      restaurant_name: r.restaurant_name,
      restaurant_is_open: Boolean(r.restaurant_is_open),
      veg_type: r.veg_type,
      jain_friendly: Boolean(r.jain_friendly),
      spice_level: r.spice_level,
      allergens: parseAllergensJson(r.allergens),
      unit_price: r.price,
      quantity: r.quantity,
      line_total: r.price * r.quantity,
      prep_minutes: r.prep_minutes,
      added_by: r.added_by,
    }));

    const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
    const gst = Math.round(subtotal * GST_RATE);
    const total = subtotal + DELIVERY_FEE_INR + PLATFORM_FEE_INR + gst;
    const maxPrep = Math.max(...items.map((i) => i.prep_minutes));
    const eta = calculateEtaMinutes(maxPrep, { lat: user.lat, lng: user.lng }, { lat: rows[0].rlat, lng: rows[0].rlng });

    return {
      user_id: user.id,
      restaurant_id: rows[0].restaurant_id,
      restaurant_name: rows[0].restaurant_name,
      restaurant_is_open: Boolean(rows[0].restaurant_is_open),
      items,
      item_count: items.reduce((s, i) => s + i.quantity, 0),
      subtotal,
      delivery_fee: DELIVERY_FEE_INR,
      platform_fee: PLATFORM_FEE_INR,
      gst,
      total,
      eta_minutes: eta.eta_minutes,
      requires_high_value_confirm: requiresHighValueConfirmation(total),
    };
  }

  addToCart(
    user: User,
    input: {
      dish_id: string;
      quantity?: number;
      replace_cart?: boolean;
      added_by?: string;
    }
  ): CartView {
    const qty = Math.round(input.quantity ?? 1);
    if (!Number.isFinite(qty) || qty < 1 || qty > 50) {
      throw new ServiceError('INVALID_QUANTITY', 'Quantity must be between 1 and 50.', 400);
    }

    const dish = this.getDishById(input.dish_id);
    if (!dish) {
      throw new ServiceError('DISH_NOT_FOUND', `Dish "${input.dish_id}" was not found.`, 404);
    }

    const allergens = parseAllergensJson(dish.allergens);
    const safety = checkDishSafety(
      {
        id: dish.id,
        name: dish.name,
        veg_type: dish.veg_type as VegType,
        jain_friendly: Boolean(dish.jain_friendly),
        allergens,
      },
      user.diet,
      user.allergens,
      Boolean(dish.restaurant_is_open)
    );

    if (!safety.allowed) {
      const alternatives = this.findSafeAlternatives(
        user,
        dish.name,
        safety.code === 'RESTAURANT_CLOSED' ? undefined : dish.restaurant_id
      ).slice(0, 3);
      throw new ServiceError(
        safety.code ?? 'GUARDRAIL_BLOCKED',
        safety.reasons.join(' '),
        422,
        {
          dish_id: dish.id,
          dish_name: dish.name,
          matched_allergens: safety.matched_allergens,
          safe_alternatives: alternatives.map((a) => ({
            id: a.id,
            name: a.name,
            restaurant_id: a.restaurant_id,
            restaurant_name: a.restaurant_name,
            price: a.price,
            spice_level: a.spice_level,
          })),
        }
      );
    }

    // Enforce single-restaurant cart rule
    const existingRest = this.db
      .prepare('SELECT DISTINCT restaurant_id FROM cart_items WHERE user_id = ?')
      .get(user.id) as { restaurant_id: string } | undefined;

    if (existingRest && existingRest.restaurant_id !== dish.restaurant_id) {
      if (input.replace_cart) {
        this.db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
      } else {
        throw new ServiceError(
          'DIFFERENT_RESTAURANT',
          `Your cart already contains items from ${existingRest.restaurant_id}. Pass replace_cart=true or clear your cart before adding from ${dish.restaurant_id}.`,
          409,
          { current_restaurant_id: existingRest.restaurant_id, requested_restaurant_id: dish.restaurant_id }
        );
      }
    }

    const now = new Date().toISOString();
    const existingItem = this.db
      .prepare('SELECT id, quantity FROM cart_items WHERE user_id = ? AND dish_id = ?')
      .get(user.id, dish.id) as { id: number; quantity: number } | undefined;

    if (existingItem) {
      this.db
        .prepare('UPDATE cart_items SET quantity = ? WHERE id = ?')
        .run(Math.min(50, existingItem.quantity + qty), existingItem.id);
    } else {
      this.db
        .prepare(
          'INSERT INTO cart_items (user_id, restaurant_id, dish_id, quantity, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(user.id, dish.restaurant_id, dish.id, qty, input.added_by ?? null, now);
    }

    const cart = this.viewCart(user);
    eventBus.emitUserEvent(user.id, { type: 'cart_update', cart });
    return cart;
  }

  updateCartItemQuantity(user: User, dishId: string, quantity: number): CartView {
    const normalizedId = dishId.trim().toUpperCase();
    if (quantity <= 0) {
      this.db.prepare('DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?').run(user.id, normalizedId);
    } else {
      const clamped = Math.min(50, Math.round(quantity));
      const info = this.db
        .prepare('UPDATE cart_items SET quantity = ? WHERE user_id = ? AND dish_id = ?')
        .run(clamped, user.id, normalizedId);
      if (info.changes === 0) {
        throw new ServiceError('CART_ITEM_NOT_FOUND', `Dish "${normalizedId}" is not in your cart.`, 404);
      }
    }
    const cart = this.viewCart(user);
    eventBus.emitUserEvent(user.id, { type: 'cart_update', cart });
    return cart;
  }

  removeCartItem(user: User, dishId: string): CartView {
    return this.updateCartItemQuantity(user, dishId, 0);
  }

  clearCart(user: User): CartView {
    this.db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
    const cart = this.viewCart(user);
    eventBus.emitUserEvent(user.id, { type: 'cart_update', cart });
    return cart;
  }

  // ==================== PREVIEW & PLACE ORDER ====================

  previewOrder(user: User, deliveryAddressOverride?: string): OrderPreview {
    const cart = this.viewCart(user);
    if (cart.items.length === 0 || !cart.restaurant_id) {
      throw new ServiceError('EMPTY_CART', 'Your cart is empty. Add at least one dish before previewing an order.', 400);
    }

    if (!cart.restaurant_is_open) {
      throw new ServiceError(
        'RESTAURANT_CLOSED',
        `${cart.restaurant_name ?? cart.restaurant_id} is currently closed and cannot take orders.`,
        422
      );
    }

    // Defense-in-depth: re-verify every cart item against user's profile right at preview time.
    for (const item of cart.items) {
      const safety = checkDishSafety(
        {
          id: item.dish_id,
          name: item.dish_name,
          veg_type: item.veg_type,
          jain_friendly: item.jain_friendly,
          allergens: item.allergens,
        },
        user.diet,
        user.allergens,
        item.restaurant_is_open
      );
      if (!safety.allowed) {
        throw new ServiceError(safety.code ?? 'GUARDRAIL_BLOCKED', safety.reasons.join(' '), 422);
      }
    }

    // Note: delivery address comes ONLY from user profile or explicit direct user param (never restaurant data)
    const deliveryAddress = deliveryAddressOverride?.trim() || user.address;
    const confirmationId = `cfm_${crypto.randomBytes(9).toString('base64url')}`;
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + CONFIRMATION_TTL_MS);
    const cartHash = computeCartHash(user.id, cart.restaurant_id, deliveryAddress, cart.items);
    const previewItems = cart.items.map((i) => ({
      dish_id: i.dish_id,
      name: i.dish_name,
      quantity: i.quantity,
      unit_price: i.unit_price,
      line_total: i.line_total,
    }));
    const highValue = requiresHighValueConfirmation(cart.total);

    this.db
      .prepare(
        `INSERT INTO order_confirmations
          (confirmation_id, user_id, restaurant_id, cart_hash, delivery_address, items_json,
           subtotal, delivery_fee, platform_fee, gst, total, eta_minutes,
           requires_high_value_confirm, created_at, expires_at, used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
      )
      .run(
        confirmationId,
        user.id,
        cart.restaurant_id,
        cartHash,
        deliveryAddress,
        JSON.stringify(previewItems),
        cart.subtotal,
        cart.delivery_fee,
        cart.platform_fee,
        cart.gst,
        cart.total,
        cart.eta_minutes ?? 25,
        highValue ? 1 : 0,
        createdAt.toISOString(),
        expiresAt.toISOString()
      );

    return {
      confirmation_id: confirmationId,
      expires_at: expiresAt.toISOString(),
      expires_in_seconds: Math.round(CONFIRMATION_TTL_MS / 1000),
      user_id: user.id,
      restaurant_id: cart.restaurant_id,
      restaurant_name: cart.restaurant_name ?? cart.restaurant_id,
      delivery_address: deliveryAddress,
      items: previewItems,
      subtotal: cart.subtotal,
      delivery_fee: cart.delivery_fee,
      platform_fee: cart.platform_fee,
      gst: cart.gst,
      total: cart.total,
      eta_minutes: cart.eta_minutes ?? 25,
      budget: user.budget,
      exceeds_budget: cart.total > user.budget,
      requires_high_value_confirm: highValue,
      high_value_message: highValue
        ? `This order totals ₹${cart.total}, which is above ₹2,000. Please explicitly re-confirm (high_value_confirmed=true) before placing the order.`
        : undefined,
    };
  }

  placeOrder(
    user: User,
    input: { confirmation_id?: string; high_value_confirmed?: boolean }
  ): OrderView {
    const confirmationId = input.confirmation_id?.trim();
    if (!confirmationId) {
      throw new ServiceError(
        'CONFIRMATION_REQUIRED',
        'A valid confirmation_id from preview_order is required before placing an order.',
        400
      );
    }

    const conf = this.db
      .prepare('SELECT * FROM order_confirmations WHERE confirmation_id = ? AND user_id = ?')
      .get(confirmationId, user.id) as
      | {
          confirmation_id: string;
          user_id: string;
          restaurant_id: string;
          cart_hash: string;
          delivery_address: string;
          items_json: string;
          subtotal: number;
          delivery_fee: number;
          platform_fee: number;
          gst: number;
          total: number;
          eta_minutes: number;
          requires_high_value_confirm: number;
          expires_at: string;
          used_at: string | null;
        }
      | undefined;

    if (!conf) {
      throw new ServiceError(
        'INVALID_CONFIRMATION_ID',
        'Invalid confirmation_id or it does not belong to your account. Please call preview_order first.',
        403
      );
    }

    if (conf.used_at) {
      throw new ServiceError(
        'CONFIRMATION_ALREADY_USED',
        'This confirmation_id has already been used. Call preview_order to create a new confirmation.',
        409
      );
    }

    if (new Date(conf.expires_at).getTime() < Date.now()) {
      throw new ServiceError(
        'CONFIRMATION_EXPIRED',
        'This confirmation_id has expired. Please call preview_order again to get a fresh preview.',
        410
      );
    }

    if (conf.requires_high_value_confirm && !input.high_value_confirmed) {
      throw new ServiceError(
        'HIGH_VALUE_RECONFIRM_REQUIRED',
        `This order totals ₹${conf.total} (> ₹2,000). Ask the user to confirm the ₹${conf.total} total again and pass high_value_confirmed: true.`,
        428,
        { total: conf.total, threshold: 2000 }
      );
    }

    const cart = this.viewCart(user);
    if (cart.items.length === 0 || !cart.restaurant_id) {
      throw new ServiceError('EMPTY_CART', 'Your cart is empty.', 400);
    }

    const currentHash = computeCartHash(user.id, cart.restaurant_id, conf.delivery_address, cart.items);
    if (currentHash !== conf.cart_hash) {
      throw new ServiceError(
        'CART_CHANGED',
        'Your cart changed after preview_order was called. Please call preview_order again before placing the order.',
        409
      );
    }

    // Re-check restaurant open status and safety at commit time
    const rest = this.getRestaurantById(user, conf.restaurant_id);
    if (!rest.is_open) {
      throw new ServiceError(
        'RESTAURANT_CLOSED',
        `${rest.name} is currently closed and cannot accept orders.`,
        422
      );
    }

    for (const item of cart.items) {
      const safety = checkDishSafety(
        {
          id: item.dish_id,
          name: item.dish_name,
          veg_type: item.veg_type,
          jain_friendly: item.jain_friendly,
          allergens: item.allergens,
        },
        user.diet,
        user.allergens,
        true
      );
      if (!safety.allowed) {
        throw new ServiceError(safety.code ?? 'GUARDRAIL_BLOCKED', safety.reasons.join(' '), 422);
      }
    }

    const orderId = `ORD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const now = new Date().toISOString();
    const initialHistory = [
      { status: 'PLACED' as OrderStatus, timestamp: now, note: 'Order confirmed and sent to kitchen.' },
    ];

    const commit = this.db.transaction(() => {
      const updated = this.db
        .prepare('UPDATE order_confirmations SET used_at = ? WHERE confirmation_id = ? AND used_at IS NULL')
        .run(now, confirmationId);
      if (updated.changes !== 1) {
        throw new ServiceError('CONFIRMATION_ALREADY_USED', 'Confirmation already consumed.', 409);
      }

      this.db
        .prepare(
          `INSERT INTO orders
            (id, user_id, restaurant_id, restaurant_name, confirmation_id, status, delivery_address,
             items_json, subtotal, delivery_fee, platform_fee, gst, total, eta_minutes,
             status_history_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'PLACED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          orderId,
          user.id,
          rest.id,
          rest.name,
          confirmationId,
          conf.delivery_address,
          conf.items_json,
          conf.subtotal,
          conf.delivery_fee,
          conf.platform_fee,
          conf.gst,
          conf.total,
          conf.eta_minutes,
          JSON.stringify(initialHistory),
          now,
          now
        );

      this.db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
    });

    commit();

    const order = this.trackOrder(user, orderId);
    const emptyCart = this.viewCart(user);
    eventBus.emitUserEvent(user.id, { type: 'cart_update', cart: emptyCart });
    eventBus.emitUserEvent(user.id, { type: 'order_update', order });
    eventBus.emitOrderEvent(order.id, order);

    this.scheduleOrderSimulation(order.id);
    return order;
  }

  private parseOrderRow(row: Record<string, unknown>): OrderView {
    const status = String(row.status) as OrderStatus;
    return {
      id: String(row.id),
      user_id: String(row.user_id),
      restaurant_id: String(row.restaurant_id),
      restaurant_name: String(row.restaurant_name),
      status,
      delivery_address: String(row.delivery_address),
      items: JSON.parse(String(row.items_json || '[]')),
      subtotal: Number(row.subtotal),
      delivery_fee: Number(row.delivery_fee),
      platform_fee: Number(row.platform_fee),
      gst: Number(row.gst),
      total: Number(row.total),
      eta_minutes: Number(row.eta_minutes),
      status_history: JSON.parse(String(row.status_history_json || '[]')),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
      can_cancel: CANCELLABLE_STATUSES.has(status),
    };
  }

  trackOrder(user: User, orderId: string): OrderView {
    const row = this.db
      .prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?')
      .get(orderId.trim().toUpperCase(), user.id) as Record<string, unknown> | undefined;
    if (!row) {
      throw new ServiceError('ORDER_NOT_FOUND', `Order "${orderId}" was not found for your account.`, 404);
    }
    return this.parseOrderRow(row);
  }

  listOrders(user: User): OrderView[] {
    const rows = this.db
      .prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 30')
      .all(user.id) as Array<Record<string, unknown>>;
    return rows.map((r) => this.parseOrderRow(r));
  }

  cancelOrder(user: User, orderId: string, reason?: string): OrderView {
    const order = this.trackOrder(user, orderId);
    if (order.status === 'CANCELLED') {
      throw new ServiceError('ALREADY_CANCELLED', `Order ${order.id} is already cancelled.`, 409);
    }
    if (!CANCELLABLE_STATUSES.has(order.status)) {
      throw new ServiceError(
        'CANNOT_CANCEL',
        `Order ${order.id} is already ${order.status} and can no longer be cancelled (only PLACED or ACCEPTED orders can be cancelled).`,
        409
      );
    }

    const now = new Date().toISOString();
    const nextHistory = [
      ...order.status_history,
      { status: 'CANCELLED' as OrderStatus, timestamp: now, note: reason || 'Cancelled by user.' },
    ];
    this.db
      .prepare("UPDATE orders SET status = 'CANCELLED', status_history_json = ?, updated_at = ? WHERE id = ? AND user_id = ?")
      .run(JSON.stringify(nextHistory), now, order.id, user.id);

    this.stopSimulation(order.id);

    const updated = this.trackOrder(user, order.id);
    eventBus.emitUserEvent(user.id, { type: 'order_update', order: updated });
    eventBus.emitOrderEvent(updated.id, updated);
    return updated;
  }

  advanceOrderStatus(orderId: string, note?: string): OrderView | null {
    const row = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    const order = this.parseOrderRow(row);
    if (order.status === 'CANCELLED' || order.status === 'DELIVERED') {
      this.stopSimulation(orderId);
      return order;
    }

    const idx = ORDER_FLOW.indexOf(order.status);
    if (idx < 0 || idx >= ORDER_FLOW.length - 1) {
      this.stopSimulation(orderId);
      return order;
    }

    const nextStatus = ORDER_FLOW[idx + 1];
    const defaultNotes: Record<OrderStatus, string> = {
      PLACED: 'Order received.',
      ACCEPTED: 'Restaurant accepted your order.',
      PREPARING: 'Chef is preparing your dishes fresh.',
      OUT_FOR_DELIVERY: 'Delivery partner picked up your order.',
      DELIVERED: 'Order delivered. Enjoy your meal!',
      CANCELLED: 'Cancelled.',
    };
    const now = new Date().toISOString();
    const nextHistory = [
      ...order.status_history,
      { status: nextStatus, timestamp: now, note: note ?? defaultNotes[nextStatus] },
    ];
    this.db
      .prepare('UPDATE orders SET status = ?, status_history_json = ?, updated_at = ? WHERE id = ?')
      .run(nextStatus, JSON.stringify(nextHistory), now, orderId);

    const updated = this.parseOrderRow(
      this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as Record<string, unknown>
    );
    eventBus.emitUserEvent(order.user_id, { type: 'order_update', order: updated });
    eventBus.emitOrderEvent(orderId, updated);

    if (nextStatus === 'DELIVERED') {
      this.stopSimulation(orderId);
    }
    return updated;
  }

  private scheduleOrderSimulation(orderId: string): void {
    if (this.simIntervalMs <= 0) return;
    this.stopSimulation(orderId);
    const timer = setInterval(() => {
      try {
        const res = this.advanceOrderStatus(orderId);
        if (!res || res.status === 'DELIVERED' || res.status === 'CANCELLED') {
          this.stopSimulation(orderId);
        }
      } catch {
        this.stopSimulation(orderId);
      }
    }, this.simIntervalMs);
    // Do not prevent process exit in tests/scripts
    timer.unref();
    this.simTimers.set(orderId, timer);
  }

  private stopSimulation(orderId: string): void {
    const t = this.simTimers.get(orderId);
    if (t) {
      clearInterval(t);
      this.simTimers.delete(orderId);
    }
  }

  stopAllSimulations(): void {
    for (const timer of this.simTimers.values()) {
      clearInterval(timer);
    }
    this.simTimers.clear();
  }

  // ==================== PREFERENCE MEMORY (G2) ====================

  getPreferenceMemory(user: User): {
    favorite_restaurant: { id: string; name: string; orders_count: number } | null;
    favorite_dishes: Array<{ dish_id: string; name: string; restaurant_id: string; restaurant_name: string; times_ordered: number }>;
    total_orders: number;
  } {
    const orders = this.listOrders(user).filter((o) => o.status !== 'CANCELLED');
    const restCounts = new Map<string, { id: string; name: string; count: number }>();
    const dishCounts = new Map<
      string,
      { dish_id: string; name: string; restaurant_id: string; restaurant_name: string; count: number }
    >();

    for (const o of orders) {
      const rEntry = restCounts.get(o.restaurant_id) ?? {
        id: o.restaurant_id,
        name: o.restaurant_name,
        count: 0,
      };
      rEntry.count += 1;
      restCounts.set(o.restaurant_id, rEntry);

      for (const item of o.items) {
        const key = `${o.restaurant_id}:${item.dish_id}`;
        const dEntry = dishCounts.get(key) ?? {
          dish_id: item.dish_id,
          name: item.name,
          restaurant_id: o.restaurant_id,
          restaurant_name: o.restaurant_name,
          count: 0,
        };
        dEntry.count += item.quantity;
        dishCounts.set(key, dEntry);
      }
    }

    const topRest = Array.from(restCounts.values()).sort((a, b) => b.count - a.count)[0] ?? null;
    const topDishes = Array.from(dishCounts.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 5)
      .map((d) => ({
        dish_id: d.dish_id,
        name: d.name,
        restaurant_id: d.restaurant_id,
        restaurant_name: d.restaurant_name,
        times_ordered: d.count,
      }));

    return {
      favorite_restaurant: topRest ? { id: topRest.id, name: topRest.name, orders_count: topRest.count } : null,
      favorite_dishes: topDishes,
      total_orders: orders.length,
    };
  }

  // ==================== CHAT HISTORY ====================

  getChatHistory(userId: string): Array<{
    id: number;
    role: string;
    content: string;
    tool_calls: unknown[];
    meta: Record<string, unknown> | null;
    created_at: string;
  }> {
    const rows = this.db
      .prepare('SELECT * FROM chat_messages WHERE user_id = ? ORDER BY id ASC LIMIT 100')
      .all(userId) as Array<{
      id: number;
      role: string;
      content: string;
      tool_calls_json: string | null;
      meta_json: string | null;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      role: r.role,
      content: r.content,
      tool_calls: r.tool_calls_json ? JSON.parse(r.tool_calls_json) : [],
      meta: r.meta_json ? JSON.parse(r.meta_json) : null,
      created_at: r.created_at,
    }));
  }

  saveChatMessage(
    userId: string,
    role: 'user' | 'assistant',
    content: string,
    toolCalls?: unknown[],
    meta?: Record<string, unknown>
  ): void {
    this.db
      .prepare(
        'INSERT INTO chat_messages (user_id, role, content, tool_calls_json, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        userId,
        role,
        content,
        toolCalls ? JSON.stringify(toolCalls) : null,
        meta ? JSON.stringify(meta) : null,
        new Date().toISOString()
      );
  }

  clearChatHistory(userId: string): void {
    this.db.prepare('DELETE FROM chat_messages WHERE user_id = ?').run(userId);
  }

  // ==================== GROUP ORDERS (BONUS) ====================

  createGroupOrder(user: User, title?: string): { code: string; title: string; share_path: string; host_name: string } {
    const code = crypto.randomBytes(4).toString('hex').toUpperCase();
    const cart = this.viewCart(user);
    const now = new Date().toISOString();
    const finalTitle = title?.trim() || `${user.name}'s Group Order`;
    this.db
      .prepare(
        'INSERT INTO group_orders (code, host_user_id, title, restaurant_id, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)'
      )
      .run(code, user.id, finalTitle, cart.restaurant_id, now);
    return {
      code,
      title: finalTitle,
      share_path: `/g/${code}`,
      host_name: user.name,
    };
  }

  getGroupOrder(code: string): {
    code: string;
    title: string;
    host_name: string;
    host_diet: Diet;
    host_allergens: string[];
    city: string;
    is_active: boolean;
    cart: CartView;
  } {
    const row = this.db
      .prepare('SELECT * FROM group_orders WHERE code = ?')
      .get(code.trim().toUpperCase()) as
      | { code: string; host_user_id: string; title: string; is_active: number }
      | undefined;
    if (!row) {
      throw new ServiceError('GROUP_NOT_FOUND', `Group order "${code}" not found.`, 404);
    }
    const host = this.getUserById(row.host_user_id);
    if (!host) throw new ServiceError('GROUP_NOT_FOUND', 'Group order host not found.', 404);
    return {
      code: row.code,
      title: row.title,
      host_name: host.name,
      host_diet: host.diet,
      host_allergens: host.allergens,
      city: host.city,
      is_active: Boolean(row.is_active),
      cart: this.viewCart(host),
    };
  }

  addGroupOrderItem(code: string, friendName: string, dishId: string, quantity = 1): CartView {
    const row = this.db
      .prepare('SELECT * FROM group_orders WHERE code = ? AND is_active = 1')
      .get(code.trim().toUpperCase()) as { code: string; host_user_id: string } | undefined;
    if (!row) {
      throw new ServiceError('GROUP_NOT_FOUND', 'Group order not found or inactive.', 404);
    }
    const host = this.getUserById(row.host_user_id);
    if (!host) throw new ServiceError('GROUP_NOT_FOUND', 'Group host not found.', 404);

    // Hard guardrails still apply against host's diet & allergen profile!
    const cart = this.addToCart(host, {
      dish_id: dishId,
      quantity,
      added_by: friendName.trim() || 'Guest',
    });
    eventBus.emitUserEvent(host.id, { type: 'group_update', code: row.code, cart });
    return cart;
  }

  isDietCompatible(dish: Pick<DishView, 'veg_type' | 'jain_friendly'>, diet: Diet): boolean {
    return isDishDietCompliant(dish, diet);
  }
}
