import { CITIES } from '@/lib/eta';

const ALLERGENS = { peanut: 'Peanut', tree_nut: 'Tree nuts', dairy: 'Dairy', gluten: 'Gluten', soy: 'Soy', egg: 'Egg', shellfish: 'Shellfish' };

export type ProfileForm = { name?: string; city?: string; address?: string; diet?: string; allergens?: string[]; budget?: number };

export function ProfileFields({ value = {} }: { value?: ProfileForm }) {
  return <>
    <label>Name <input name="name" defaultValue={value.name} autoComplete="name" /></label>
    <label>City
      <select name="city" defaultValue={value.city ?? 'Bengaluru'}>{Object.keys(CITIES).map((c) => <option key={c}>{c}</option>)}</select>
    </label>
    <label>Delivery address <input name="address" defaultValue={value.address} autoComplete="street-address" required /></label>
    <label>Diet
      <select name="diet" defaultValue={value.diet ?? 'veg'}>
        <option value="veg">Vegetarian</option><option value="jain">Jain</option>
        <option value="eggetarian">Vegetarian and egg</option><option value="nonveg">Non-vegetarian</option>
      </select>
    </label>
    <fieldset>
      <legend>Allergies</legend>
      {Object.entries(ALLERGENS).map(([id, label]) => (
        <label key={id}><input type="checkbox" name="allergens" value={id} defaultChecked={value.allergens?.includes(id)} /> {label}</label>
      ))}
    </fieldset>
    <label>Usual budget per order (₹) <input name="budget" type="number" min={1} max={100000} defaultValue={value.budget ?? 500} required /></label>
  </>;
}

export function readForm(form: HTMLFormElement) {
  const data = new FormData(form);
  return { ...Object.fromEntries(data), allergens: data.getAll('allergens') };
}

/** Calls the REST API and throws the server's own message on failure. */
export async function api(path: string, method = 'GET', body?: unknown) {
  const res = await fetch(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && location.pathname !== '/login') location.href = '/login';
  if (!res.ok) throw new Error(data.error?.message ?? 'Something went wrong. Try again.');
  return data;
}
