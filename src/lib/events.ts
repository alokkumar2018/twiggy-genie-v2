import { EventEmitter } from 'node:events';
import type { CartView, OrderView } from '../types.js';

export type UserEventPayload =
  | { type: 'order_update'; order: OrderView }
  | { type: 'cart_update'; cart: CartView }
  | { type: 'group_update'; code: string; cart: CartView };

class EventBus {
  private emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(200);
  }

  emitUserEvent(userId: string, event: UserEventPayload): void {
    this.emitter.emit(`user:${userId}`, event);
  }

  onUserEvent(userId: string, handler: (event: UserEventPayload) => void): () => void {
    const channel = `user:${userId}`;
    this.emitter.on(channel, handler);
    return () => this.emitter.off(channel, handler);
  }

  emitOrderEvent(orderId: string, order: OrderView): void {
    this.emitter.emit(`order:${orderId}`, order);
  }

  onOrderEvent(orderId: string, handler: (order: OrderView) => void): () => void {
    const channel = `order:${orderId}`;
    this.emitter.on(channel, handler);
    return () => this.emitter.off(channel, handler);
  }
}

export const eventBus = new EventBus();
