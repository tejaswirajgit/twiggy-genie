// Order-status simulator. Status is a pure function of time since placement, so it needs no worker,
// cannot drift, and works on serverless. Kitchen and travel time run 20x faster than real life.

export type OrderStatus = 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
export type OrderClock = { placed_at: Date | string; prep_minutes: number; travel_minutes: number; cancelled_at?: Date | string | null };

const SPEED = 20;
const ACCEPTED_AFTER_MS = 20_000;
const PREPARING_AFTER_MS = 45_000; // until here the user can still cancel

export function timeline(o: OrderClock): { status: OrderStatus; at: number }[] {
  const placed = new Date(o.placed_at).getTime();
  const preparing = placed + PREPARING_AFTER_MS;
  const out = preparing + (o.prep_minutes * 60_000) / SPEED;
  return [
    { status: 'PLACED', at: placed },
    { status: 'ACCEPTED', at: placed + ACCEPTED_AFTER_MS },
    { status: 'PREPARING', at: preparing },
    { status: 'OUT_FOR_DELIVERY', at: out },
    { status: 'DELIVERED', at: out + (o.travel_minutes * 60_000) / SPEED },
  ];
}

export function statusAt(o: OrderClock, now = Date.now()): OrderStatus {
  if (o.cancelled_at) return 'CANCELLED';
  return timeline(o).filter((s) => s.at <= now).at(-1)?.status ?? 'PLACED';
}

export const canCancel = (s: OrderStatus) => s === 'PLACED' || s === 'ACCEPTED';
