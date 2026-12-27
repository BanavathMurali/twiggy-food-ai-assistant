import { ArrowRight, Check, CircleAlert, Clock3, Minus, Plus, Route, ShieldCheck, ShoppingBag, X } from "lucide-react";
import type { Cart, Order } from "../../src/contracts";
import type { Review } from "../../src/genie/contracts";

export const rupees = (price: number) => `₹${price.toLocaleString("en-IN")}`;
const states = [
  ["PLACED", "Order placed"],
  ["ACCEPTED", "Accepted"],
  ["PREPARING", "Preparing"],
  ["OUT_FOR_DELIVERY", "Out for delivery"],
  ["DELIVERED", "Delivered"],
] as const;

export function CartPane({
  view, cart, order, review, disabled, error, onQuantity, onPreview, onApprove, onCancel,
}: {
  view: "cart" | "orders";
  cart: Cart | null;
  order: Order | null;
  review: Review | null;
  disabled: boolean;
  error: string;
  onQuantity: (id: string, quantity: number) => void;
  onPreview: () => void;
  onApprove: () => void;
  onCancel: (id: string) => void;
}) {
  const count = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  return <aside className="cart-pane" aria-label="Cart and order tracking">
    {error && <p className="form-error" role="alert">{error}</p>}
    {view === "cart" ? <section className="order-panel" aria-label="Cart summary">
      <div className="cart-topline">
        <div className="section-icon"><ShoppingBag size={18} /></div>
        <h2>Your cart</h2>
        <span className="cart-count">{count} {count === 1 ? "item" : "items"}</span>
      </div>
      {cart?.items.length ? <div className="cart-filled">
        <p className="restaurant-caption">{cart.restaurant_name}</p>
        <ul className="cart-items">
          {cart.items.map((item) => <li key={item.dish_id} className="cart-item">
            <span className={`diet-dot ${item.veg_type}`} aria-label={item.veg_type} />
            <div className="cart-item-main">
              <strong>{item.name}</strong>
              <span>{rupees(item.unit_price)} each · {item.dish_id}</span>
              {item.allergens.length > 0 && <span>Declared allergens · {item.allergens.map((tag) => tag.replace("_", " ")).join(", ")}</span>}
              <div className="quantity">
                <button type="button" aria-label={`Decrease ${item.name} quantity`} disabled={disabled}
                  onClick={() => onQuantity(item.dish_id, item.quantity - 1)}><Minus size={13} /></button>
                <span>{item.quantity}</span>
                <button type="button" aria-label={`Increase ${item.name} quantity`} disabled={disabled || item.quantity === 99}
                  onClick={() => onQuantity(item.dish_id, item.quantity + 1)}><Plus size={13} /></button>
              </div>
            </div>
            <strong className="line-total">{rupees(item.line_total)}</strong>
          </li>)}
        </ul>
        <div className="cart-total"><span>Total</span><strong>{rupees(cart.total)}</strong></div>
        {cart.budget !== null && <p className="budget-line">
          {rupees(Math.abs(cart.budget - cart.total))} {cart.budget >= cart.total ? "left in budget" : "over budget"}
        </p>}
        {cart.eta && <div className="eta">
          <div className="eta-head"><Clock3 size={16} /><strong>{cart.eta.minutes} min estimated</strong></div>
          <dl className="eta-parts">
            <div><dt>Prep</dt><dd>{cart.eta.prep_minutes} min</dd></div>
            <div><dt>Travel</dt><dd>{cart.eta.travel_minutes} min</dd></div>
          </dl>
        <span>{cart.eta.basis === "delivery_point" ? "From your delivery pin" : "City-based estimate"} · {cart.eta.distance_km.toFixed(2)} km</span>
        </div>}
        {review && <div className={`review-state ${review.stage === "reconfirm" ? "review-alert" : ""}`}>
          {review.stage === "reconfirm" ? <CircleAlert size={17} /> : <Check size={16} />}
          <div><strong>{review.stage === "reconfirm" ? "Second approval required" : "Preview ready"}</strong>
            <span>{review.stage === "reconfirm" ? "Review the amount again before placing." : "Confirm these items and quantities."}</span></div>
        </div>}
        <button className="button primary checkout-button" disabled={disabled} onClick={review ? onApprove : onPreview}>
          {review
            ? review.stage === "reconfirm" ? `Confirm again · ${rupees(review.cart.total)}` : `Place order · ${rupees(review.cart.total)}`
            : "Preview order"} <ArrowRight size={17} />
        </button>
        <p className="checkout-note"><ShieldCheck size={14} /> Simulated checkout</p>
      </div> : <div className="cart-empty">
        <div className="empty-dish"><ShoppingBag size={29} strokeWidth={1.4} /></div>
        <strong>Your cart is empty</strong>
        <p>Add a dish from Discover or ask Genie to help you choose.</p>
      </div>}
    </section> : <section className="order-panel tracking" aria-label="Order tracking">
      <div className="cart-topline"><span className="section-icon"><Route size={18} /></span><h3>Order tracking</h3></div>
      {order ? <Tracking order={order} disabled={disabled} onCancel={onCancel} />
        : <p className="muted">After checkout, follow your order here from the kitchen to delivery.</p>}
    </section>}
  </aside>;
}

function Tracking({ order, disabled, onCancel }: { order: Order; disabled: boolean; onCancel: (id: string) => void }) {
  const cancelled = order.status === "CANCELLED";
  const canCancel = order.status === "PLACED" || order.status === "ACCEPTED";
  return <div className="tracking-content">
    <div className="receipt-info">
      <div><strong title={order.order_id}>Order {order.order_id.slice(0, 8).toUpperCase()}</strong>
        <span>{order.cart.restaurant_name} · {rupees(order.cart.total)}</span></div>
      <span className="simulation-tag">Simulated</span>
    </div>
    <ol className="timeline">
      {states.filter(([key]) => !cancelled || order.timeline.some((entry) => entry.status === key)).map(([key, label]) => {
        const event = order.timeline.find((item) => item.status === key);
        return <li key={key} className={`${event ? "finished" : ""} ${order.status === key ? "current" : ""}`}>
          <span className="timeline-dot">{event && <Check size={11} strokeWidth={3} />}</span>
          <span>{label}</span>
          {event && <time dateTime={event.at}>{new Date(event.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>}
        </li>;
      })}
      {cancelled && <li className="cancelled"><span className="timeline-dot"><X size={11} /></span>Cancelled</li>}
    </ol>
    {canCancel && <button className="quiet-button cancel-order" disabled={disabled} onClick={() => onCancel(order.order_id)}>
      Cancel order
    </button>}
  </div>;
}
