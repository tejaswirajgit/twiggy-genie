'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { GenieEvent } from '@/lib/agent';
import type { getMenu, previewOrder, trackOrder, viewCart } from '@/lib/commerce';
import { mealSlot } from '@/lib/meal';
import { api } from './profile-fields';

type Cart = Awaited<ReturnType<typeof viewCart>>;
type Order = Awaited<ReturnType<typeof trackOrder>>;
type Preview = Awaited<ReturnType<typeof previewOrder>>;
type Menu = Awaited<ReturnType<typeof getMenu>>;
type Dish = Menu['dishes'][number];
type Place = { id: string; name: string };
type Step = { id: string; name: string; args: any; result?: any };
type Message = { role: 'user' | 'assistant' | 'status'; content: string; steps?: Step[]; preview?: Preview; error?: string };

const STATUS_TEXT: Record<string, string> = {
  PLACED: 'Order placed', ACCEPTED: 'Restaurant accepted', PREPARING: 'Kitchen is preparing it',
  OUT_FOR_DELIVERY: 'Out for delivery', DELIVERED: 'Delivered', CANCELLED: 'Order cancelled',
};
const TOOL_TEXT: Record<string, string> = {
  search_restaurants: 'Searched restaurants', get_menu: 'Read the menu', add_to_cart: 'Added to cart', update_cart_item: 'Changed the cart',
  view_cart: 'Checked the cart', preview_order: 'Prepared a preview', place_order: 'Placed the order', track_order: 'Checked the order', cancel_order: 'Cancelled the order',
};

function Trace({ steps, running }: { steps: Step[]; running: boolean }) {
  return (
    <details className="trace" open={running}>
      <summary>{steps.length} tool call{steps.length > 1 ? 's' : ''}</summary>
      <ol>{steps.map((s) => (
        <li key={s.id}>
          {s.result?.error ? <span className="bad">{s.name} refused: {s.result.error.code}</span> : s.result ? TOOL_TEXT[s.name] ?? s.name : `${s.name}…`}
          {' '}<code>{JSON.stringify(s.args)}</code>
        </li>
      ))}</ol>
    </details>
  );
}

const Lines = ({ items }: { items: { dish_id: string; name: string; quantity: number; line_total: number }[] }) => (
  <ul className="lines">{items.map((i) => <li key={i.dish_id}><span>{i.quantity} × {i.name}</span><span>₹{i.line_total}</span></li>)}</ul>
);

// Everything about a dish comes from the menu data, never from the model's words.
const contains = (allergens: string[]) => (allergens.length ? `Contains ${allergens.map((a) => a.replace('_', ' ')).join(', ')}` : 'No allergens listed');
const VEG: Record<string, string> = { veg: 'Veg', egg: 'Egg', nonveg: 'Non-veg' };

function DishList({ dishes, onAdd, disabled }: { dishes: { dish: Dish; place: Place }[]; onAdd: (d: Dish, p: Place) => void; disabled: boolean }) {
  return (
    <ul className="dishes">{dishes.map(({ dish: d, place }) => (
      <li key={d.id}>
        <span><strong>{d.name}</strong><br />
          <span className="muted">{place.name}, {d.eta_minutes} min<br />{VEG[d.veg_type]}, spice {d.spice_level}/5. {contains(d.allergens)}</span>
        </span>
        <span className="buy">₹{d.price}<button className="quiet" disabled={disabled} aria-label={`Add ${d.name}`} onClick={() => onAdd(d, place)}>Add</button></span>
      </li>
    ))}</ul>
  );
}

/** The dishes behind a reply: what Genie's last search or menu call returned and this user can order. */
function found(steps: Step[] = []) {
  const r = steps.findLast((s) => (s.name === 'search_restaurants' && s.result?.restaurants?.length) || (s.name === 'get_menu' && s.result?.dishes))?.result;
  const all: { dish: Dish; place: Place }[] = !r ? []
    : r.dishes ? r.dishes.map((dish: Dish) => ({ dish, place: r.restaurant }))
    : r.restaurants.flatMap((x: any) => x.matching_dishes.slice(0, 2).map((dish: Dish) => ({ dish, place: x })));
  const dishes = all.filter((x) => x.dish.orderable).slice(0, 6);
  return { dishes, places: [...new Map(dishes.map((x) => [x.place.id, x.place])).values()] };
}

/** Read out after a preview, so someone who is only listening hears the allergens too. */
function spokenDetails(p: Preview) {
  const allergens = [...new Set(p.items.flatMap((i) => i.allergens))];
  return ` ${allergens.length ? `The menu says it contains ${allergens.join(', ').replaceAll('_', ' ')}.` : 'The menu lists no allergens.'} Spice level ${Math.max(...p.items.map((i) => i.spice_level))} out of 5. You can say yes, make it for two, or less spicy.`;
}

// Browsers default to an old robotic voice. Best first: Edge's natural voices, then Chrome's online ones.
const VOICES = {
  'en-IN': [/Neerja.*Natural/, /Natural.*\(India\)/, /Google UK English Female/, /Natural.*English/],
  'hi-IN': [/Natural.*Hindi/, /Google हिन्दी/],
};
function speakAloud(text: string, done = () => {}) {
  const lang = /[\u0900-\u097F]/.test(text) ? 'hi-IN' : 'en-IN';
  const all = speechSynthesis.getVoices();
  const voice = VOICES[lang].map((name) => all.find((v) => name.test(v.name))).find(Boolean);
  const words = new SpeechSynthesisUtterance(text.replace(/₹\s?(\d+(?:,\d+)*)/g, lang === 'hi-IN' ? '$1 रुपये' : '$1 rupees'));
  words.lang = voice?.lang ?? lang;
  if (voice) words.voice = voice;
  // Chrome sometimes never reports the end of an online voice, so a generous timer backs it up.
  const timer = setTimeout(done, 5000 + words.text.length * 120);
  words.onend = words.onerror = () => { clearTimeout(timer); done(); };
  speechSynthesis.speak(words);
}

export default function Genie() {
  const [ready, setReady] = useState(false);
  const [name, setName] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [cart, setCart] = useState<Cart | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const menuBox = useRef<HTMLDialogElement>(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [voice, setVoice] = useState(false); // read replies aloud
  const [phase, setPhase] = useState<'off' | 'listening' | 'thinking' | 'speaking'>('off'); // of the hands-free conversation
  const log = useRef<HTMLDivElement>(null);
  const tracking = useRef('');
  const recognition = useRef<any>(null);
  const talking = useRef(false); // hands-free: listen, answer aloud, listen again
  const turn = useRef(0); // speech events of an earlier turn arrive late and are ignored
  const latestSend = useRef(send); // speech ends seconds after it starts, and by then the chat may have changed
  latestSend.current = send;

  const refreshCart = () => api('/api/cart').then(setCart).catch(() => {});

  useEffect(() => {
    api('/api/profile').then((p) => { setName(p.name); setReady(true); }).catch(() => {});
    window.speechSynthesis?.getVoices(); // the list loads in the background, so ask early
    refreshCart();
    api('/api/orders').then(([latest]) => latest && follow(latest, false)).catch(() => {});
    return endTalk;
  }, []);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [messages]);

  /** Follows an order over server-sent events and posts each new status into the chat. */
  function follow(o: Order, announce = true) {
    setOrder(o);
    if (o.status === 'DELIVERED' || o.status === 'CANCELLED' || tracking.current === o.order_id) return;
    tracking.current = o.order_id;
    let last = announce ? '' : o.status;
    const events = new EventSource(`/api/orders/${o.order_id}/events`);
    events.onmessage = (e) => {
      const next: Order = JSON.parse(e.data);
      setOrder((current) => (current && current.order_id !== next.order_id ? current : next));
      if (next.status !== last) setMessages((m) => [...m, { role: 'status', content: `${STATUS_TEXT[next.status]}: ${next.restaurant.name}` }]);
      last = next.status;
      if (next.status === 'DELIVERED' || next.status === 'CANCELLED') events.close();
    };
  }

  async function send(text: string) {
    if (!text.trim() || busy) return;
    hush();
    if (talking.current) setPhase('thinking');
    const history = [...messages, { role: 'user' as const, content: text }];
    let reply: Message = { role: 'assistant', content: '', steps: [] };
    // Status lines can arrive mid-reply, so the reply is found by identity, not by position.
    const update = (next: Partial<Message>) => {
      const before = reply;
      const after = (reply = { ...before, ...next });
      setMessages((m) => m.map((x) => (x === before ? after : x)));
    };
    setMessages([...history, reply]);
    setInput(''); setBusy(true);
    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        body: JSON.stringify({ messages: history.filter((m) => m.role !== 'status' && m.content).map(({ role, content }) => ({ role, content })) }),
      });
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => null))?.error?.message ?? 'Genie is not reachable. Try again.');
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const lines = (buffer + value).split('\n');
        buffer = lines.pop()!;
        for (const line of lines) {
          const e: GenieEvent = JSON.parse(line);
          if (e.type === 'text') update({ content: reply.content + e.text });
          if (e.type === 'error') update({ error: e.message });
          if (e.type === 'tool_call') update({ steps: [...reply.steps!, { id: e.id, name: e.name, args: e.args }] });
          if (e.type === 'tool_result') {
            update({ steps: reply.steps!.map((s) => (s.id === e.id ? { ...s, result: e.result } : s)) });
            if (e.result?.error) continue;
            if (e.name === 'preview_order') update({ preview: e.result });
            if (e.name === 'place_order') follow(e.result);
            if (e.name === 'cancel_order') setOrder(e.result);
            refreshCart();
          }
        }
      }
    } catch (err) { update({ error: (err as Error).message }); }
    setBusy(false);
    if (talking.current) {
      const mine = turn.current;
      setPhase('speaking');
      // The short wait keeps the microphone from catching the end of Genie's own voice.
      speakAloud((reply.content || reply.error || '') + (reply.preview ? spokenDetails(reply.preview) : ''), () => setTimeout(() => { if (talking.current && turn.current === mine) listen(); }, 300));
    } else if (voice && reply.content) speakAloud(reply.content);
  }

  /** Stops the microphone and Genie's voice, and makes their late events void. */
  function hush() {
    turn.current++;
    recognition.current?.abort();
    window.speechSynthesis?.cancel();
  }

  function endTalk() {
    talking.current = false;
    hush();
    setPhase('off');
  }

  /** One button: start the conversation, interrupt Genie while it speaks, otherwise end it. */
  function talk() {
    if (phase === 'speaking') { hush(); listen(); return; }
    if (phase !== 'off') { endTalk(); return; }
    if (!((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition)) { alert('Voice needs Chrome or Edge.'); return; }
    talking.current = true;
    hush();
    listen();
  }

  /** Listens through short pauses, shows the words as they come, and sends them after a silence. */
  function listen(attempt = 1) {
    const mine = turn.current;
    const r = new ((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition)();
    r.lang = 'en-IN'; // also understands Hinglish
    r.interimResults = true;
    r.continuous = !/Android/i.test(navigator.userAgent); // Chrome on Android repeats words in this mode
    let heard = '';
    let silence: ReturnType<typeof setTimeout>;
    r.onresult = (e: any) => {
      if (turn.current !== mine) return;
      heard = Array.from(e.results, (x: any) => x[0].transcript.trim()).join(' ');
      setInput(heard);
      clearTimeout(silence);
      // "I asked for the" is not finished, so wait longer after a word that needs another one.
      const unfinished = /\b(the|a|an|for|with|and|or|but|to|of|in|on|from|is|are|like|which|that|some|my|under|within|below|about|want|need|ask|asked|have|get|add|can|i|me|ke|ki|ka|aur|mujhe)$/i.test(heard);
      silence = setTimeout(() => r.stop(), unfinished ? 4000 : 2000);
    };
    r.onerror = (e: any) => { if (e.error === 'not-allowed') { endTalk(); alert('Allow the microphone for this site to use voice.'); } };
    r.onend = () => {
      clearTimeout(silence);
      if (turn.current !== mine) return;
      if (heard) latestSend.current(heard);
      else if (attempt < 4) listen(attempt + 1); // the browser gives up after a few quiet seconds
      else endTalk();
    };
    recognition.current = r;
    setPhase('listening');
    r.start();
  }

  function add(d: Dish, place: Place) {
    const other = cart?.restaurant && cart.restaurant.id !== place.id;
    if (other && !confirm(`Your cart has items from ${cart.restaurant!.name}. Start a new cart with ${place.name}?`)) return;
    api('/api/cart', 'POST', { dish_id: d.id, replace_cart: !!other }).then(setCart).catch((e) => alert(e.message));
  }
  const openMenu = (place: Place) => api(`/api/restaurants/${place.id}/menu`).then((m) => { setMenu(m); menuBox.current?.showModal(); }).catch((e) => alert(e.message));
  const changeQuantity = (dish_id: string, quantity: number) => api('/api/cart', 'PATCH', { dish_id, quantity }).then(setCart).catch(refreshCart);

  if (!ready) return <main className="sheet"><p className="muted">Loading…</p></main>;
  const ideas = ['Order something spicy under ₹300', ...mealSlot().ideas];
  const last = messages.findLast((m) => m.role !== 'status');

  return (
    <div className="app">
      <header className="bar">
        <h1>Twiggy <span>Genie</span></h1>
        <button aria-pressed={voice} onClick={() => { if (voice) speechSynthesis.cancel(); setVoice(!voice); }}>{voice ? 'Read aloud: on' : 'Read aloud: off'}</button>
        <a href="/profile">Profile</a>
        <button onClick={() => api('/api/auth/logout', 'POST').then(() => { location.href = '/login'; })}>Log out</button>
      </header>
      <div className="columns">
        <main className="chat">
          <div className="log" ref={log} aria-live="polite">
            {!messages.length && (
              <div className="hello">
                <h2>{name ? `${name}, what` : 'What'} would you like to eat?</h2>
                <p className="muted">Ask in English or Hinglish. Nothing is ordered until you say yes.</p>
                <div className="chips">{ideas.map((i) => <button key={i} className="quiet" onClick={() => send(i)}>{i}</button>)}</div>
              </div>
            )}
            {messages.map((m, i) => m.role === 'user' ? <div className="me" key={i}><p>{m.content}</p></div>
              : m.role === 'status' ? <p className="status" key={i}>{m.content}</p>
              : (({ dishes, places }) => (
                <div className="genie" key={i}>
                  {!!m.steps?.length && <Trace steps={m.steps} running={busy && m === last} />}
                  {m.content ? <p className="say">{m.content.replaceAll('**', '')}</p> : busy && m === last && <p className="muted">Thinking…</p>}
                  {m.preview && (
                    <div className="preview">
                      <strong>{m.preview.restaurant?.name}</strong>
                      <Lines items={m.preview.items} />
                      <p className="muted">{m.preview.items.map((x) => `${x.name}: ${VEG[x.veg_type]}, spice ${x.spice_level}/5. ${contains(x.allergens)}.`).join(' ')}</p>
                      <div className="total"><span>Total</span><span>₹{m.preview.total}</span></div>
                      <p className="muted">About {m.preview.eta_minutes} minutes to {m.preview.delivery_address}</p>
                      {m === last && !busy && <div className="actions">
                        <button className="primary" onClick={() => send('Yes, place the order')}>Yes, place the order</button>
                        <button className="quiet" onClick={() => send('No, do not place it')}>Not now</button>
                      </div>}
                      {m === last && !busy && <div className="actions" aria-label="Change it">
                        {['Make it for 2 people', 'Something less spicy', 'Something more spicy'].map((t) => <button key={t} className="quiet small" onClick={() => send(t)}>{t}</button>)}
                      </div>}
                    </div>
                  )}
                  {!!dishes.length && !(busy && m === last) && (
                    <details className="found" open={m === last && !m.preview}>
                      <summary>{m.preview ? 'Other options and full menu' : 'Dishes you can order'}</summary>
                      <DishList dishes={dishes} onAdd={add} disabled={busy} />
                      <div className="actions">{places.map((x) => <button key={x.id} className="quiet small" onClick={() => openMenu(x)}>Full menu: {x.name}</button>)}</div>
                    </details>
                  )}
                  {m.error && <p className="error" role="alert">{m.error}</p>}
                </div>
              ))(found(m.steps)))}
          </div>
          <form className="composer" onSubmit={(e: FormEvent) => { e.preventDefault(); send(input); }}>
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={{ off: 'Ask Genie for food', listening: 'Listening, just talk', thinking: 'Genie is thinking', speaking: 'Genie is speaking' }[phase]} aria-label="Message to Genie" maxLength={2000} autoFocus />
            <button type="button" className={`quiet ${phase !== 'off' ? 'on' : ''}`} onClick={talk} disabled={busy && phase === 'off'}>{phase === 'off' ? 'Speak' : phase === 'speaking' ? 'Interrupt' : 'End voice'}</button>
            <button className="primary" disabled={busy || !input.trim()}>Send</button>
          </form>
        </main>
        <aside className="side">
          <section aria-label="Cart">
            <h2>Your cart</h2>
            {cart?.items.length ? <>
              <p className="muted">{cart.restaurant?.name}, about {cart.eta_minutes} minutes</p>
              <ul className="lines">{cart.items.map((i) => (
                <li key={i.dish_id}>
                  <span>{i.name}<br />
                    <span className="qty">
                      <button aria-label={`One less ${i.name}`} disabled={busy} onClick={() => changeQuantity(i.dish_id, i.quantity - 1)}>−</button>
                      {i.quantity}
                      <button aria-label={`One more ${i.name}`} disabled={busy} onClick={() => changeQuantity(i.dish_id, i.quantity + 1)}>+</button>
                    </span>
                  </span>
                  <span>₹{i.line_total}</span>
                </li>
              ))}</ul>
              <div className="total"><span>Total</span><span>₹{cart.total}</span></div>
              {cart.over_budget && <p className="error">Above your usual ₹{cart.budget}</p>}
              <button className="quiet" disabled={busy} onClick={() => send('Preview my order')}>Review and order</button>
            </> : <p className="muted">Empty. Ask Genie for something.</p>}
          </section>
          {order && (
            <section aria-label="Latest order">
              <h2>Latest order</h2>
              <p className="muted">{order.restaurant.name}, ₹{order.total}</p>
              {order.status === 'CANCELLED' ? <p>{STATUS_TEXT.CANCELLED}</p> : (
                <ol className="steps">{order.timeline.map((s) => <li key={s.status} className={s.reached ? 'done' : ''}>{STATUS_TEXT[s.status]}</li>)}</ol>
              )}
              {order.can_cancel && <button className="quiet" onClick={() => api(`/api/orders/${order.order_id}/cancel`, 'POST').then(setOrder).catch((e) => alert(e.message))}>Cancel order</button>}
            </section>
          )}
        </aside>
      </div>
      <dialog className="menu" ref={menuBox} aria-label="Full menu">
        {menu && <>
          <div className="total"><h2>{menu.restaurant.name}</h2><button className="quiet small" onClick={() => menuBox.current?.close()}>Close</button></div>
          <p className="muted">{menu.restaurant.cuisine}, rated {menu.restaurant.rating}. {menu.dishes.filter((d) => !d.orderable).length} of {menu.dishes.length} dishes are left out because {menu.restaurant.is_open ? 'they do not fit your diet or allergies' : 'the restaurant is closed'}.</p>
          <DishList dishes={menu.dishes.filter((d) => d.orderable).map((dish) => ({ dish, place: menu.restaurant }))} onAdd={add} disabled={busy} />
        </>}
      </dialog>
    </div>
  );
}
