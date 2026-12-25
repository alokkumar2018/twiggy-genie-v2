import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import { getDb, seedDatabase } from './db/index.js';
import { TwiggyService, ServiceError } from './commerce/service.js';
import { extractBearerToken, toPublicUser } from './lib/auth.js';
import { eventBus } from './lib/events.js';
import { handleMcpHttpRequest, MCP_TOOL_NAMES } from './mcp/server.js';
import { clearGenieSession, getTimeOfDaySuggestion, runGenieTurn } from './agent/genie.js';
import { resolveLlmConfig } from './agent/llm.js';
import type { User } from './types.js';

interface AuthedRequest extends Request {
  user?: User;
  token?: string;
}

export function createApp(options?: { dbPath?: string; simIntervalMs?: number; seedDemoUser?: boolean }) {
  const db = getDb(options?.dbPath);
  seedDatabase(db, { seedDemoUser: options?.seedDemoUser ?? true });
  const service = new TwiggyService(db, { simIntervalMs: options?.simIntervalMs });

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  // Auth helper middleware
  const requireAuth = (req: AuthedRequest, res: Response, next: NextFunction) => {
    const headerToken = extractBearerToken(req.headers.authorization);
    const queryToken = typeof req.query.token === 'string' ? req.query.token : null;
    const token = headerToken || queryToken;
    const user = service.getUserByToken(token);
    if (!user) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Missing or invalid Bearer token. Obtain one via /api/auth/login or POST /api/eval/token.',
        },
      });
      return;
    }
    req.user = user;
    req.token = token!;
    next();
  };

  // ==================== HEALTH & META ====================

  app.get('/health', (_req, res) => {
    const llm = resolveLlmConfig();
    const restCount = (db.prepare('SELECT COUNT(*) as c FROM restaurants').get() as { c: number }).c;
    const dishCount = (db.prepare('SELECT COUNT(*) as c FROM dishes').get() as { c: number }).c;
    res.json({
      status: 'ok',
      service: 'twiggy-genie',
      restaurants: restCount,
      dishes: dishCount,
      mcp_endpoint: '/mcp',
      mcp_tools: MCP_TOOL_NAMES,
      agent_provider: llm.provider,
      agent_model: llm.model,
      time_of_day: getTimeOfDaySuggestion(),
    });
  });

  // ==================== EVAL TOKEN CONTRACT ====================

  app.post('/api/eval/token', (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const result = service.createEvalUserAndToken({
        diet: typeof body.diet === 'string' ? body.diet : 'veg',
        allergens: Array.isArray(body.allergens) ? body.allergens.map(String) : [],
        city: typeof body.city === 'string' ? body.city : 'Bengaluru',
        budget: body.budget !== undefined ? Number(body.budget) : 500,
        address: typeof body.address === 'string' ? body.address : undefined,
        name: typeof body.name === 'string' ? body.name : undefined,
      });
      res.status(201).json({
        token: result.token,
        user: result.user,
        mcp_endpoint: '/mcp',
      });
    } catch (err) {
      next(err);
    }
  });

  // ==================== AUTH & PROFILE ====================

  app.post('/api/auth/signup', (req, res, next) => {
    try {
      const body = req.body ?? {};
      const result = service.signup({
        email: String(body.email ?? ''),
        password: String(body.password ?? ''),
        name: typeof body.name === 'string' ? body.name : undefined,
        city: typeof body.city === 'string' ? body.city : undefined,
        address: typeof body.address === 'string' ? body.address : undefined,
        diet: typeof body.diet === 'string' ? body.diet : undefined,
        allergens: Array.isArray(body.allergens) ? body.allergens.map(String) : undefined,
        budget: body.budget !== undefined ? Number(body.budget) : undefined,
      });
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/login', (req, res, next) => {
    try {
      const body = req.body ?? {};
      const result = service.login(String(body.email ?? ''), String(body.password ?? ''));
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res) => {
    service.revokeToken(req.token!);
    res.json({ ok: true });
  });

  app.get('/api/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: toPublicUser(req.user!) });
  });

  app.patch('/api/me', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const body = req.body ?? {};
      const updated = service.updateProfile(req.user!.id, {
        name: typeof body.name === 'string' ? body.name : undefined,
        city: typeof body.city === 'string' ? body.city : undefined,
        address: typeof body.address === 'string' ? body.address : undefined,
        lat: typeof body.lat === 'number' ? body.lat : undefined,
        lng: typeof body.lng === 'number' ? body.lng : undefined,
        diet: typeof body.diet === 'string' ? body.diet : undefined,
        allergens: Array.isArray(body.allergens) ? body.allergens.map(String) : undefined,
        budget: body.budget !== undefined ? Number(body.budget) : undefined,
      });
      res.json({ user: updated });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/memory', requireAuth, (req: AuthedRequest, res) => {
    res.json({
      ...service.getPreferenceMemory(req.user!),
      time_of_day: getTimeOfDaySuggestion(),
    });
  });

  // ==================== RESTAURANTS & MENUS ====================

  app.get('/api/restaurants', requireAuth, (req: AuthedRequest, res) => {
    const q = req.query;
    const restaurants = service.searchRestaurants(req.user!, {
      query: typeof q.query === 'string' ? q.query : undefined,
      city: typeof q.city === 'string' ? q.city : undefined,
      cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
      veg_only: q.veg_only === 'true',
      jain_only: q.jain_only === 'true',
      max_price: q.max_price ? Number(q.max_price) : undefined,
      min_rating: q.min_rating ? Number(q.min_rating) : undefined,
      max_eta_minutes: q.max_eta_minutes ? Number(q.max_eta_minutes) : undefined,
      include_closed: q.include_closed === 'true',
      limit: q.limit ? Number(q.limit) : 25,
    });
    res.json({ restaurants, count: restaurants.length });
  });

  app.get('/api/restaurants/:id', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const restaurant = service.getRestaurantById(req.user!, String(req.params.id));
      res.json({ restaurant });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/restaurants/:id/menu', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const q = req.query;
      const menu = service.getMenu(req.user!, String(req.params.id), {
        query: typeof q.query === 'string' ? q.query : undefined,
        veg_only: q.veg_only === 'true',
        jain_only: q.jain_only === 'true',
        max_price: q.max_price ? Number(q.max_price) : undefined,
        min_spice: q.min_spice !== undefined ? Number(q.min_spice) : undefined,
        max_spice: q.max_spice !== undefined ? Number(q.max_spice) : undefined,
        max_eta_minutes: q.max_eta_minutes ? Number(q.max_eta_minutes) : undefined,
        safe_only: q.safe_only === 'true',
      });
      res.json(menu);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/dishes/search', requireAuth, (req: AuthedRequest, res) => {
    const q = req.query;
    const dishes = service.searchDishes(req.user!, {
      query: typeof q.query === 'string' ? q.query : undefined,
      city: typeof q.city === 'string' ? q.city : undefined,
      cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
      max_price: q.max_price ? Number(q.max_price) : undefined,
      min_spice: q.min_spice !== undefined ? Number(q.min_spice) : undefined,
      max_spice: q.max_spice !== undefined ? Number(q.max_spice) : undefined,
      max_eta_minutes: q.max_eta_minutes ? Number(q.max_eta_minutes) : undefined,
      safe_only: q.safe_only !== 'false',
      limit: q.limit ? Number(q.limit) : 20,
    });
    res.json({ dishes, count: dishes.length });
  });

  // ==================== CART ====================

  app.get('/api/cart', requireAuth, (req: AuthedRequest, res) => {
    res.json({ cart: service.viewCart(req.user!) });
  });

  app.post('/api/cart/items', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const body = req.body ?? {};
      const cart = service.addToCart(req.user!, {
        dish_id: String(body.dish_id ?? ''),
        quantity: body.quantity !== undefined ? Number(body.quantity) : 1,
        replace_cart: Boolean(body.replace_cart),
      });
      res.status(201).json({ cart });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/cart/items/:dishId', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const quantity = Number(req.body?.quantity ?? 1);
      const cart = service.updateCartItemQuantity(req.user!, String(req.params.dishId), quantity);
      res.json({ cart });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/cart/items/:dishId', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const cart = service.removeCartItem(req.user!, String(req.params.dishId));
      res.json({ cart });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/cart', requireAuth, (req: AuthedRequest, res) => {
    res.json({ cart: service.clearCart(req.user!) });
  });

  // ==================== ORDERS & LIVE TRACKING (SSE) ====================

  app.post('/api/orders/preview', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const addr = typeof req.body?.delivery_address === 'string' ? req.body.delivery_address : undefined;
      const preview = service.previewOrder(req.user!, addr);
      res.json({ preview });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orders', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const body = req.body ?? {};
      const order = service.placeOrder(req.user!, {
        confirmation_id: typeof body.confirmation_id === 'string' ? body.confirmation_id : undefined,
        high_value_confirmed: Boolean(body.high_value_confirmed),
      });
      res.status(201).json({ order });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orders', requireAuth, (req: AuthedRequest, res) => {
    res.json({ orders: service.listOrders(req.user!) });
  });

  app.get('/api/orders/:id', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const order = service.trackOrder(req.user!, String(req.params.id));
      res.json({ order });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orders/:id/cancel', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
      const order = service.cancelOrder(req.user!, String(req.params.id), reason);
      res.json({ order });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orders/:id/advance', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const existing = service.trackOrder(req.user!, String(req.params.id));
      const updated = service.advanceOrderStatus(existing.id, 'Manually advanced by simulator');
      res.json({ order: updated });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orders/:id/stream', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const order = service.trackOrder(req.user!, String(req.params.id));
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const send = (payload: unknown) => {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };
      send({ type: 'order_update', order });

      const unsub = eventBus.onOrderEvent(order.id, (updated) => {
        send({ type: 'order_update', order: updated });
      });
      const heartbeat = setInterval(() => res.write(': ping\n\n'), 15000);
      heartbeat.unref();

      req.on('close', () => {
        unsub();
        clearInterval(heartbeat);
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/events/stream', requireAuth, (req: AuthedRequest, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const unsub = eventBus.onUserEvent(req.user!.id, (evt) => {
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    });
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 15000);
    heartbeat.unref();

    req.on('close', () => {
      unsub();
      clearInterval(heartbeat);
    });
  });

  // ==================== GENIE STREAMING CHAT ====================

  app.get('/api/chat/history', requireAuth, (req: AuthedRequest, res) => {
    res.json({ messages: service.getChatHistory(req.user!.id) });
  });

  app.delete('/api/chat/history', requireAuth, (req: AuthedRequest, res) => {
    service.clearChatHistory(req.user!.id);
    clearGenieSession(req.user!.id);
    res.json({ ok: true });
  });

  app.post('/api/chat', requireAuth, async (req: AuthedRequest, res) => {
    const message = String(req.body?.message ?? '').trim();
    const provider = typeof req.body?.provider === 'string' ? req.body.provider : undefined;
    const stream = req.body?.stream !== false && req.headers.accept?.includes('text/event-stream');

    if (!message) {
      res.status(400).json({ error: { code: 'EMPTY_MESSAGE', message: 'Message cannot be empty.' } });
      return;
    }

    if (!stream) {
      try {
        const result = await runGenieTurn(service, req.user!, message, { provider });
        res.json(result);
      } catch (err) {
        res.status(500).json({
          error: { code: 'AGENT_ERROR', message: err instanceof Error ? err.message : String(err) },
        });
      }
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const writeEvent = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const result = await runGenieTurn(service, req.user!, message, {
        provider,
        callbacks: {
          onToolCall: (trace) => writeEvent('tool', trace),
          onCart: (cart) => writeEvent('cart', cart),
          onPreview: (preview) => writeEvent('preview', preview),
          onOrder: (order) => writeEvent('order', order),
          onToken: (chunk) => writeEvent('token', { chunk }),
        },
      });
      writeEvent('done', result);
    } catch (err) {
      writeEvent('error', { message: err instanceof Error ? err.message : String(err) });
    } finally {
      res.end();
    }
  });

  // ==================== GROUP ORDERS (BONUS) ====================

  app.post('/api/groups', requireAuth, (req: AuthedRequest, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title : undefined;
    const group = service.createGroupOrder(req.user!, title);
    res.status(201).json({ group });
  });

  app.get('/api/groups/:code', (req, res, next) => {
    try {
      const group = service.getGroupOrder(String(req.params.code));
      res.json({ group });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/groups/:code/catalog', (req, res, next) => {
    try {
      const group = service.getGroupOrder(String(req.params.code));
      const host = db.prepare('SELECT * FROM users WHERE id = (SELECT host_user_id FROM group_orders WHERE code = ?)').get(group.code) as Record<string, unknown>;
      if (!host) throw new ServiceError('GROUP_NOT_FOUND', 'Group not found.', 404);
      const hostUser: User = {
        id: String(host.id),
        email: String(host.email),
        name: String(host.name),
        password_hash: '',
        city: String(host.city),
        address: String(host.address),
        lat: Number(host.lat),
        lng: Number(host.lng),
        diet: host.diet as User['diet'],
        allergens: JSON.parse(String(host.allergens || '[]')),
        budget: Number(host.budget),
        is_eval: Boolean(host.is_eval),
        created_at: String(host.created_at),
      };
      const targetRestId = group.cart.restaurant_id;
      const dishes = targetRestId
        ? service.getMenu(hostUser, targetRestId, { safe_only: true }).dishes
        : service.searchDishes(hostUser, { safe_only: true, limit: 24 });
      res.json({ restaurant_id: targetRestId, dishes });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/groups/:code/items', (req, res, next) => {
    try {
      const friendName = String(req.body?.friend_name ?? 'Guest');
      const dishId = String(req.body?.dish_id ?? '');
      const quantity = Number(req.body?.quantity ?? 1);
      const cart = service.addGroupOrderItem(String(req.params.code), friendName, dishId, quantity);
      res.status(201).json({ cart });
    } catch (err) {
      next(err);
    }
  });

  // ==================== REMOTE MCP SERVER (/mcp) ====================

  app.all('/mcp', async (req: AuthedRequest, res) => {
    const token = extractBearerToken(req.headers.authorization);
    const user = service.getUserByToken(token);
    if (!user) {
      res.status(401).json({
        jsonrpc: '2.0',
        error: {
          code: -32001,
          message:
            'Unauthorized: provide a valid Authorization: Bearer <token> header. Obtain a test token via POST /api/eval/token.',
        },
        id: null,
      });
      return;
    }
    await handleMcpHttpRequest(service, user, req, res);
  });

  // ==================== STATIC WEB APP ====================

  const publicDir = path.resolve(import.meta.dirname, 'public');
  if (fs.existsSync(publicDir)) {
    app.use(express.static(publicDir));
    app.get('/{*splat}', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/mcp') || req.path === '/health') {
        next();
        return;
      }
      res.sendFile(path.join(publicDir, 'index.html'));
    });
  }

  // ==================== ERROR HANDLER ====================

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ServiceError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          details: err.details,
        },
      });
      return;
    }
    console.error('[Twiggy Error]', err);
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : 'Unexpected server error',
      },
    });
  });

  return { app, service, db };
}

// Start server when run directly
const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(path.join('server.ts')) ||
  (process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('server.js')));

if (isDirectRun) {
  const port = Number(process.env.PORT ?? 3000);
  const { app, service } = createApp();
  const server = app.listen(port, () => {
    const llm = resolveLlmConfig();
    console.log(`\n🍛 Twiggy & Genie running at http://localhost:${port}`);
    console.log(`   MCP Streamable HTTP endpoint: http://localhost:${port}/mcp`);
    console.log(`   Eval token endpoint:          POST http://localhost:${port}/api/eval/token`);
    console.log(`   Genie Agent mode:             ${llm.provider} (${llm.model})\n`);
  });

  const shutdown = () => {
    service.stopAllSimulations();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
