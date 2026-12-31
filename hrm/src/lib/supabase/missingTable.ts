/** True when the table is not there yet, because its migration was not applied. */
export function isMissingTable(error: { code?: string } | null | undefined): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205'
}

/** The same for a database function. */
export function isMissingFunction(error: { code?: string } | null | undefined): boolean {
  return error?.code === '42883' || error?.code === 'PGRST202'
}
