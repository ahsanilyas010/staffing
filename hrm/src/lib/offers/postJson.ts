/** Sends a request to one of our own routes and gives back its answer or its error text. */
export async function postJson<T>(url: string, body: unknown = {}): Promise<{ data: T; error: null } | { data: null; error: string }> {
  const failed = 'That did not work. Please check your connection and try again.'
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const json = await res.json().catch(() => null)
    return res.ok ? { data: json as T, error: null } : { data: null, error: json?.error ?? failed }
  } catch {
    return { data: null, error: failed }
  }
}
