/** Shown when a list could not be read, so that a failure never looks like "no data". */
export default function LoadError({ what }: { what: string }) {
  return (
    <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2" role="alert">
      Could not load {what}. Please reload the page. If it keeps happening, tell your admin.
    </p>
  )
}
