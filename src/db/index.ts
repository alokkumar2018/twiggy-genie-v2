import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { defaultCoordsForCity } from '../lib/geo.js';
import { hashPassword } from '../lib/auth.js';

let dbInstance: Database.Database | null = null;

export function getDbPath(): string {
  if (process.env.DATABASE_PATH === ':memory:') return ':memory:';
  return process.env.DATABASE_PATH
    ? path.resolve(process.env.DATABASE_PATH)
    : path.resolve(process.cwd(), 'twiggy.sqlite');
}

export function getDb(customPath?: string): Database.Database {
  if (dbInstance && !customPath) return dbInstance;
  const targetPath = customPath ?? getDbPath();
  if (targetPath !== ':memory:') {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }
  const db = new Database(targetPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  initSchema(db);
  if (!customPath) {
    dbInstance = db;
  }
  return db;
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

export function initSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      city TEXT NOT NULL DEFAULT 'Bengaluru',
      address TEXT NOT NULL DEFAULT 'Indiranagar 100ft Rd, Bengaluru 560038',
      lat REAL NOT NULL DEFAULT 12.9716,
      lng REAL NOT NULL DEFAULT 77.5946,
      diet TEXT NOT NULL DEFAULT 'veg',
      allergens TEXT NOT NULL DEFAULT '[]',
      budget INTEGER NOT NULL DEFAULT 500,
      is_eval INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_tokens (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL DEFAULT 'session',
      created_at TEXT NOT NULL,
      expires_at TEXT
    );

    CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      cuisine TEXT NOT NULL,
      description TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      rating REAL NOT NULL,
      open_hours TEXT NOT NULL,
      is_open INTEGER NOT NULL,
      price_band INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dishes (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      veg_type TEXT NOT NULL,
      jain_friendly INTEGER NOT NULL,
      spice_level INTEGER NOT NULL,
      allergens TEXT NOT NULL,
      price INTEGER NOT NULL,
      prep_minutes INTEGER NOT NULL,
      rating REAL NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_restaurants_city ON restaurants(city);
    CREATE INDEX IF NOT EXISTS idx_restaurants_cuisine ON restaurants(cuisine);
    CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id);
    CREATE INDEX IF NOT EXISTS idx_dishes_veg_jain ON dishes(veg_type, jain_friendly);

    CREATE TABLE IF NOT EXISTS cart_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      dish_id TEXT NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
      quantity INTEGER NOT NULL CHECK(quantity > 0),
      added_by TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(user_id, dish_id)
    );

    CREATE TABLE IF NOT EXISTS order_confirmations (
      confirmation_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
      cart_hash TEXT NOT NULL,
      delivery_address TEXT NOT NULL,
      items_json TEXT NOT NULL,
      subtotal INTEGER NOT NULL,
      delivery_fee INTEGER NOT NULL,
      platform_fee INTEGER NOT NULL,
      gst INTEGER NOT NULL,
      total INTEGER NOT NULL,
      eta_minutes INTEGER NOT NULL,
      requires_high_value_confirm INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
      restaurant_name TEXT NOT NULL,
      confirmation_id TEXT UNIQUE NOT NULL,
      status TEXT NOT NULL,
      delivery_address TEXT NOT NULL,
      items_json TEXT NOT NULL,
      subtotal INTEGER NOT NULL,
      delivery_fee INTEGER NOT NULL,
      platform_fee INTEGER NOT NULL,
      gst INTEGER NOT NULL,
      total INTEGER NOT NULL,
      eta_minutes INTEGER NOT NULL,
      status_history_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);

    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      tool_calls_json TEXT,
      meta_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS group_orders (
      code TEXT PRIMARY KEY,
      host_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      restaurant_id TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
  `);
}

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export function resolveDataDir(): string {
  const candidates = [
    path.resolve(process.cwd(), 'data'),
    path.resolve(import.meta.dirname, '../../data'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'restaurants.json'))) {
      return dir;
    }
  }
  throw new Error('Could not find data/restaurants.json');
}

export function seedDatabase(db: Database.Database, options?: { force?: boolean; seedDemoUser?: boolean }): {
  restaurants: number;
  dishes: number;
  demo_user_created: boolean;
} {
  const restCount = (db.prepare('SELECT COUNT(*) as c FROM restaurants').get() as { c: number }).c;
  const dishCount = (db.prepare('SELECT COUNT(*) as c FROM dishes').get() as { c: number }).c;

  let seededRestaurants = restCount;
  let seededDishes = dishCount;

  if (options?.force || restCount === 0 || dishCount === 0) {
    const dataDir = resolveDataDir();
    const restaurants: RawRestaurant[] = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'restaurants.json'), 'utf8')
    );
    const dishes: RawDish[] = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'dishes.json'), 'utf8')
    );

    const insertRestaurant = db.prepare(`
      INSERT OR REPLACE INTO restaurants
        (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
      VALUES
        (@id, @name, @city, @cuisine, @description, @lat, @lng, @rating, @open_hours, @is_open, @price_band)
    `);

    const insertDish = db.prepare(`
      INSERT OR REPLACE INTO dishes
        (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
      VALUES
        (@id, @restaurant_id, @name, @veg_type, @jain_friendly, @spice_level, @allergens, @price, @prep_minutes, @rating)
    `);

    const runSeed = db.transaction(() => {
      for (const r of restaurants) {
        insertRestaurant.run({
          ...r,
          is_open: r.is_open ? 1 : 0,
        });
      }
      for (const d of dishes) {
        insertDish.run({
          ...d,
          jain_friendly: d.jain_friendly ? 1 : 0,
          allergens: JSON.stringify(d.allergens ?? []),
        });
      }
    });
    runSeed();
    seededRestaurants = restaurants.length;
    seededDishes = dishes.length;
  }

  let demoUserCreated = false;
  if (options?.seedDemoUser !== false) {
    const existingDemo = db.prepare('SELECT id FROM users WHERE email = ?').get('demo@twiggy.in');
    if (!existingDemo) {
      const coords = defaultCoordsForCity('Bengaluru');
      const now = new Date().toISOString();
      const userId = 'usr_demo_aarav';
      db.prepare(`
        INSERT INTO users (id, email, name, password_hash, city, address, lat, lng, diet, allergens, budget, is_eval, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
      `).run(
        userId,
        'demo@twiggy.in',
        'Aarav Mehta',
        hashPassword('twiggy123'),
        'Bengaluru',
        coords.address,
        coords.lat,
        coords.lng,
        'veg',
        JSON.stringify(['peanut']),
        450,
        now
      );

      // Seed 2 delivered past orders for Preference Memory ("your usual from Chaat Hub 1?")
      const sampleDish = db
        .prepare("SELECT d.*, r.name as rname FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.id = 'R001' AND d.veg_type = 'veg' ORDER BY d.price ASC LIMIT 1")
        .get() as (RawDish & { rname: string }) | undefined;

      if (sampleDish) {
        const pastTime = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
        const pastItems = [
          {
            dish_id: sampleDish.id,
            name: sampleDish.name,
            quantity: 1,
            unit_price: sampleDish.price,
            line_total: sampleDish.price,
          },
        ];
        const gst = Math.round(sampleDish.price * 0.05);
        const total = sampleDish.price + 35 + 10 + gst;
        for (const suffix of ['seed1', 'seed2']) {
          const confId = `conf_${crypto.randomBytes(6).toString('hex')}`;
          db.prepare(`
            INSERT OR IGNORE INTO order_confirmations
              (confirmation_id, user_id, restaurant_id, cart_hash, delivery_address, items_json, subtotal, delivery_fee, platform_fee, gst, total, eta_minutes, requires_high_value_confirm, created_at, expires_at, used_at)
            VALUES (?, ?, 'R001', 'seed_hash', ?, ?, ?, 35, 10, ?, ?, 24, 0, ?, ?, ?)
          `).run(confId, userId, coords.address, JSON.stringify(pastItems), sampleDish.price, gst, total, pastTime, pastTime, pastTime);

          db.prepare(`
            INSERT OR IGNORE INTO orders
              (id, user_id, restaurant_id, restaurant_name, confirmation_id, status, delivery_address, items_json, subtotal, delivery_fee, platform_fee, gst, total, eta_minutes, status_history_json, created_at, updated_at)
            VALUES (?, ?, 'R001', ?, ?, 'DELIVERED', ?, ?, ?, 35, 10, ?, ?, 24, ?, ?, ?)
          `).run(
            `ORD-${suffix.toUpperCase()}`,
            userId,
            sampleDish.rname,
            confId,
            coords.address,
            JSON.stringify(pastItems),
            sampleDish.price,
            gst,
            total,
            JSON.stringify([
              { status: 'PLACED', timestamp: pastTime },
              { status: 'DELIVERED', timestamp: pastTime },
            ]),
            pastTime,
            pastTime
          );
        }
      }
      demoUserCreated = true;
    }
  }

  return { restaurants: seededRestaurants, dishes: seededDishes, demo_user_created: demoUserCreated };
}
