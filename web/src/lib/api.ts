const BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');

export type Health = { ok: boolean; version: string; time: string };

export async function getHealth(signal?: AbortSignal): Promise<Health> {
  const res = await fetch(`${BASE}/health`, { signal: signal ?? AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`health ${res.status}`);
  return (await res.json()) as Health;
}
