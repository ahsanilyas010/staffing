// Supabase returns at most 1,000 rows per query and says nothing when it cuts a
// result short. Use this where a missing row would be wrong, such as billing
// totals or opt-outs. The query must have a stable order.

const PAGE_SIZE = 1000

interface PageResult {
  data: unknown[] | null
  error: { code?: string; message: string } | null
}

export async function fetchAllRows<T>(
  getPage: (from: number, to: number) => PromiseLike<PageResult>
): Promise<{ data: T[] | null; error: PageResult['error'] }> {
  const rows: T[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await getPage(from, from + PAGE_SIZE - 1)
    if (error || !data) return { data: null, error: error ?? { message: 'empty response' } }
    rows.push(...(data as T[]))
    if (data.length < PAGE_SIZE) return { data: rows, error: null }
  }
}
