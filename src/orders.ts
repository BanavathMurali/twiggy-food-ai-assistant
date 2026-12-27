import type { Cart, Order } from "./contracts.js";

export type ScheduledOrder = {
  id: string;
  cart_snapshot: Cart;
  placed_at: Date;
  accepted_at: Date;
  preparing_at: Date;
  out_for_delivery_at: Date;
  delivered_at: Date;
  cancelled_at: Date | null;
};

export function orderSchedule(now: number, eta: NonNullable<Cart["eta"]>, minuteMs: number) {
  const outForDelivery = Math.max(3, eta.prep_minutes);
  return {
    placed_at: new Date(now),
    accepted_at: new Date(now + minuteMs),
    preparing_at: new Date(now + 2 * minuteMs),
    out_for_delivery_at: new Date(now + outForDelivery * minuteMs),
    delivered_at: new Date(now + Math.max(eta.minutes, outForDelivery + 1) * minuteMs),
  };
}

export function orderView(order: ScheduledOrder, now: number): Order {
  const cutoff = order.cancelled_at?.getTime() ?? now;
  const timeline: Order["timeline"] = [{ status: "PLACED", at: order.placed_at.toISOString() }];
  const transitions = [
    ["ACCEPTED", order.accepted_at],
    ["PREPARING", order.preparing_at],
    ["OUT_FOR_DELIVERY", order.out_for_delivery_at],
    ["DELIVERED", order.delivered_at],
  ] as const;
  for (const [status, at] of transitions) {
    if (at.getTime() <= cutoff) timeline.push({ status, at: at.toISOString() });
  }
  if (order.cancelled_at) {
    timeline.push({ status: "CANCELLED", at: order.cancelled_at.toISOString() });
  }
  return {
    order_id: order.id,
    status: timeline[timeline.length - 1].status,
    simulated: true,
    cart: order.cart_snapshot,
    timeline,
  };
}
