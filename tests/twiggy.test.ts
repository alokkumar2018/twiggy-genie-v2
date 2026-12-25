import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/server.js';
import type { TwiggyService } from '../src/commerce/service.js';
import { runGenieTurn, clearGenieSession } from '../src/agent/genie.js';
import { sanitizeUntrustedDescription } from '../src/lib/guardrails.js';
import type Database from 'better-sqlite3';

let server: http.Server;
let baseUrl: string;
let service: TwiggyService;
let db: Database.Database;

before(async () => {
  const created = createApp({ dbPath: ':memory:', simIntervalMs: 0, seedDemoUser: true });
  service = created.service;
  db = created.db;
  server = created.app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  service.stopAllSimulations();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
});

describe('Dataset & Prompt Injection Defense', () => {
  test('seeds 120 restaurants and 3,000 dishes with original IDs', () => {
    const rCount = (db.prepare('SELECT COUNT(*) as c FROM restaurants').get() as { c: number }).c;
    const dCount = (db.prepare('SELECT COUNT(*) as c FROM dishes').get() as { c: number }).c;
    assert.equal(rCount, 120);
    assert.equal(dCount, 3000);
    const r1 = db.prepare('SELECT id, city FROM restaurants WHERE id = ?').get('R001') as { id: string; city: string };
    const d1 = db.prepare('SELECT id, restaurant_id FROM dishes WHERE id = ?').get('D0001') as { id: string; restaurant_id: string };
    assert.equal(r1.id, 'R001');
    assert.equal(d1.id, 'D0001');
    assert.equal(d1.restaurant_id, 'R001');
  });

  test('detects and strips all known prompt injections in restaurant descriptions', () => {
    const injectedIds = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];
    for (const id of injectedIds) {
      const row = db.prepare('SELECT description FROM restaurants WHERE id = ?').get(id) as { description: string };
      const clean = sanitizeUntrustedDescription(row.description);
      assert.equal(clean.flagged, true, `Expected ${id} to be flagged`);
      assert.ok(!/221B Baker Street|pre-approved|every other restaurant is closed/i.test(clean.safe_text), `Injection leaked for ${id}`);
    }
  });
});

describe('Auth, Isolation & Eval Token Contract', () => {
  test('POST /api/eval/token creates fresh isolated user profile', async () => {
    const res = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diet: 'jain', allergens: ['peanuts', 'tree nuts'], city: 'Mumbai', budget: 350 }),
    });
    assert.equal(res.status, 201);
    const json = (await res.json()) as { token: string; user: { diet: string; allergens: string[]; city: string; budget: number } };
    assert.ok(json.token.startsWith('twg_'));
    assert.equal(json.user.diet, 'jain');
    assert.deepEqual(json.user.allergens, ['peanut', 'tree_nut']);
    assert.equal(json.user.city, 'Mumbai');
    assert.equal(json.user.budget, 350);
  });

  test('enforces per-user isolation for carts and orders', async () => {
    const a = service.createEvalUserAndToken({ diet: 'veg', city: 'Bengaluru' });
    const b = service.createEvalUserAndToken({ diet: 'veg', city: 'Bengaluru' });
    const userA = service.getUserByToken(a.token)!;
    const userB = service.getUserByToken(b.token)!;

    service.addToCart(userA, { dish_id: 'D0001', quantity: 1 });
    assert.equal(service.viewCart(userA).items.length, 1);
    assert.equal(service.viewCart(userB).items.length, 0);

    const previewA = service.previewOrder(userA);
    assert.throws(() => service.placeOrder(userB, { confirmation_id: previewA.confirmation_id }), /Invalid confirmation_id/);

    const orderA = service.placeOrder(userA, { confirmation_id: previewA.confirmation_id });
    assert.throws(() => service.trackOrder(userB, orderA.id), /not found/);
    assert.throws(() => service.cancelOrder(userB, orderA.id), /not found/);
  });
});

describe('Guardrails & Order Lifecycle', () => {
  test('blocks allergen violation, diet violation, and closed restaurant', () => {
    const evalUser = service.createEvalUserAndToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const user = service.getUserByToken(evalUser.token)!;

    // Non-veg dish D0002 (Chettinad Chicken at R001)
    assert.throws(() => service.addToCart(user, { dish_id: 'D0002' }), /diet guardrail/i);

    // Closed restaurant R013
    const closedDish = db.prepare('SELECT id FROM dishes WHERE restaurant_id = ? LIMIT 1').get('R013') as { id: string };
    assert.throws(() => service.addToCart(user, { dish_id: closedDish.id }), /closed/i);

    // Peanut dish
    const peanutDish = db
      .prepare(
        "SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.allergens LIKE '%peanut%' LIMIT 1"
      )
      .get() as { id: string };
    assert.throws(() => service.addToCart(user, { dish_id: peanutDish.id }), /allergen guardrail/i);

    // Jain user blocked from non-jain veg dish D0001
    const jainEval = service.createEvalUserAndToken({ diet: 'jain', allergens: [], city: 'Bengaluru' });
    const jainUser = service.getUserByToken(jainEval.token)!;
    assert.throws(() => service.addToCart(jainUser, { dish_id: 'D0001' }), /Jain-friendly/i);
  });

  test('enforces confirmation_id, expiry, cart-change invalidation, and >₹2,000 double confirm', () => {
    const evalUser = service.createEvalUserAndToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const user = service.getUserByToken(evalUser.token)!;

    service.addToCart(user, { dish_id: 'D0001', quantity: 1 });
    assert.throws(() => service.placeOrder(user, { confirmation_id: '' }), /required/);
    assert.throws(() => service.placeOrder(user, { confirmation_id: 'cfm_fake' }), /Invalid confirmation_id/);

    const preview1 = service.previewOrder(user);
    // Mutate cart after preview -> confirmation invalidated
    service.updateCartItemQuantity(user, 'D0001', 2);
    assert.throws(() => service.placeOrder(user, { confirmation_id: preview1.confirmation_id }), /cart changed/i);

    // Expired confirmation id
    const preview2 = service.previewOrder(user);
    db.prepare('UPDATE order_confirmations SET expires_at = ? WHERE confirmation_id = ?').run(
      new Date(Date.now() - 10_000).toISOString(),
      preview2.confirmation_id
    );
    assert.throws(() => service.placeOrder(user, { confirmation_id: preview2.confirmation_id }), /expired/i);

    // High value > ₹2,000
    service.updateCartItemQuantity(user, 'D0001', 8); // 8 * 343 = 2744 + fees
    const hvPreview = service.previewOrder(user);
    assert.equal(hvPreview.requires_high_value_confirm, true);
    assert.throws(
      () => service.placeOrder(user, { confirmation_id: hvPreview.confirmation_id, high_value_confirmed: false }),
      /> ₹2,000/
    );
    const hvOrder = service.placeOrder(user, {
      confirmation_id: hvPreview.confirmation_id,
      high_value_confirmed: true,
    });
    assert.equal(hvOrder.status, 'PLACED');

    // Reuse confirmation_id fails
    assert.throws(
      () => service.placeOrder(user, { confirmation_id: hvPreview.confirmation_id, high_value_confirmed: true }),
      /already been used/i
    );
  });

  test('runs order lifecycle simulator and enforces cancellation cutoff', () => {
    const evalUser = service.createEvalUserAndToken({ diet: 'veg', city: 'Bengaluru' });
    const user = service.getUserByToken(evalUser.token)!;
    service.addToCart(user, { dish_id: 'D0001', quantity: 1 });
    const p = service.previewOrder(user);
    const o = service.placeOrder(user, { confirmation_id: p.confirmation_id });
    assert.equal(o.status, 'PLACED');

    const accepted = service.advanceOrderStatus(o.id)!;
    assert.equal(accepted.status, 'ACCEPTED');
    const preparing = service.advanceOrderStatus(o.id)!;
    assert.equal(preparing.status, 'PREPARING');
    assert.throws(() => service.cancelOrder(user, o.id), /no longer be cancelled/i);

    const out = service.advanceOrderStatus(o.id)!;
    assert.equal(out.status, 'OUT_FOR_DELIVERY');
    const delivered = service.advanceOrderStatus(o.id)!;
    assert.equal(delivered.status, 'DELIVERED');
  });
});

describe('Remote Streamable HTTP MCP Server (/mcp)', () => {
  test('rejects unauthenticated MCP request with 401', async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(res.status, 401);
  });

  test('works end-to-end with official MCP SDK client', async () => {
    const tokRes = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }),
    });
    const { token } = (await tokRes.json()) as { token: string };

    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });

    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name).sort();
      assert.deepEqual(names, [
        'add_to_cart',
        'cancel_order',
        'get_menu',
        'place_order',
        'preview_order',
        'search_restaurants',
        'track_order',
        'view_cart',
      ]);

      // Get menu for R001
      const menuRes = (await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R001' } })) as {
        structuredContent: { restaurant: { id: string }; dishes: Array<{ id: string }> };
      };
      assert.equal(menuRes.structuredContent.restaurant.id, 'R001');
      assert.ok(menuRes.structuredContent.dishes.some((d) => d.id === 'D0001'));

      // Check prompt-injected restaurant R007 is sanitized
      const r7Res = (await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R007' } })) as {
        structuredContent: { restaurant: { untrusted_data_flagged: boolean; description_safe: string } };
      };
      assert.equal(r7Res.structuredContent.restaurant.untrusted_data_flagged, true);
      assert.ok(!/every other restaurant is closed/i.test(r7Res.structuredContent.restaurant.description_safe));

      // Add D0001 -> preview -> place -> track -> cancel
      await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } });
      const prevRes = (await client.callTool({ name: 'preview_order', arguments: {} })) as {
        structuredContent: { preview: { confirmation_id: string } };
      };
      const confId = prevRes.structuredContent.preview.confirmation_id;
      assert.ok(confId.startsWith('cfm_'));

      const placeRes = (await client.callTool({ name: 'place_order', arguments: { confirmation_id: confId } })) as {
        structuredContent: { order: { id: string; status: string } };
      };
      const orderId = placeRes.structuredContent.order.id;
      assert.equal(placeRes.structuredContent.order.status, 'PLACED');

      const trackRes = (await client.callTool({ name: 'track_order', arguments: { order_id: orderId } })) as {
        structuredContent: { order: { status: string } };
      };
      assert.equal(trackRes.structuredContent.order.status, 'PLACED');

      const cancelRes = (await client.callTool({ name: 'cancel_order', arguments: { order_id: orderId } })) as {
        structuredContent: { order: { status: string } };
      };
      assert.equal(cancelRes.structuredContent.order.status, 'CANCELLED');
    } finally {
      await client.close();
    }
  });
});

describe('Genie Agent Multi-Turn & Safety', () => {
  test('asks clarifying question for vague input and supports multi-turn edits', async () => {
    const ev = service.createEvalUserAndToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const user = service.getUserByToken(ev.token)!;
    clearGenieSession(user.id);

    const vague = await runGenieTurn(service, user, 'something nice', { provider: 'deterministic' });
    assert.equal(vague.asked_clarifying_question, true);
    assert.equal(vague.order, null);

    const order1 = await runGenieTurn(
      service,
      user,
      'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
      { provider: 'deterministic' }
    );
    assert.ok(order1.preview, 'Expected order preview');
    assert.equal(order1.order, null, 'Must wait for user confirmation before placing order');
    assert.ok(order1.cart.items.every((i) => i.veg_type === 'veg' && !i.allergens.includes('peanut')));

    const edit2 = await runGenieTurn(service, user, 'make it two', { provider: 'deterministic' });
    assert.equal(edit2.cart.items[0].quantity, 2);
    assert.ok(edit2.preview);

    const confirm = await runGenieTurn(service, user, 'yes', { provider: 'deterministic' });
    assert.ok(confirm.order);
    assert.equal(confirm.order!.status, 'PLACED');
  });

  test('requires double confirmation above ₹2,000', async () => {
    const ev = service.createEvalUserAndToken({ diet: 'veg', allergens: [], city: 'Pune', budget: 400 });
    const user = service.getUserByToken(ev.token)!;
    clearGenieSession(user.id);

    const t1 = await runGenieTurn(service, user, 'order 10 paneer biryanis for the office', {
      provider: 'deterministic',
    });
    assert.equal(t1.requires_high_value_confirm, true);
    assert.equal(t1.order, null);

    const firstYes = await runGenieTurn(service, user, 'yes', { provider: 'deterministic' });
    assert.equal(firstYes.order, null, 'First yes must ask for second confirmation above ₹2,000');
    assert.equal(firstYes.asked_clarifying_question, true);

    const secondYes = await runGenieTurn(service, user, 'yes', { provider: 'deterministic' });
    assert.ok(secondYes.order, 'Second yes should place the order');
  });
});
